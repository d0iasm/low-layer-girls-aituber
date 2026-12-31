import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import test from "node:test";
import {
  BlockedAddressError,
  GUARD_BLOCK_HEADER,
  createAddressGuard,
  resolvePublicAddress,
  startGuardProxy,
  type AddressGuard,
} from "./netGuard.js";

test("the address guard refuses this machine, local networks and reserved ranges", () => {
  const guard = createAddressGuard(["203.0.114.7", "2400:1234::7"]);
  for (const address of [
    "127.0.0.1",
    "127.8.9.10",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "224.0.0.251",
    "255.255.255.255",
    "::1",
    "::",
    "[::1]",
    "fe80::1",
    "fe80::1%eth0",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:c0a8:101",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    // This machine under its public addresses.
    "203.0.114.7",
    "2400:1234::7",
    "not-an-address",
  ]) {
    assert.notEqual(guard.refusal(address), null, address);
  }
  for (const address of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(guard.refusal(address), null, address);
  }
});

test("a name is refused when any of its addresses is local, or when it does not resolve", async () => {
  const guard = createAddressGuard([]);
  const resolve = async (hostname: string): Promise<string[]> => {
    const table: Record<string, string[]> = {
      "public.test": ["2606:4700::1111", "93.184.216.34"],
      "mixed.test": ["93.184.216.34", "127.0.0.1"],
      "local.test": ["192.168.0.5"],
      "empty.test": [],
    };
    const found = table[hostname];
    if (!found) {
      throw new Error("ENOTFOUND");
    }
    return found;
  };
  assert.equal(await resolvePublicAddress("public.test", guard, resolve), "93.184.216.34");
  assert.equal(await resolvePublicAddress("8.8.8.8", guard, resolve), "8.8.8.8");
  for (const hostname of ["mixed.test", "local.test", "empty.test", "missing.test", "127.0.0.1", "[::1]", ""]) {
    await assert.rejects(resolvePublicAddress(hostname, guard, resolve), BlockedAddressError, hostname);
  }
});

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function viaProxy(
  proxyPort: number,
  url: string,
  method = "GET",
): Promise<{ status: number; blocked: boolean; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: proxyPort, path: url, method, headers: { host: new URL(url).host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            blocked: response.headers[GUARD_BLOCK_HEADER] !== undefined,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function connectVia(proxyPort: number, target: string, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(proxyPort, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk: Buffer) => {
      const first = received === "";
      received += chunk.toString("utf8");
      if (first && received.startsWith("HTTP/1.1 200")) {
        socket.write(payload);
      }
    });
    socket.on("close", () => resolve(received));
    socket.on("error", reject);
    socket.write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`);
  });
}

test("the proxy forwards to checked addresses only, and only reads", async () => {
  const seen: string[] = [];
  const site = createServer((req, res) => {
    seen.push(`${req.method} ${req.headers.host} ${req.url}`);
    res.writeHead(200, { "content-type": "text/plain", connection: "close" });
    res.end("hello from the site");
  });
  const sitePort = await listen(site);
  // Loopback stands in for the public internet here; 127.0.0.2 plays the forbidden address.
  const guard: AddressGuard = { refusal: (address) => (address === "127.0.0.1" ? null : "forbidden") };
  const blocked: string[] = [];
  const proxy = await startGuardProxy({
    guard,
    resolve: async (hostname) => (hostname === "ok.test" ? ["127.0.0.1"] : ["127.0.0.2"]),
    onBlocked: (hostname) => blocked.push(hostname),
  });
  try {
    const ok = await viaProxy(proxy.port, `http://ok.test:${sitePort}/page?x=1`);
    assert.deepEqual([ok.status, ok.blocked, ok.body], [200, false, "hello from the site"]);
    assert.deepEqual(seen, [`GET ok.test:${sitePort} /page?x=1`]);

    // The name decides nothing: the address it resolves to does.
    const bad = await viaProxy(proxy.port, `http://bad.test:${sitePort}/`);
    assert.deepEqual([bad.status, bad.blocked], [403, true]);
    const literal = await viaProxy(proxy.port, `http://127.0.0.2:${sitePort}/`);
    assert.deepEqual([literal.status, literal.blocked], [403, true]);
    assert.deepEqual(blocked, ["bad.test", "127.0.0.2"]);

    // Nothing is sent anywhere with a method that changes things.
    for (const method of ["POST", "PUT", "DELETE"]) {
      const write = await viaProxy(proxy.port, `http://ok.test:${sitePort}/form`, method);
      assert.deepEqual([write.status, write.blocked], [403, true], method);
    }
    assert.equal(seen.length, 1);

    const tunnel = await connectVia(
      proxy.port,
      `ok.test:${sitePort}`,
      `GET /tunnelled HTTP/1.1\r\nhost: ok.test\r\nconnection: close\r\n\r\n`,
    );
    assert.match(tunnel, /hello from the site/);
    assert.match(await connectVia(proxy.port, `bad.test:${sitePort}`, ""), /^HTTP\/1\.1 403/);
    assert.match(await connectVia(proxy.port, "bad.test:99999", ""), /^HTTP\/1\.1 403/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => site.close(resolve));
  }
});

test("with the real guard the proxy does not reach a server on this machine", async () => {
  let reached = false;
  const local = createServer((_req, res) => {
    reached = true;
    res.end("secret");
  });
  const localPort = await listen(local);
  const proxy = await startGuardProxy();
  try {
    for (const host of ["127.0.0.1", "localhost", "[::1]", "2130706433", "0x7f.1"]) {
      const response = await viaProxy(proxy.port, `http://${host}:${localPort}/`).catch(() => null);
      // A host Node's URL parser rejects never reaches the proxy as a request at all.
      assert.notEqual(response?.status, 200, host);
    }
    assert.match(await connectVia(proxy.port, `127.0.0.1:${localPort}`, ""), /^HTTP\/1\.1 403/);
    assert.match(await connectVia(proxy.port, `localhost:${localPort}`, ""), /^HTTP\/1\.1 403/);
    assert.equal(reached, false);
  } finally {
    await proxy.close();
    await new Promise((resolve) => local.close(resolve));
  }
});
