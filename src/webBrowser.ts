/**
 * The headless browser the AI reads web pages with.
 *
 * It can only look: open an address, read the text, follow a link by opening its address, scroll
 * and take a screenshot. There is no clicking and no typing, so it cannot log in, submit a form,
 * post or buy. Every session starts a new browser with an empty throwaway profile, and all its
 * traffic goes through the guard proxy of `netGuard.ts`.
 */
import { existsSync } from "node:fs";
import {
  BlockedAddressError,
  GUARD_BLOCK_HEADER,
  createAddressGuard,
  resolvePublicAddress,
  startGuardProxy,
  type AddressGuard,
} from "./netGuard.js";

const NAVIGATION_TIMEOUT_MS = 15_000;
const LOAD_SETTLE_TIMEOUT_MS = 1_500;
const SETTLE_MS = 300;
const SCREENSHOT_TIMEOUT_MS = 5_000;
/** How much page text the model is shown at a time. */
export const PAGE_TEXT_PART_CHARS = 6_000;
const MAX_PAGE_PARTS = 30;
const VIEWPORT = { width: 1280, height: 800 };
const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const CHROME_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

/**
 * The browser to run: the configured one, else the first installed one. Null turns the feature
 * off (also when `off` is configured).
 */
export function findBrowserExecutable(
  configured: string | undefined,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const value = configured?.trim() ?? "";
  if (value.toLowerCase() === "off") {
    return null;
  }
  if (value !== "") {
    return exists(value) ? value : null;
  }
  return CHROME_CANDIDATES.find((path) => exists(path)) ?? null;
}

export interface PageView {
  url: string;
  title: string;
  /** One part of the page text. `[L3]` after a link is the number to open it with. */
  text: string;
  /** Which part `text` is, from 1. */
  part: number;
  parts: number;
}

export interface BrowserSession {
  /** Opens an http(s) address. Rejects when it cannot or must not be opened. */
  open(url: string): Promise<PageView>;
  /** The address of a link (`L3`) of the page as it was last read. */
  linkUrl(ref: string): string | null;
  /** Moves to the next part of the page, or returns null at its end. */
  scroll(): Promise<PageView | null>;
  /** A JPEG of what the browser window shows. */
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
}

export interface BrowserLauncher {
  launch(): Promise<BrowserSession>;
}

/**
 * Runs in the page. Numbers the visible links, reads the text with the numbers in it, and takes
 * the numbers out again so that a screenshot shows the page as it is.
 */
const READ_PAGE_SCRIPT = `(() => {
  const marks = [];
  const urls = [];
  const index = new Map();
  for (const anchor of document.querySelectorAll("a[href]")) {
    if (urls.length >= 400) break;
    const href = anchor.href;
    if (!/^https?:/i.test(href)) continue;
    const label = (anchor.innerText || "").replace(/\\s+/g, " ").trim();
    if (label.length < 2) continue;
    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const key = href.split("#")[0];
    if (key === location.href.split("#")[0] || index.has(key)) continue;
    urls.push(href);
    index.set(key, urls.length);
    const mark = document.createElement("span");
    mark.textContent = "[L" + urls.length + "]";
    anchor.appendChild(mark);
    marks.push(mark);
  }
  // The main part of the page when it is marked as such, so menus do not crowd out the text.
  const main = document.querySelector("main, article, [role=main]");
  const mainText = main ? main.innerText || "" : "";
  const text = (mainText.length >= 500 ? mainText : (document.body && document.body.innerText) || "")
    .replace(/[ \\t\\u00a0]+/g, " ")
    .replace(/ ?\\n[ \\n]*/g, "\\n")
    .trim();
  for (const mark of marks) mark.remove();
  return { title: document.title || "", text, urls };
})()`;

interface RawPage {
  title: string;
  text: string;
  urls: string[];
}

export interface ChromeLauncherOptions {
  executablePath: string;
  guard?: AddressGuard;
  /** Called for every connection the guard refused. */
  onBlocked?: (hostname: string, reason: string) => void;
}

export function createChromeLauncher(options: ChromeLauncherOptions): BrowserLauncher {
  const guard = options.guard ?? createAddressGuard();

  return {
    async launch(): Promise<BrowserSession> {
      const { chromium } = await import("playwright-core");
      const proxy = await startGuardProxy({
        guard,
        ...(options.onBlocked ? { onBlocked: options.onBlocked } : {}),
      });
      let browser: Awaited<ReturnType<typeof chromium.launch>>;
      try {
        // No `userDataDir`: the browser gets a new temporary profile that is deleted on close.
        browser = await chromium.launch({
          executablePath: options.executablePath,
          headless: true,
          // Playwright turns Chrome's sandbox off unless told otherwise.
          chromiumSandbox: true,
          // Loopback is sent to the proxy too (which refuses it) instead of bypassing it.
          proxy: { server: proxy.url, bypass: "<-loopback>" },
          args: [
            "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--disable-sync",
            "--no-first-run",
          ],
        });
      } catch (error: unknown) {
        await proxy.close();
        throw error;
      }

      let closed = false;
      const close = async (): Promise<void> => {
        if (closed) {
          return;
        }
        closed = true;
        await browser.close().catch(() => {});
        await proxy.close();
      };

      try {
        const context = await browser.newContext({
          locale: "ja-JP",
          timezoneId: "Asia/Tokyo",
          viewport: VIEWPORT,
          acceptDownloads: false,
          serviceWorkers: "block",
        });
        await context.route("**/*", (route) => {
          const request = route.request();
          const allowed =
            /^https?:/i.test(request.url()) && READ_ONLY_METHODS.has(request.method());
          return (allowed ? route.continue() : route.abort("blockedbyclient")).catch(() => {});
        });
        const page = await context.newPage();
        context.on("page", (other) => {
          if (other !== page) {
            void other.close().catch(() => {});
          }
        });
        page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));

        let links: string[] = [];
        let part = 0;

        const read = async (): Promise<PageView> => {
          const url = page.url();
          if (!/^https?:/i.test(url)) {
            throw new Error("the page left http(s)");
          }
          const raw = (await page.evaluate(READ_PAGE_SCRIPT)) as RawPage;
          links = raw.urls;
          const parts = Math.min(
            MAX_PAGE_PARTS,
            Math.max(1, Math.ceil(raw.text.length / PAGE_TEXT_PART_CHARS)),
          );
          part = Math.min(part, parts - 1);
          return {
            url,
            title: raw.title.replace(/\s+/g, " ").trim().slice(0, 200),
            text: raw.text.slice(part * PAGE_TEXT_PART_CHARS, (part + 1) * PAGE_TEXT_PART_CHARS),
            part: part + 1,
            parts,
          };
        };

        return {
          async open(rawUrl: string): Promise<PageView> {
            const url = new URL(rawUrl);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
              throw new BlockedAddressError(url.hostname, "only http and https can be opened");
            }
            // The proxy checks again for every connection; this is for a clear error up front.
            await resolvePublicAddress(url.hostname, guard);
            const response = await page.goto(url.href, {
              waitUntil: "domcontentloaded",
              timeout: NAVIGATION_TIMEOUT_MS,
            });
            if (response?.headers()[GUARD_BLOCK_HEADER] !== undefined) {
              throw new BlockedAddressError(new URL(page.url()).hostname, "address not allowed");
            }
            await page.waitForLoadState("load", { timeout: LOAD_SETTLE_TIMEOUT_MS }).catch(() => {});
            await page.waitForTimeout(SETTLE_MS);
            part = 0;
            return read();
          },
          linkUrl(ref: string): string | null {
            const match = /^L(\d{1,4})$/i.exec(ref.trim());
            return match ? (links[Number(match[1]) - 1] ?? null) : null;
          },
          async scroll(): Promise<PageView | null> {
            const before = await read();
            if (before.part >= before.parts) {
              return null;
            }
            part += 1;
            await page.evaluate(
              `window.scrollTo(0, document.documentElement.scrollHeight * ${part / before.parts})`,
            );
            await page.waitForTimeout(SETTLE_MS);
            return read();
          },
          screenshot(): Promise<Buffer> {
            return page.screenshot({ type: "jpeg", quality: 70, timeout: SCREENSHOT_TIMEOUT_MS });
          },
          close,
        };
      } catch (error: unknown) {
        await close();
        throw error;
      }
    },
  };
}
