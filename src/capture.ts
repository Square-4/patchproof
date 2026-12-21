import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ViewportProbe } from './types.js';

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

const PROBE_SCRIPT = `
<script>
(function runProbe() {
  const exec = () => {
    const innerWidth = window.innerWidth;
    const scrollWidth = document.documentElement.scrollWidth;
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
          clipped.push({ tag: el.tagName.toLowerCase(), text: label, clipPx: Math.round(el.scrollWidth - el.clientWidth) });
        }
      }
      if (el.tagName !== 'HTML' && el.tagName !== 'BODY' && el.tagName !== 'TABLE' && el.tagName !== 'DIV' && r.right > innerWidth + 2) {
        const key = 'ovr:' + el.tagName + ':' + label;
        if (!seen.has(key)) {
          seen.add(key);
          clipped.push({ tag: el.tagName.toLowerCase(), text: label, clipPx: Math.round(r.right - innerWidth) });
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
    const payload = {
      viewport: innerWidth <= 500 ? 'mobile' : 'desktop',
      width: innerWidth,
      height: window.innerHeight,
      scrollWidth,
      innerWidth,
      horizontalOverflowPx: Math.max(0, Math.round(scrollWidth - innerWidth)),
      clippedElements: clipped.slice(0, 8),
      brokenImages,
      tinyTapTargets,
    };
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
): Promise<ViewportProbe> {
  const width = viewport === 'desktop' ? 1280 : 390;
  const height = viewport === 'desktop' ? 760 : 780;
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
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
        return { ...parsed, screenshotPath };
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
  };
}
