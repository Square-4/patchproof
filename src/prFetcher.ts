export interface ParsedPrUrl {
  owner: string;
  repo: string;
  prNumber: number;
  htmlUrl: string;
}

export interface FetchedGitHubPr {
  owner: string;
  repo: string;
  prNumber: number;
  title: string;
  author: string;
  htmlUrl: string;
  diff: string;
  state: string;
}

export function parseGitHubPrUrl(input: string): ParsedPrUrl | null {
  const m = input.trim().match(/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/, '');
  const prNumber = Number(m[3]);
  if (!Number.isInteger(prNumber) || prNumber <= 0) return null;
  return {
    owner,
    repo,
    prNumber,
    htmlUrl: `https://github.com/${owner}/${repo}/pull/${prNumber}`,
  };
}

export async function fetchGitHubPr(
  parsed: ParsedPrUrl,
  token?: string,
): Promise<FetchedGitHubPr> {
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'PatchProof/0.1 (PR checker)',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const apiUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/pulls/${parsed.prNumber}`;
  const [metaResp, diffResp] = await Promise.all([
    fetch(apiUrl, {
      headers: { ...baseHeaders, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    }),
    fetch(apiUrl, {
      headers: { ...baseHeaders, Accept: 'application/vnd.github.v3.diff' },
      signal: AbortSignal.timeout(15000),
    }),
  ]);

  if (!metaResp.ok) {
    throw new Error(`GitHub PR metadata HTTP ${metaResp.status} for ${parsed.owner}/${parsed.repo}#${parsed.prNumber}`);
  }
  if (!diffResp.ok) {
    throw new Error(`GitHub PR diff HTTP ${diffResp.status} for ${parsed.owner}/${parsed.repo}#${parsed.prNumber}`);
  }

  const meta = (await metaResp.json()) as {
    title?: string;
    state?: string;
    html_url?: string;
    user?: { login?: string };
  };
  const diff = await diffResp.text();

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    prNumber: parsed.prNumber,
    title: String(meta.title ?? `PR #${parsed.prNumber}`),
    author: String(meta.user?.login ?? 'unknown'),
    htmlUrl: String(meta.html_url ?? parsed.htmlUrl),
    state: String(meta.state ?? 'unknown'),
    diff,
  };
}
