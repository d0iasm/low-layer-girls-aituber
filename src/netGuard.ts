/**
 * Keeps the AI's browser on the public internet.
 *
 * Checking a URL before opening it is not enough: a page can redirect, load sub-resources, or
 * use a name whose DNS answer changes between the check and the connection. So the browser is
 * given this proxy as its only way out. For every connection the proxy resolves the name itself,
 * refuses any address that is this machine or a local network, and then connects to exactly the
 * address it checked.
 */
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { BlockList, connect, isIP, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";

const NON_PUBLIC_IPV4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const NON_PUBLIC_IPV6: ReadonlyArray<readonly [string, number]> = [
  ["::", 128],
  ["::1", 128],
  // IPv4-compatible and NAT64 addresses reach an IPv4 host that is not checked here.
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];

export interface AddressGuard {
  /** Why the address must not be opened, or null when it is a public address. */
  refusal(address: string): string | null;
}

/** The addresses of this machine, so that it cannot be reached under its public address either. */
export function ownAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      addresses.push(entry.address.replace(/%.*$/, ""));
    }
  }
  return addresses;
}

export function createAddressGuard(own: readonly string[] = ownAddresses()): AddressGuard {
  const blocked = new BlockList();
  for (const [network, prefix] of NON_PUBLIC_IPV4) {
    blocked.addSubnet(network, prefix, "ipv4");
  }
  for (const [network, prefix] of NON_PUBLIC_IPV6) {
    blocked.addSubnet(network, prefix, "ipv6");
  }
  const self = new BlockList();
  for (const address of own) {
    const family = isIP(address);
    if (family !== 0) {
      self.addAddress(address, family === 4 ? "ipv4" : "ipv6");
    }
  }

  const refusal = (address: string): string | null => {
    const bare = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    const family = isIP(bare);
    if (family === 0) {
      return "not an IP address";
    }
    if (family === 6) {
      // An IPv4 address written as IPv6 is judged as the IPv4 address it reaches.
      const mapped = /^::ffff:(.+)$/i.exec(bare);
      if (mapped) {
        const tail = mapped[1]!;
        if (isIP(tail) === 4) {
          return refusal(tail);
        }
        const groups = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
        if (!groups) {
          return "unreadable IPv4-mapped address";
        }
        const high = Number.parseInt(groups[1]!, 16);
        const low = Number.parseInt(groups[2]!, 16);
        return refusal(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
      }
    }
    const type = family === 4 ? "ipv4" : "ipv6";
    if (blocked.check(bare, type)) {
      return "local or reserved address";
    }
    if (self.check(bare, type)) {
      return "this machine's own address";
    }
    return null;
  };
  return { refusal };
}

export type ResolveHost = (hostname: string) => Promise<string[]>;

const defaultResolve: ResolveHost = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

export class BlockedAddressError extends Error {
  constructor(
    readonly hostname: string,
    readonly reason: string,
  ) {
    super(`blocked ${hostname}: ${reason}`);
    this.name = "BlockedAddressError";
  }
}

/**
 * Resolves a host name and returns one address to connect to. A name is refused when any of its
 * addresses is not public, so a name with one public and one local answer cannot be used to
 * reach the local one.
 */
export async function resolvePublicAddress(
  hostname: string,
  guard: AddressGuard,
  resolve: ResolveHost = defaultResolve,
): Promise<string> {
  const bare = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (bare === "") {
    throw new BlockedAddressError(hostname, "empty host name");
  }
  let addresses: string[];
  if (isIP(bare) !== 0) {
    addresses = [bare];
  } else {
    try {
      addresses = await resolve(bare);
    } catch {
      throw new BlockedAddressError(hostname, "the name does not resolve");
    }
  }
  if (addresses.length === 0) {
    throw new BlockedAddressError(hostname, "the name does not resolve");
  }
  for (const address of addresses) {
    const reason = guard.refusal(address);
    if (reason !== null) {
      throw new BlockedAddressError(hostname, reason);
    }
  }
  return addresses.find((address) => isIP(address) === 4) ?? addresses[0]!;
}

export interface GuardProxyOptions {
  guard?: AddressGuard;
  resolve?: ResolveHost;
  /** Called for every refused connection, for the log. */
  onBlocked?: (hostname: string, reason: string) => void;
}

export interface GuardProxy {
  port: number;
  /** `http://127.0.0.1:<port>`, as the browser's proxy setting. */
  url: string;
  close(): Promise<void>;
}

/** Marks the proxy's own refusal, so the browser side can tell it from a page of the site. */
export const GUARD_BLOCK_HEADER = "x-noa-guard";
const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CONNECT_TIMEOUT_MS = 10_000;
const HOP_HEADERS = new Set(["proxy-connection", "proxy-authorization", "connection", "keep-alive"]);

function splitHostPort(target: string, defaultPort: number): { hostname: string; port: number } | null {
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(target);
  if (!match) {
    return null;
  }
  const port = match[2] === undefined ? defaultPort : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { hostname: match[1]!, port };
}

/**
 * A forward proxy on loopback for the browser. Plain HTTP is forwarded request by request (read
 * methods only); HTTPS is tunnelled with CONNECT. Both go to the address that passed the guard.
 */
export function startGuardProxy(options: GuardProxyOptions = {}): Promise<GuardProxy> {
  const guard = options.guard ?? createAddressGuard();
  const resolve = options.resolve ?? defaultResolve;
  const sockets = new Set<Duplex>();
  const track = <T extends Duplex>(socket: T): T => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };

  const check = async (hostname: string): Promise<string | null> => {
    try {
      return await resolvePublicAddress(hostname, guard, resolve);
    } catch (error: unknown) {
      options.onBlocked?.(
        hostname,
        error instanceof BlockedAddressError ? error.reason : "lookup failed",
      );
      return null;
    }
  };

  const server: Server = createServer((request, response) => {
    const refuse = (status: number, text: string): void => {
      response.writeHead(status, {
        "content-type": "text/plain; charset=utf-8",
        [GUARD_BLOCK_HEADER]: "blocked",
        connection: "close",
      });
      response.end(text);
    };
    let url: URL;
    try {
      url = new URL(request.url ?? "");
    } catch {
      refuse(400, "bad request");
      return;
    }
    if (url.protocol !== "http:" || url.username !== "" || url.password !== "") {
      refuse(403, "blocked");
      return;
    }
    if (!READ_ONLY_METHODS.has(request.method ?? "")) {
      refuse(403, "blocked: read-only browser");
      return;
    }
    void check(url.hostname).then((address) => {
      if (address === null) {
        refuse(403, "blocked: address not allowed");
        return;
      }
      const headers: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined && !HOP_HEADERS.has(name)) {
          headers[name] = value;
        }
      }
      const upstream = httpRequest(
        {
          host: address,
          port: url.port === "" ? 80 : Number(url.port),
          method: request.method,
          path: `${url.pathname}${url.search}`,
          headers: { ...headers, host: url.host, connection: "close" },
          setHost: false,
          timeout: CONNECT_TIMEOUT_MS,
        },
        (upstreamResponse: IncomingMessage) => {
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
          upstreamResponse.pipe(response);
        },
      );
      upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
      upstream.on("error", () => {
        if (!response.headersSent) {
          refuse(502, "upstream error");
        } else {
          response.destroy();
        }
      });
      request.pipe(upstream);
    });
  });

  server.on("connection", (socket) => track(socket));

  server.on("connect", (request, clientSocket: Duplex, head: Buffer) => {
    clientSocket.on("error", () => {});
    const refuse = (): void => {
      clientSocket.end(
        `HTTP/1.1 403 Forbidden\r\n${GUARD_BLOCK_HEADER}: blocked\r\nconnection: close\r\n\r\n`,
      );
    };
    const target = splitHostPort(request.url ?? "", 443);
    if (!target) {
      refuse();
      return;
    }
    void check(target.hostname).then((address) => {
      if (address === null) {
        refuse();
        return;
      }
      const upstream: Socket = track(connect({ host: address, port: target.port }));
      upstream.setTimeout(CONNECT_TIMEOUT_MS, () => upstream.destroy());
      upstream.once("connect", () => {
        upstream.setTimeout(0);
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) {
          upstream.write(head);
        }
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on("error", () => clientSocket.destroy());
      clientSocket.once("close", () => upstream.destroy());
    });
  });

  // WebSocket over plain HTTP is not needed for reading pages.
  server.on("upgrade", (_request, socket) => socket.destroy());
  server.on("clientError", (_error, socket) => socket.destroy());

  return new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      server.on("error", () => {});
      const { port } = server.address() as AddressInfo;
      done({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((closed) => {
            server.close(() => closed());
            for (const socket of sockets) {
              socket.destroy();
            }
          }),
      });
    });
  });
}
