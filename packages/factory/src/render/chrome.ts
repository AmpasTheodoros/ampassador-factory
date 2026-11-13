import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DomainError } from "@aaf/core";

/**
 * Dependency-free headless Chrome/Edge driver over the Chrome DevTools Protocol. Ported from SimplyClone's
 * studio/ampassador-launch/cdp.mjs (the renderer behind its Clay and launch videos): one browser at low priority, a
 * page driven by `setT(t)`, one screenshot per frame. Nothing here loads a remote page: the renderer serves its own
 * files on 127.0.0.1 and the browser runs with a throwaway profile that is deleted on close.
 */

let configuredChrome: string | undefined;
export function configureChrome(p: string | undefined) {
  configuredChrome = p;
}
const CANDIDATES = () =>
  [
    configuredChrome,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"), // per-user install (Windows)
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];

/** The browser this machine would use, or null. */
export function chromePath(): string | null {
  return CANDIDATES().find((p) => fs.existsSync(p)) ?? null;
}

export interface ChromePage {
  eval<T = unknown>(expr: string): Promise<T>;
  waitFor(expr: string, ms?: number): Promise<void>;
  goto(url: string): Promise<void>;
  /** JPEG (default) or PNG screenshot of the viewport */
  shot(format?: "jpeg" | "png", quality?: number): Promise<Buffer>;
  viewport(width: number, height: number): Promise<void>;
  logs: { type: string; text: string }[];
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GPU flags for WebGL renders (three_cinematic). Off for the DOM renderers, which keep their original launch line. */
function gpuArgs(): string[] {
  const angle = process.platform === "win32" ? ["--use-angle=d3d11"] : process.platform === "darwin" ? ["--use-angle=metal"] : [];
  return ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-webgl", "--disable-gpu-vsync", "--run-all-compositor-stages-before-draw", ...angle];
}

export async function launchChrome(o: { width: number; height: number; gpu?: boolean; jsHeapMb?: number }): Promise<ChromePage> {
  const exe = chromePath();
  if (!exe) throw new DomainError("render_failed", "No Chrome or Edge on this render worker (set AAF_CHROME to its path)");
  const udd = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-chrome-"));
  const proc: ChildProcess = spawn(
    exe,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${udd}`,
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-background-networking",
      "--mute-audio",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      `--window-size=${o.width},${o.height}`,
      ...(o.gpu ? gpuArgs() : []),
      ...(o.jsHeapMb ? [`--js-flags=--max-old-space-size=${o.jsHeapMb}`] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  try {
    os.setPriority(proc.pid!, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* best effort */
  }
  // the port is chosen by Chrome (no collisions between parallel renders) and announced on stderr
  const wsUrl = await new Promise<string>((res, rej) => {
    let buf = "";
    // generous: a render worker may be busy (encoding, other renders) when the browser starts
    const t = setTimeout(() => rej(new DomainError("render_failed", "Chrome did not start (no DevTools endpoint)")), 90_000);
    proc.stderr!.on("data", (d: Buffer) => {
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(t);
        res(m[1]!);
      }
    });
    proc.once("exit", () => rej(new DomainError("render_failed", "Chrome exited at start")));
  });
  const port = new URL(wsUrl).port;
  let list: { type: string; webSocketDebuggerUrl: string }[] = [];
  for (let i = 0; i < 60 && !list.some((t) => t.type === "page"); i++) {
    try {
      list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as typeof list;
    } catch {
      await sleep(150);
    }
  }
  const target = list.find((t) => t.type === "page");
  if (!target) throw new DomainError("render_failed", "Chrome has no page target");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  const logs: ChromePage["logs"] = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as {
      id?: number;
      error?: { message: string };
      result?: unknown;
      method?: string;
      params?: Record<string, any>;
    };
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id)!;
      pending.delete(m.id);
      if (m.error) p.rej(new Error(m.error.message));
      else p.res(m.result);
    } else if (m.method === "Runtime.exceptionThrown")
      logs.push({ type: "exception", text: m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text });
    else if (m.method === "Runtime.consoleAPICalled")
      logs.push({ type: m.params?.type, text: (m.params?.args ?? []).map((a: { value?: unknown; description?: string }) => a.value ?? a.description).join(" ") });
  };
  const send = <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) =>
    new Promise<T>((res, rej) => {
      const i = ++id;
      pending.set(i, { res: res as (v: unknown) => void, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  const page: ChromePage = {
    logs,
    async viewport(width, height) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    },
    async eval<T>(expr: string) {
      const r = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
        "Runtime.evaluate",
        { expression: expr, returnByValue: true, awaitPromise: true },
      );
      if (r.exceptionDetails) throw new DomainError("render_failed", `page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
    async waitFor(expr, ms = 15_000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        try {
          if (await page.eval(expr)) return;
        } catch {
          /* page still loading */
        }
        await sleep(100);
      }
      throw new DomainError("render_failed", `timeout waiting for ${expr}`);
    },
    async goto(url) {
      await send("Page.navigate", { url });
      await sleep(200);
      await page.waitFor('document.readyState === "complete"');
    },
    async shot(format = "jpeg", quality = 92) {
      const r = await send<{ data: string }>("Page.captureScreenshot", format === "png" ? { format } : { format, quality });
      return Buffer.from(r.data, "base64");
    },
    async close() {
      try {
        ws.close();
      } catch {
        /* closed */
      }
      // Chrome's GPU and renderer helpers are children of the browser process: on Windows end the whole tree first,
      // while the parent still exists (killing the parent alone can orphan them)
      if (process.platform === "win32" && proc.pid && proc.exitCode === null) {
        try {
          spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore", timeout: 10_000 });
        } catch {
          /* best effort */
        }
      }
      try {
        proc.kill();
      } catch {
        /* gone */
      }
      await new Promise<void>((r) => {
        if (proc.exitCode !== null) return r();
        proc.once("exit", () => r());
        setTimeout(r, 4000);
      });
      for (let i = 0; i < 10; i++) {
        try {
          fs.rmSync(udd, { recursive: true, force: true });
          break;
        } catch {
          await sleep(300);
        }
      }
    },
  };
  await page.viewport(o.width, o.height);
  return page;
}
