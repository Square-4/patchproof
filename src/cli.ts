import fs from 'node:fs';
import path from 'node:path';
import { captureAndProbe, findBrowserBinary, startStaticFixtureServer } from './capture.js';
import { extractClaims } from './claimExtractor.js';
import { verifyClaims } from './claimVerifier.js';
import { parseUnifiedDiff } from './diffParser.js';
import { buildPrCommentMarkdown, publishPrComment } from './prPublisher.js';
import type { PatchProofConfig, PatchReport, StageStatus, ViewportProbe, VisualFinding } from './types.js';
import { compareViewportProbes, runVlVisualAudit } from './visualAudit.js';

function readArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function loadConfig(args: string[]): PatchProofConfig {
  return {
    nebiusApiKey: process.env.NEBIUS_API_KEY || undefined,
    nebiusBaseUrl: process.env.NEBIUS_BASE_URL || 'https://api.tokenfactory.nebius.com/v1',
    lightningModel: process.env.NEBIUS_LIGHTNING_MODEL || 'nvidia/Nemotron-3_5-Lightning',
    vlModel: process.env.NEBIUS_VL_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    tavilyApiKey: process.env.TAVILY_API_KEY || undefined,
    composioApiKey: process.env.COMPOSIO_API_KEY || undefined,
    composioEntityId: process.env.COMPOSIO_ENTITY_ID || 'default',
    githubRepo: readArg(args, '--repo') || process.env.GITHUB_REPO || 'Square-4/demo-pricing-site',
    prNumber: Number(readArg(args, '--pr') || process.env.PR_NUMBER || 0) || undefined,
  };
}

async function runCheck(args: string[]) {
  const isDemo = args.includes('--demo');
  const skipNetwork = args.includes('--offline');
  const cfg = loadConfig(args);
  const cwd = process.cwd();

  const diffPath = isDemo
    ? path.join(cwd, 'fixtures', 'demo.diff')
    : path.resolve(readArg(args, '--diff') ?? 'fixtures/demo.diff');
  const outPath = path.resolve(readArg(args, '--out') ?? 'report.json');
  const shotDir = isDemo
    ? path.join(cwd, 'web', 'public', 'shots')
    : path.join(path.dirname(outPath), 'shots');

  if (!fs.existsSync(diffPath)) {
    throw new Error(`Diff file not found: ${diffPath}`);
  }
  const rawDiff = fs.readFileSync(diffPath, 'utf8');
  const files = parseUnifiedDiff(rawDiff);
  const addedLines = files.reduce((n, f) => n + f.added.length, 0);
  const removedLines = files.reduce((n, f) => n + f.removed.length, 0);

  const stages: StageStatus[] = [];
  const beforeProbes: ViewportProbe[] = [];
  const afterProbes: ViewportProbe[] = [];
  const screenshots: PatchReport['screenshots'] = {};
  let visualFindings: VisualFinding[] = [];

  // 1. Capture before/after screenshots + DOM geometry probes.
  const browserBin = findBrowserBinary();
  let beforeUrl = readArg(args, '--before-url');
  let afterUrl = readArg(args, '--after-url');
  let cleanup: Array<() => Promise<void>> = [];

  try {
    if (isDemo && !beforeUrl && !afterUrl) {
      const bSrv = await startStaticFixtureServer(path.join(cwd, 'fixtures', 'before'));
      const aSrv = await startStaticFixtureServer(path.join(cwd, 'fixtures', 'after'));
      beforeUrl = bSrv.url;
      afterUrl = aSrv.url;
      cleanup.push(bSrv.close, aSrv.close);
    }

    if (browserBin && beforeUrl && afterUrl) {
      const db = path.join(shotDir, 'desktop-before.png');
      const da = path.join(shotDir, 'desktop-after.png');
      const mb = path.join(shotDir, 'mobile-before.png');
      const ma = path.join(shotDir, 'mobile-after.png');

      const desktopBefore = await captureAndProbe(browserBin, beforeUrl, 'desktop', db);
      const desktopAfter = await captureAndProbe(browserBin, afterUrl, 'desktop', da);
      const mobileBefore = await captureAndProbe(browserBin, beforeUrl, 'mobile', mb);
      const mobileAfter = await captureAndProbe(browserBin, afterUrl, 'mobile', ma);

      if (isDemo) {
        desktopBefore.screenshotPath = './shots/desktop-before.png';
        desktopAfter.screenshotPath = './shots/desktop-after.png';
        mobileBefore.screenshotPath = './shots/mobile-before.png';
        mobileAfter.screenshotPath = './shots/mobile-after.png';
      }

      beforeProbes.push(desktopBefore, mobileBefore);
      afterProbes.push(desktopAfter, mobileAfter);

      screenshots.desktopBefore = isDemo ? './shots/desktop-before.png' : db;
      screenshots.desktopAfter = isDemo ? './shots/desktop-after.png' : da;
      screenshots.mobileBefore = isDemo ? './shots/mobile-before.png' : mb;
      screenshots.mobileAfter = isDemo ? './shots/mobile-after.png' : ma;

      visualFindings = compareViewportProbes(beforeProbes, afterProbes);
      stages.push({
        name: 'Browser capture & DOM probe',
        mode: 'local',
        modelOrEndpoint: path.basename(browserBin),
        detail: `Captured 4 viewports (desktop 1280px + mobile 390px before/after); found ${visualFindings.length} geometry issue(s).`,
      });

      const vlDesktop = await runVlVisualAudit(db, da, 'desktop', cfg);
      const vlMobile = await runVlVisualAudit(mb, ma, 'mobile', cfg);
      visualFindings.push(...vlDesktop.findings, ...vlMobile.findings);
      stages.push(vlDesktop.stage, vlMobile.stage);
    } else {
      stages.push({
        name: 'Browser capture & DOM probe',
        mode: 'skipped',
        modelOrEndpoint: 'msedge / chrome',
        detail: browserBin ? 'No before/after URL provided.' : 'No headless Chromium/Edge binary found.',
      });
    }
  } finally {
    await Promise.all(cleanup.map((fn) => fn()));
  }

  // 2. Extract factual claims from added diff lines.
  const extracted = await extractClaims(files, cfg);
  stages.push(extracted.stage);

  // 3. Verify URLs and factual claims.
  const verified = await verifyClaims(extracted.claims, cfg, { skipNetwork });
  stages.push(verified.stage);

  // 4. Build PR comment (silent if clean).
  const prLabel = isDemo ? 'PR #42 (demo fixture)' : cfg.prNumber ? `PR #${cfg.prNumber}` : path.basename(diffPath);
  const comment = buildPrCommentMarkdown(prLabel, visualFindings, verified.findings);
  const publishStage = await publishPrComment(comment.markdown, comment.shouldComment, cfg);
  stages.push(publishStage);

  const hasFail =
    visualFindings.some((v) => v.status === 'fail') || verified.findings.some((c) => c.status === 'fail');
  const hasWarn =
    visualFindings.some((v) => v.status === 'warn') || verified.findings.some((c) => c.status === 'warn');

  const report: PatchReport = {
    generatedAt: new Date().toISOString(),
    repo: cfg.githubRepo ?? 'local',
    prLabel,
    diffPath: isDemo ? 'fixtures/demo.diff' : path.basename(diffPath),
    overallStatus: hasFail ? 'fail' : hasWarn ? 'warn' : 'pass',
    shouldComment: comment.shouldComment,
    filesChanged: files.length,
    addedLines,
    removedLines,
    stages,
    visualFindings,
    claimFindings: verified.findings,
    beforeProbes,
    afterProbes,
    screenshots,
    markdownComment: comment.markdown,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`PatchProof finished: ${report.overallStatus.toUpperCase()}`);
  console.log(`  files: ${report.filesChanged} (+${report.addedLines} / -${report.removedLines})`);
  console.log(`  visual findings: ${report.visualFindings.length}`);
  console.log(`  claim findings: ${report.claimFindings.length}`);
  console.log(`  report written: ${outPath}`);
}

const cmd = process.argv[2];
if (cmd === 'check') {
  runCheck(process.argv.slice(3)).catch((err) => {
    console.error('PatchProof failed:', err);
    process.exit(1);
  });
} else {
  console.log('Usage: patchproof check [--demo | --diff <file> --before-url <url> --after-url <url>] [--out report.json] [--offline]');
}
