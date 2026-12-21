import type { DiffHunkFile, ExtractedClaim, PatchProofConfig, StageStatus } from './types.js';

const URL_RE = /https?:\/\/[^\s)"'<>`]+/g;
const VERSION_RE = /\b(?:v|version\s+|sdk\s+|node\s+)(\d+\.\d+(?:\.\d+)?)\b/i;
const MONEY_RE = /\$\d[\d,]*(?:\.\d{1,2})?(?:\s*\/\s*(?:mo|month|yr|year|article|hr))?/i;
const DATE_RE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+202\d\b/i;
const STATUS_RE = /\b(?:open|accepting submissions|free|live now|unlimited|active|closed|deprecated)\b/i;

function cleanUrl(u: string): string {
  return u.replace(/[.,;:]+$/, '');
}

function stripTags(line: string): string {
  return line.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractClaimsHeuristic(files: DiffHunkFile[]): ExtractedClaim[] {
  const claims: ExtractedClaim[] = [];
  const seen = new Set<string>();
  let idx = 1;

  for (const file of files) {
    for (const entry of file.added) {
      const line = entry.text.trim();
      if (!line || line.startsWith('//') || line.startsWith('/*')) continue;

      const urls = line.match(URL_RE) ?? [];
      for (const rawUrl of urls) {
        const url = cleanUrl(rawUrl);
        if (url.includes('127.0.0.1') || url.includes('localhost')) continue;
        const key = `url:${url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        claims.push({
          id: `c${idx++}`,
          file: file.path,
          line: entry.line,
          kind: 'url',
          text: line.slice(0, 140),
          url,
          source: 'offline-heuristic',
        });
      }

      const plain = stripTags(line);
      if (!plain || plain.endsWith(':')) continue;

      if (MONEY_RE.test(plain) && (file.isDocFile || plain.length < 180)) {
        const key = `price:${file.path}:${plain.slice(0, 80)}`;
        if (!seen.has(key)) {
          seen.add(key);
          claims.push({
            id: `c${idx++}`,
            file: file.path,
            line: entry.line,
            kind: 'pricing',
            text: plain.slice(0, 160),
            source: 'offline-heuristic',
          });
        }
      } else if (DATE_RE.test(plain) && STATUS_RE.test(plain)) {
        claims.push({
          id: `c${idx++}`,
          file: file.path,
          line: entry.line,
          kind: 'deadline',
          text: plain.slice(0, 160),
          source: 'offline-heuristic',
        });
      } else if (
        urls.length === 0 &&
        STATUS_RE.test(plain) &&
        /program|api|endpoint|grant|bounty|beta|plan|docs/i.test(plain)
      ) {
        claims.push({
          id: `c${idx++}`,
          file: file.path,
          line: entry.line,
          kind: 'program-status',
          text: plain.slice(0, 160),
          source: 'offline-heuristic',
        });
      } else if (VERSION_RE.test(plain) && file.isDocFile) {
        claims.push({
          id: `c${idx++}`,
          file: file.path,
          line: entry.line,
          kind: 'version',
          text: plain.slice(0, 140),
          source: 'offline-heuristic',
        });
      }
    }
  }

  return claims.slice(0, 20);
}

export async function extractClaims(
  files: DiffHunkFile[],
  cfg: PatchProofConfig,
): Promise<{ claims: ExtractedClaim[]; stage: StageStatus }> {
  const heuristic = extractClaimsHeuristic(files);

  if (!cfg.nebiusApiKey) {
    return {
      claims: heuristic,
      stage: {
        name: 'Claim extraction',
        mode: 'offline-fallback',
        modelOrEndpoint: cfg.lightningModel,
        detail: `NEBIUS_API_KEY not set; extracted ${heuristic.length} claim(s) locally.`,
      },
    };
  }

  const diffSnippet = files
    .map((f) => {
      const lines = f.added.map((a) => `+${a.line}: ${a.text}`).join('\n');
      return `FILE ${f.path}\n${lines}`;
    })
    .join('\n\n')
    .slice(0, 12000);

  const prompt = [
    'Read these added git diff lines and return ONLY a JSON array of factual claims worth verifying against live docs or URLs.',
    'Each item must have keys: file, line (number), kind ("url"|"version"|"pricing"|"deadline"|"program-status"), text, url (optional string).',
    'Skip internal variable names and code comments. Max 12 items.',
    diffSnippet,
  ].join('\n\n');

  try {
    const resp = await fetch(`${cfg.nebiusBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.nebiusApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cfg.lightningModel,
        temperature: 0,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(25000),
    });

    if (!resp.ok) {
      throw new Error(`Nebius HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const raw = data.choices?.[0]?.message?.content ?? '[]';
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : '[]') as Array<{
      file?: string;
      line?: number;
      kind?: ExtractedClaim['kind'];
      text?: string;
      url?: string;
    }>;

    const claims: ExtractedClaim[] = parsed
      .filter((item) => item && typeof item.text === 'string' && item.text.trim().length > 0)
      .map((item, i) => ({
        id: `n${i + 1}`,
        file: String(item.file ?? 'diff'),
        line: Number(item.line ?? 0),
        kind: item.kind ?? 'program-status',
        text: item.text!.trim().slice(0, 180),
        url: item.url ? cleanUrl(String(item.url)) : undefined,
        source: 'nebius-lightning',
      }));

    return {
      claims: claims.length ? claims : heuristic,
      stage: {
        name: 'Claim extraction',
        mode: 'live',
        modelOrEndpoint: cfg.lightningModel,
        detail: `Extracted ${claims.length} claim(s) via Nebius Token Factory.`,
      },
    };
  } catch (err) {
    return {
      claims: heuristic,
      stage: {
        name: 'Claim extraction',
        mode: 'offline-fallback',
        modelOrEndpoint: cfg.lightningModel,
        detail: `Nebius call failed (${err instanceof Error ? err.message : String(err)}); used local extractor (${heuristic.length} claim(s)).`,
      },
    };
  }
}
