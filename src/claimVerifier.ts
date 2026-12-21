import type { ClaimVerification, ExtractedClaim, PatchProofConfig, StageStatus } from './types.js';

interface TavilyResult {
  title?: string;
  url?: string;
  content?: string;
}

async function checkUrlStatus(url: string): Promise<{ status?: number; finalUrl?: string; error?: string }> {
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'PatchProof/0.1 link-check' },
      signal: AbortSignal.timeout(8000),
    });
    return { status: resp.status, finalUrl: resp.url };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function tavilySearch(query: string, apiKey: string): Promise<TavilyResult[]> {
  const resp = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: 3,
      include_answer: false,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`Tavily HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { results?: TavilyResult[] };
  return data.results ?? [];
}

async function judgeContradiction(
  claim: ExtractedClaim,
  results: TavilyResult[],
  cfg: PatchProofConfig,
): Promise<{ status: 'pass' | 'warn' | 'fail'; reason: string } | null> {
  if (!cfg.nebiusApiKey || !results.length) return null;
  const evidence = results
    .map((r, i) => `[${i + 1}] ${r.title ?? ''} (${r.url ?? ''}): ${(r.content ?? '').slice(0, 320)}`)
    .join('\n');
  const prompt = [
    'Check if this added PR claim contradicts the live search snippets.',
    `Claim: ${claim.text}`,
    `Evidence:\n${evidence}`,
    'Return ONLY JSON: {"status":"pass"|"warn"|"fail","reason":"one short sentence"}',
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
      signal: AbortSignal.timeout(20000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const raw = data.choices?.[0]?.message?.content ?? '';
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]) as { status?: string; reason?: string };
    const status = parsed.status === 'fail' ? 'fail' : parsed.status === 'warn' ? 'warn' : 'pass';
    return { status, reason: String(parsed.reason ?? 'Checked against live sources.') };
  } catch {
    return null;
  }
}

export async function verifyClaims(
  claims: ExtractedClaim[],
  cfg: PatchProofConfig,
  options: { skipNetwork?: boolean } = {},
): Promise<{ findings: ClaimVerification[]; stage: StageStatus }> {
  const findings: ClaimVerification[] = [];
  let liveTavilyHits = 0;
  let linkChecks = 0;

  for (const claim of claims) {
    if (claim.url) {
      if (options.skipNetwork) {
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.url,
          status: 'warn',
          reason: 'Network check skipped in offline mode.',
          source: 'offline-heuristic',
        });
        continue;
      }

      linkChecks += 1;
      const check = await checkUrlStatus(claim.url);
      if (check.error) {
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.url,
          status: 'warn',
          reason: `Could not reach URL (${check.error}).`,
          source: 'local-probe',
        });
      } else if (check.status && check.status >= 400) {
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.url,
          status: check.status === 404 || check.status === 410 ? 'fail' : 'warn',
          httpStatus: check.status,
          finalUrl: check.finalUrl,
          reason: `URL returned HTTP ${check.status}.`,
          evidenceUrl: check.finalUrl ?? claim.url,
          source: 'local-probe',
        });
      } else {
        const redirected = check.finalUrl && check.finalUrl !== claim.url;
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.url,
          status: redirected ? 'warn' : 'pass',
          httpStatus: check.status,
          finalUrl: check.finalUrl,
          reason: redirected
            ? `Redirected to ${check.finalUrl} (HTTP ${check.status}).`
            : `Reachable (HTTP ${check.status}).`,
          evidenceUrl: check.finalUrl ?? claim.url,
          source: 'local-probe',
        });
      }
      continue;
    }

    if (cfg.tavilyApiKey && !options.skipNetwork) {
      try {
        const results = await tavilySearch(claim.text, cfg.tavilyApiKey);
        liveTavilyHits += 1;
        const judged = await judgeContradiction(claim, results, cfg);
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.text,
          status: judged?.status ?? 'warn',
          reason: judged?.reason ?? `Found ${results.length} Tavily result(s); review manually (no NEBIUS_API_KEY).`,
          evidenceUrl: results[0]?.url,
          evidenceSnippet: results[0]?.content?.slice(0, 180),
          source: 'tavily',
        });
        continue;
      } catch (err) {
        findings.push({
          claimId: claim.id,
          file: claim.file,
          line: claim.line,
          kind: claim.kind,
          claim: claim.text,
          status: 'warn',
          reason: `Tavily error: ${err instanceof Error ? err.message : String(err)}`,
          source: 'offline-heuristic',
        });
        continue;
      }
    }

    findings.push({
      claimId: claim.id,
      file: claim.file,
      line: claim.line,
      kind: claim.kind,
      claim: claim.text,
      status: 'warn',
      reason: 'Unverified without TAVILY_API_KEY. Set key to check this claim against live docs.',
      source: 'offline-heuristic',
    });
  }

  const stage: StageStatus = cfg.tavilyApiKey && !options.skipNetwork
    ? {
        name: 'Claim & link verification',
        mode: 'live',
        modelOrEndpoint: 'api.tavily.com/search',
        detail: `Ran ${linkChecks} HTTP link check(s) and ${liveTavilyHits} Tavily search(es).`,
      }
    : {
        name: 'Claim & link verification',
        mode: options.skipNetwork ? 'offline-fallback' : 'local',
        modelOrEndpoint: 'HTTP GET + Tavily (optional)',
        detail: options.skipNetwork
          ? 'Network checks skipped.'
          : `Ran ${linkChecks} live HTTP link check(s); TAVILY_API_KEY not set for text-claim searches.`,
      };

  return { findings, stage };
}
