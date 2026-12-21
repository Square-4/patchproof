import { describe, expect, it } from 'vitest';
import { extractClaimsHeuristic } from './claimExtractor.js';
import { parseUnifiedDiff } from './diffParser.js';
import { buildPrCommentMarkdown } from './prPublisher.js';
import { parseGitHubPrUrl } from './prFetcher.js';
import { compareViewportProbes } from './visualAudit.js';

describe('parseUnifiedDiff', () => {
  it('extracts added/removed lines with line numbers and skips lockfiles', () => {
    const diff = [
      'diff --git a/package-lock.json b/package-lock.json',
      '+++ b/package-lock.json',
      '@@ -1,1 +1,2 @@',
      '+  "ignored": true',
      'diff --git a/docs/pricing.md b/docs/pricing.md',
      '+++ b/docs/pricing.md',
      '@@ -10,2 +10,3 @@',
      ' header',
      '-Old price $19/mo',
      '+New price $49/mo at https://algora.io/bounties',
      '+Accepting submissions for our free writer program until Dec 31, 2026.',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('docs/pricing.md');
    expect(files[0].isDocFile).toBe(true);
    expect(files[0].added).toHaveLength(2);
    expect(files[0].added[0].line).toBe(11);
    expect(files[0].removed[0].line).toBe(11);
  });
});

describe('extractClaimsHeuristic', () => {
  it('finds URLs, pricing, and status claims while ignoring localhost', () => {
    const files = parseUnifiedDiff([
      '+++ b/README.md',
      '@@ -1,0 +1,3 @@',
      '+Run locally at http://127.0.0.1:3000',
      '+Read bounties at https://algora.io/bounties',
      '+Earn $300/article via the Airbyte community program (open).',
    ].join('\n'));

    const claims = extractClaimsHeuristic(files);
    expect(claims.some((c) => c.url === 'http://127.0.0.1:3000')).toBe(false);
    expect(claims.some((c) => c.url === 'https://algora.io/bounties')).toBe(true);
    expect(claims.some((c) => c.kind === 'pricing')).toBe(true);
  });
});

describe('compareViewportProbes', () => {
  it('flags new mobile horizontal overflow and clipped buttons', () => {
    const before = [
      {
        viewport: 'mobile' as const,
        width: 390,
        height: 780,
        scrollWidth: 390,
        innerWidth: 390,
        horizontalOverflowPx: 0,
        clippedElements: [],
        brokenImages: [],
        tinyTapTargets: 0,
      },
    ];
    const after = [
      {
        viewport: 'mobile' as const,
        width: 390,
        height: 780,
        scrollWidth: 560,
        innerWidth: 390,
        horizontalOverflowPx: 170,
        clippedElements: [{ tag: 'button', text: 'Start Free Trial Now', clipPx: 44 }],
        brokenImages: [],
        tinyTapTargets: 1,
      },
    ];

    const findings = compareViewportProbes(before, after);
    expect(findings.some((f) => f.rule === 'horizontal-overflow' && f.status === 'fail')).toBe(true);
    expect(findings.some((f) => f.rule === 'clipped-element' && f.status === 'fail')).toBe(true);
    expect(findings.some((f) => f.rule === 'small-tap-target' && f.status === 'warn')).toBe(true);
  });
});

describe('buildPrCommentMarkdown', () => {
  it('suppresses PR comments when there are no warnings or failures', () => {
    const out = buildPrCommentMarkdown('PR #10', [], []);
    expect(out.shouldComment).toBe(false);
  });

  it('builds markdown tables when visual or claim checks fail', () => {
    const out = buildPrCommentMarkdown(
      'PR #42',
      [
        {
          id: 'v1',
          viewport: 'mobile',
          status: 'fail',
          rule: 'horizontal-overflow',
          summary: 'mobile overflows horizontally by 170px',
          detail: 'scrollWidth 560 > innerWidth 390',
          source: 'local-probe',
        },
      ],
      [
        {
          claimId: 'c1',
          file: 'README.md',
          line: 12,
          kind: 'url',
          claim: 'https://algora.io/bounties',
          status: 'fail',
          httpStatus: 404,
          reason: 'URL returned HTTP 404.',
          source: 'local-probe',
        },
      ],
    );
    expect(out.shouldComment).toBe(true);
    expect(out.markdown).toContain('horizontal-overflow');
    expect(out.markdown).toContain('HTTP 404');
  });
});

describe('parseGitHubPrUrl', () => {
  it('parses valid PR URLs and rejects unrelated URLs', () => {
    const ok = parseGitHubPrUrl('https://github.com/Square-4/beaconsafe/pull/12/files');
    expect(ok).toEqual({
      owner: 'Square-4',
      repo: 'beaconsafe',
      prNumber: 12,
      htmlUrl: 'https://github.com/Square-4/beaconsafe/pull/12',
    });
    expect(parseGitHubPrUrl('https://github.com/Square-4/beaconsafe/issues/12')).toBeNull();
    expect(parseGitHubPrUrl('not-a-url')).toBeNull();
  });
});
