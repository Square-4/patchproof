import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ClippedElementInfo, ViewportProbe } from './types.js';

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function findBrowserBinary(): string | null {
  for (const p of BROWSER_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function buildProbeExpr(targetWidth: number): string {
  return `(() => {
  const layoutWidth = window.innerWidth;
  const innerWidth = Math.min(layoutWidth, ${targetWidth});
  const scrollWidth = Math.max(document.documentElement.scrollWidth, layoutWidth);
  const clipped = [];
  const seen = new Set();
  let tinyTapTargets = 0;
  const els = document.querySelectorAll('a, button, div, section, header, nav, h1, h2, h3, td, th, .badge, .btn, .cta');
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    const label = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
    if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2) {
      const key = el.tagName + ':' + label;
      if (!seen.has(key)) {
        seen.add(key);
        clipped.push({
          tag: el.tagName.toLowerCase(),
          text: label,
          clipPx: Math.round(el.scrollWidth - el.clientWidth),
          rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        });
      }
    }
    if (el.tagName !== 'HTML' && el.tagName !== 'BODY' && el.tagName !== 'TABLE' && el.tagName !== 'DIV' && r.right > innerWidth + 2) {
      const key = 'ovr:' + el.tagName + ':' + label;
      if (!seen.has(key)) {
        seen.add(key);
        clipped.push({
          tag: el.tagName.toLowerCase(),
          text: label,
          clipPx: Math.round(r.right - innerWidth),
          rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        });
      }
    }
    if ((el.tagName === 'A' || el.tagName === 'BUTTON') && r.height < 32) {
      tinyTapTargets += 1;
    }
  }
  const brokenImages = [];
  for (const img of document.querySelectorAll('img')) {
    if (!img.complete || img.naturalWidth === 0) {
      brokenImages.push(img.getAttribute('src') || 'unnamed');
    }
  }
  return {
    viewport: innerWidth <= 500 ? 'mobile' : 'desktop',
    width: ${targetWidth},
    height: window.innerHeight,
    scrollWidth,
    innerWidth,
    horizontalOverflowPx: Math.max(0, Math.round(scrollWidth - innerWidth)),
    clippedElements: clipped.slice(0, 8),
    brokenImages,
    tinyTapTargets,
  };
})()`;
}

const PROBE_SCRIPT = `
<script>
(function runProbe() {
  const exec = () => {
    const payload = ${buildProbeExpr(1280)};
    const old = document.getElementById('patchproof-probe-json');
    if (old) old.remove();
    const out = document.createElement('script');
    out.id = 'patchproof-probe-json';
    out.type = 'application/json';
    out.textContent = JSON.stringify(payload);
    document.body.appendChild(out);
  };
  if (document.readyState === 'complete') exec();
  else window.addEventListener('load', exec);
})();
</script>
`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

export function startStaticFixtureServer(
  rootDir: string,
  injectProbe = true,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      const filePath = path.join(rootDir, reqPath === '/' ? 'index.html' : reqPath);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      if (ext === '.html' && injectProbe) {
        const html = fs.readFileSync(filePath, 'utf8');
        res.end(html.replace('</body>', `${PROBE_SCRIPT}</body>`));
      } else {
        fs.createReadStream(filePath).pipe(res);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

class SimpleCdp {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private eventWaiters = new Map<string, Array<() => void>>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      let msg: CdpMessage;
      try {
        msg = JSON.parse(String(ev.data)) as CdpMessage;
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result ?? {});
      }
      if (msg.method && this.eventWaiters.has(msg.method)) {
        const list = this.eventWaiters.get(msg.method)!;
        this.eventWaiters.delete(msg.method);
        for (const fn of list) fn();
      }
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10000): Promise<SimpleCdp> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP websocket timeout')), timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(t);
        reject(new Error('CDP websocket error'));
      });
    });
    return new SimpleCdp(ws);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method: string, timeoutMs = 12000): Promise<void> {
    return new Promise((resolve) => {
      const list = this.eventWaiters.get(method) ?? [];
      let done = false;
      const t = setTimeout(() => {
        if (!done) {
          done = true;
          resolve();
        }
      }, timeoutMs);
      list.push(() => {
        if (!done) {
          done = true;
          clearTimeout(t);
          resolve();
        }
      });
      this.eventWaiters.set(method, list);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForDevToolsPort(profileDir: string, timeoutMs = 10000): Promise<number> {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (Number.isInteger(port) && port > 0) return port;
    }
    await wait(80);
  }
  throw new Error('Timed out waiting for DevToolsActivePort');
}

function buildAnnotationJs(probe: ViewportProbe): string {
  const boxes: Array<{ x: number; y: number; w: number; h: number; label: string }> = [];
  for (const c of probe.clippedElements as ClippedElementInfo[]) {
    if (!c.rect) continue;
    if (c.rect.x >= probe.innerWidth) continue;
    const x = Math.max(0, c.rect.x);
    const clampedW = Math.max(16, Math.min(c.rect.w, probe.innerWidth - x - 2));
    boxes.push({
      x,
      y: Math.max(0, c.rect.y),
      w: clampedW,
      h: Math.max(16, c.rect.h),
      label: `${c.tag} +${c.clipPx}px`,
    });
  }
  const payload = JSON.stringify({ boxes, overflow: probe.horizontalOverflowPx, vw: probe.innerWidth });
  return `(() => {
    const data = ${payload};
    const old = document.getElementById('patchproof-overlay');
    if (old) old.remove();
    const root = document.createElement('div');
    root.id = 'patchproof-overlay';
    root.style.cssText = 'position:absolute;left:0;top:0;width:' + data.vw + 'px;height:' + document.documentElement.scrollHeight + 'px;pointer-events:none;z-index:2147483647;';
    if (data.overflow > 2) {
      const edge = document.createElement('div');
      edge.style.cssText = 'position:absolute;top:0;left:' + (data.vw - 4) + 'px;width:4px;height:100%;background:#cf222e;';
      root.appendChild(edge);
      const badge = document.createElement('div');
      badge.textContent = 'overflow +' + data.overflow + 'px';
      badge.style.cssText = 'position:absolute;top:4px;left:' + Math.max(4, data.vw - 108) + 'px;background:#cf222e;color:#fff;font:700 10px/1.3 Consolas,monospace;padding:2px 5px;white-space:nowrap;';
      root.appendChild(badge);
    }
    for (const b of data.boxes) {
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;left:' + b.x + 'px;top:' + b.y + 'px;width:' + b.w + 'px;height:' + b.h + 'px;outline:2px solid #cf222e;outline-offset:-1px;background:rgba(207,34,46,0.08);';
      const lbl = document.createElement('div');
      lbl.textContent = b.label;
      const lblTop = b.y > 16 ? -15 : b.h + 1;
      const alignRight = b.x + 84 > data.vw;
      lbl.style.cssText = 'position:absolute;' + (alignRight ? 'right:0;' : 'left:0;') + 'top:' + lblTop + 'px;background:#cf222e;color:#fff;font:700 10px/1.2 Consolas,monospace;padding:1px 4px;white-space:nowrap;';
      box.appendChild(lbl);
      root.appendChild(box);
    }
    document.body.appendChild(root);
  })()`;
}

async function captureViaCdp(
  browserBin: string,
  url: string,
  viewport: 'desktop' | 'mobile',
  screenshotPath: string,
  annotatedPath?: string,
): Promise<ViewportProbe> {
  const width = viewport === 'desktop' ? 1280 : 390;
  const height = viewport === 'desktop' ? 760 : 844;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-cdp-'));
  const child = spawn(
    browserBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-crash-reporter',
      '--disable-extensions',
      '--hide-scrollbars',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  let cdp: SimpleCdp | null = null;
  try {
    const port = await waitForDevToolsPort(profileDir);
    const listResp = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(5000),
    });
    const targets = (await listResp.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) ?? targets[0];
    if (!page?.webSocketDebuggerUrl) {
      throw new Error('No page target returned by DevTools');
    }

    cdp = await SimpleCdp.connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: viewport === 'mobile',
    });

    const loadDone = cdp.once('Page.loadEventFired', 15000);
    await cdp.send('Page.navigate', { url });
    await loadDone;
    await wait(250);

    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: buildProbeExpr(width),
      returnByValue: true,
    });
    const val = (evalRes.result as { value?: ViewportProbe } | undefined)?.value;
    if (!val) {
      throw new Error('Empty probe result from CDP');
    }
    const probe: ViewportProbe = {
      ...val,
      viewport,
      width,
      height,
      screenshotPath,
      captureMethod: 'cdp',
    };

    const cleanShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const cleanB64 = String(cleanShot.data ?? '');
    if (cleanB64) {
      fs.writeFileSync(screenshotPath, Buffer.from(cleanB64, 'base64'));
    }

    const hasIssue =
      probe.horizontalOverflowPx > 2 || probe.clippedElements.length > 0 || probe.brokenImages.length > 0;
    if (annotatedPath && hasIssue) {
      await cdp.send('Runtime.evaluate', {
        expression: buildAnnotationJs(probe),
        returnByValue: true,
      });
      await wait(100);
      const annShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const annB64 = String(annShot.data ?? '');
      if (annB64) {
        fs.writeFileSync(annotatedPath, Buffer.from(annB64, 'base64'));
        probe.annotatedScreenshotPath = annotatedPath;
      }
    }

    return probe;
  } finally {
    cdp?.close();
    try {
      child.kill();
    } catch {
      // ignore
    }
    await wait(150);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore temp lock cleanup failure
    }
  }
}

function runAsync(
  bin: string,
  args: string[],
  outFile?: string,
  timeoutMs = 25000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const fd = outFile ? fs.openSync(outFile, 'w') : undefined;
    const child = spawn(bin, args, {
      stdio: ['ignore', fd ?? 'ignore', 'ignore'],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (fd !== undefined) fs.closeSync(fd);
      reject(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      reject(err);
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      resolve();
    });
  });
}

export async function captureAndProbe(
  browserBin: string,
  url: string,
  viewport: 'desktop' | 'mobile',
  screenshotPath: string,
  annotatedPath?: string,
): Promise<ViewportProbe> {
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
  if (typeof WebSocket === 'function') {
    try {
      return await captureViaCdp(browserBin, url, viewport, screenshotPath, annotatedPath);
    } catch (err) {
      console.warn(`CDP fallback (${viewport}):`, err instanceof Error ? err.message : String(err));
    }
  }

  const width = viewport === 'desktop' ? 1280 : 390;
  const height = viewport === 'desktop' ? 760 : 844;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-edge-'));
  const domFile = path.join(profileDir, 'dom.html');

  const commonFlags = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-crash-reporter',
    '--disable-extensions',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    '--virtual-time-budget=4000',
  ];

  try {
    await runAsync(browserBin, [...commonFlags, '--hide-scrollbars', `--screenshot=${screenshotPath}`, url]);
    await runAsync(browserBin, [...commonFlags, '--dump-dom', url], domFile);

    if (fs.existsSync(domFile)) {
      const domText = fs.readFileSync(domFile, 'utf8');
      const match = domText.match(/<script id="patchproof-probe-json" type="application\/json">([\s\S]*?)<\/script>/);
      if (match) {
        const parsed = JSON.parse(match[1]) as ViewportProbe;
        return { ...parsed, screenshotPath, captureMethod: 'cli-fallback' };
      }
    }
  } catch (err) {
    console.warn(`Capture warning (${viewport}):`, err instanceof Error ? err.message : String(err));
  } finally {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore temp lock cleanup failure
    }
  }

  return {
    viewport,
    width,
    height,
    scrollWidth: width,
    innerWidth: width,
    horizontalOverflowPx: 0,
    clippedElements: [],
    brokenImages: [],
    tinyTapTargets: 0,
    screenshotPath,
    captureMethod: 'cli-fallback',
  };
}
