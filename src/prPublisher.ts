import type { ClaimVerification, PatchProofConfig, StageStatus, VisualFinding } from './types.js';

export function buildPrCommentMarkdown(
  prLabel: string,
  visualFindings: VisualFinding[],
  claimFindings: ClaimVerification[],
): { shouldComment: boolean; markdown: string } {
  const failingVisual = visualFindings.filter((v) => v.status === 'fail' || v.status === 'warn');
  const failingClaims = claimFindings.filter((c) => c.status === 'fail' || c.status === 'warn');
  const shouldComment = failingVisual.length > 0 || failingClaims.length > 0;

  if (!shouldComment) {
    return {
      shouldComment: false,
      markdown: `### PatchProof (${prLabel}): no regressions found\nAll checked viewports, links, and claims passed.`,
    };
  }

  const failCount =
    visualFindings.filter((v) => v.status === 'fail').length +
    claimFindings.filter((c) => c.status === 'fail').length;
  const warnCount =
    visualFindings.filter((v) => v.status === 'warn').length +
    claimFindings.filter((c) => c.status === 'warn').length;

  const lines: string[] = [
    `### PatchProof check (${prLabel}): ${failCount} fail, ${warnCount} warn`,
    '',
  ];

  if (failingVisual.length > 0) {
    lines.push('**Visual / layout findings**');
    lines.push('| Status | Viewport | Rule | Issue | Source |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const v of failingVisual) {
      lines.push(`| ${v.status.toUpperCase()} | ${v.viewport} | \`${v.rule}\` | ${v.summary} | ${v.source} |`);
    }
    lines.push('');
  }

  if (failingClaims.length > 0) {
    lines.push('**Claim & link findings**');
    lines.push('| Status | File | Claim | Finding | Source |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const c of failingClaims) {
      const loc = c.line > 0 ? `${c.file}:${c.line}` : c.file;
      const evidence = c.evidenceUrl ? ` ([source](${c.evidenceUrl}))` : '';
      lines.push(`| ${c.status.toUpperCase()} | \`${loc}\` | ${c.claim.replace(/\|/g, '/').slice(0, 110)} | ${c.reason}${evidence} | ${c.source} |`);
    }
    lines.push('');
  }

  return { shouldComment: true, markdown: lines.join('\n') };
}

export async function publishPrComment(
  markdown: string,
  shouldComment: boolean,
  cfg: PatchProofConfig,
): Promise<StageStatus> {
  if (!shouldComment) {
    return {
      name: 'PR comment (Composio)',
      mode: 'skipped',
      modelOrEndpoint: 'GITHUB_CREATE_ISSUE_COMMENT',
      detail: 'Clean diff; suppressed comment to avoid noise.',
    };
  }

  if (!cfg.composioApiKey || !cfg.githubRepo || !cfg.prNumber) {
    return {
      name: 'PR comment (Composio)',
      mode: 'dry-run',
      modelOrEndpoint: 'backend.composio.dev',
      detail: 'Generated comment preview locally (set COMPOSIO_API_KEY, GITHUB_REPO, PR_NUMBER to post).',
    };
  }

  const [owner, repo] = cfg.githubRepo.split('/');
  try {
    const resp = await fetch('https://backend.composio.dev/api/v2/actions/GITHUB_CREATE_ISSUE_COMMENT/execute', {
      method: 'POST',
      headers: {
        'x-api-key': cfg.composioApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityId: cfg.composioEntityId,
        input: {
          owner,
          repo,
          issue_number: cfg.prNumber,
          body: markdown,
        },
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok) {
      throw new Error(`Composio HTTP ${resp.status}`);
    }
    return {
      name: 'PR comment (Composio)',
      mode: 'live',
      modelOrEndpoint: 'GITHUB_CREATE_ISSUE_COMMENT',
      detail: `Posted PR comment to ${cfg.githubRepo}#${cfg.prNumber}.`,
    };
  } catch (err) {
    return {
      name: 'PR comment (Composio)',
      mode: 'dry-run',
      modelOrEndpoint: 'backend.composio.dev',
      detail: `Composio post failed (${err instanceof Error ? err.message : String(err)}); kept markdown in report.`,
    };
  }
}
