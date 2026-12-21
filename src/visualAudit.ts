import fs from 'node:fs';
import type { PatchProofConfig, StageStatus, ViewportProbe, VisualFinding } from './types.js';

export function compareViewportProbes(
  before: ViewportProbe[],
  after: ViewportProbe[],
): VisualFinding[] {
  const findings: VisualFinding[] = [];
  let idx = 1;

  for (const a of after) {
    const b = before.find((item) => item.viewport === a.viewport);

    if (a.horizontalOverflowPx > 2) {
      const regressed = !b || a.horizontalOverflowPx > b.horizontalOverflowPx + 2;
      findings.push({
        id: `v${idx++}`,
        viewport: a.viewport,
        status: regressed ? 'fail' : 'warn',
        rule: 'horizontal-overflow',
        summary: `${a.viewport} overflows horizontally by ${a.horizontalOverflowPx}px`,
        detail: `scrollWidth ${a.scrollWidth}px exceeds innerWidth ${a.innerWidth}px${b ? ` (before: ${b.horizontalOverflowPx}px)` : ''}.`,
        source: 'local-probe',
      });
    }

    const prevClipped = new Set((b?.clippedElements ?? []).map((c) => `${c.tag}:${c.text}`));
    for (const c of a.clippedElements) {
      const isNew = !prevClipped.has(`${c.tag}:${c.text}`);
      findings.push({
        id: `v${idx++}`,
        viewport: a.viewport,
        status: isNew ? 'fail' : 'warn',
        rule: 'clipped-element',
        summary: `${a.viewport} clips <${c.tag}> "${c.text.slice(0, 42)}" by ${c.clipPx}px`,
        detail: isNew ? 'Newly clipped in after snapshot.' : 'Already clipped before this diff.',
        source: 'local-probe',
      });
    }

    for (const img of a.brokenImages) {
      findings.push({
        id: `v${idx++}`,
        viewport: a.viewport,
        status: 'fail',
        rule: 'broken-image',
        summary: `${a.viewport} failed to load image ${img}`,
        detail: 'Image naturalWidth was 0 after render.',
        source: 'local-probe',
      });
    }

    if (a.viewport === 'mobile' && a.tinyTapTargets > (b?.tinyTapTargets ?? 0)) {
      findings.push({
        id: `v${idx++}`,
        viewport: 'mobile',
        status: 'warn',
        rule: 'small-tap-target',
        summary: `mobile tap targets under 32px increased (${b?.tinyTapTargets ?? 0} -> ${a.tinyTapTargets})`,
        detail: 'Interactive buttons or links smaller than 32px tall are hard to tap on phones.',
        source: 'local-probe',
      });
    }
  }

  return findings;
}

export async function runVlVisualAudit(
  beforeShotPath: string | undefined,
  afterShotPath: string | undefined,
  viewport: 'desktop' | 'mobile',
  cfg: PatchProofConfig,
): Promise<{ findings: VisualFinding[]; stage: StageStatus }> {
  if (!cfg.nebiusApiKey || !beforeShotPath || !afterShotPath) {
    return {
      findings: [],
      stage: {
        name: `VL screenshot audit (${viewport})`,
        mode: 'offline-fallback',
        modelOrEndpoint: cfg.vlModel,
        detail: cfg.nebiusApiKey
          ? 'Missing before/after screenshot paths.'
          : 'NEBIUS_API_KEY not set; DOM geometry probes ran locally instead.',
      },
    };
  }

  if (!fs.existsSync(beforeShotPath) || !fs.existsSync(afterShotPath)) {
    return {
      findings: [],
      stage: {
        name: `VL screenshot audit (${viewport})`,
        mode: 'skipped',
        modelOrEndpoint: cfg.vlModel,
        detail: 'Screenshot file not found on disk.',
      },
    };
  }

  try {
    const beforeB64 = fs.readFileSync(beforeShotPath).toString('base64');
    const afterB64 = fs.readFileSync(afterShotPath).toString('base64');

    const resp = await fetch(`${cfg.nebiusBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.nebiusApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cfg.vlModel,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Compare the BEFORE and AFTER ${viewport} screenshots of a web page. List only concrete visual regressions (clipping, overlap, broken wrapping, unreadable contrast, horizontal overflow, missing elements). Return ONLY JSON array: [{"status":"fail"|"warn","rule":"short-slug","summary":"one line","detail":"where on page"}]. Return [] if no regression.`,
              },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${beforeB64}` } },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${afterB64}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!resp.ok) {
      throw new Error(`Nebius VL HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const raw = data.choices?.[0]?.message?.content ?? '[]';
    const m = raw.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(m ? m[0] : '[]') as Array<{
      status?: string;
      rule?: string;
      summary?: string;
      detail?: string;
    }>;

    const findings: VisualFinding[] = parsed
      .filter((x) => x && typeof x.summary === 'string')
      .map((x, i) => ({
        id: `vl-${viewport}-${i + 1}`,
        viewport,
        status: x.status === 'fail' ? 'fail' : 'warn',
        rule: String(x.rule ?? 'vl-regression'),
        summary: x.summary!.trim(),
        detail: String(x.detail ?? ''),
        source: 'nebius-vl',
      }));

    return {
      findings,
      stage: {
        name: `VL screenshot audit (${viewport})`,
        mode: 'live',
        modelOrEndpoint: cfg.vlModel,
        detail: `Found ${findings.length} visual finding(s) via Nemotron VL.`,
      },
    };
  } catch (err) {
    return {
      findings: [],
      stage: {
        name: `VL screenshot audit (${viewport})`,
        mode: 'offline-fallback',
        modelOrEndpoint: cfg.vlModel,
        detail: `Nebius VL call failed (${err instanceof Error ? err.message : String(err)}); kept local DOM probe results.`,
      },
    };
  }
}
