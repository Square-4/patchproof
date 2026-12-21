import { useEffect, useState } from 'react';
import type { PatchReport, Severity } from '../../src/types';

type Tab = 'findings' | 'shots' | 'comment' | 'pipeline' | 'diffcheck';

const VALID_TABS: Tab[] = ['findings', 'shots', 'comment', 'pipeline', 'diffcheck'];

function initialTab(): Tab {
  const h = window.location.hash.replace('#', '').toLowerCase() as Tab;
  return VALID_TABS.includes(h) ? h : 'findings';
}

function statusClass(s: Severity): string {
  if (s === 'fail') return 'st-fail';
  if (s === 'warn') return 'st-warn';
  return 'st-pass';
}

interface QuickClaim {
  line: number;
  kind: string;
  text: string;
}

function extractClientClaims(diff: string): QuickClaim[] {
  const out: QuickClaim[] = [];
  const lines = diff.split(/\r?\n/);
  let n = 0;
  for (const raw of lines) {
    if (!raw.startsWith('+') || raw.startsWith('+++')) continue;
    n += 1;
    const text = raw.slice(1).trim();
    if (!text) continue;
    if (/https?:\/\/[^\s)"'<>`]+/.test(text)) out.push({ line: n, kind: 'url', text });
    else if (/\$\d[\d,]*/.test(text)) out.push({ line: n, kind: 'pricing', text });
    else if (/\b(?:open|accepting submissions|closed|deprecated|active|free)\b/i.test(text)) {
      out.push({ line: n, kind: 'status', text });
    } else if (/\b(?:v|sdk\s+|version\s+)\d+\.\d+/i.test(text)) {
      out.push({ line: n, kind: 'version', text });
    }
  }
  return out;
}

export default function App() {
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [report, setReport] = useState<PatchReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [diffText, setDiffText] = useState('');
  const [quickClaims, setQuickClaims] = useState<QuickClaim[]>([]);
  const [showOverlay, setShowOverlay] = useState(true);

  function setTab(next: Tab) {
    setTabState(next);
    window.history.replaceState(null, '', `#${next}`);
  }

  useEffect(() => {
    fetch('./sample-report.json')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: PatchReport) => setReport(data))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  function loadReportFile(file: File | null) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? '')) as PatchReport;
        setReport(parsed);
        setErr(null);
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Invalid JSON report');
      }
    };
    reader.readAsText(file);
  }

  const failCount = report
    ? report.visualFindings.filter((v) => v.status === 'fail').length +
      report.claimFindings.filter((c) => c.status === 'fail').length
    : 0;
  const warnCount = report
    ? report.visualFindings.filter((v) => v.status === 'warn').length +
      report.claimFindings.filter((c) => c.status === 'warn').length
    : 0;

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <h1 className="brand">PatchProof</h1>
          <nav className="nav" aria-label="Views">
            <button type="button" className={tab === 'findings' ? 'active' : ''} onClick={() => setTab('findings')}>
              Findings
            </button>
            <button type="button" className={tab === 'shots' ? 'active' : ''} onClick={() => setTab('shots')}>
              Screenshots
            </button>
            <button type="button" className={tab === 'comment' ? 'active' : ''} onClick={() => setTab('comment')}>
              PR comment
            </button>
            <button type="button" className={tab === 'pipeline' ? 'active' : ''} onClick={() => setTab('pipeline')}>
              Pipeline
            </button>
            <button type="button" className={tab === 'diffcheck' ? 'active' : ''} onClick={() => setTab('diffcheck')}>
              Diff scratchpad
            </button>
          </nav>
          <div className="topbar-meta">{report ? report.prLabel : 'loading...'}</div>
        </div>
      </header>

      <main className="container">
        {err && <p className="st-fail mono">Error loading report: {err}</p>}

        {report && (
          <div className="summary-strip">
            <div className="summary-left">
              <span className={`status-txt ${statusClass(report.overallStatus)}`}>
                {report.overallStatus.toUpperCase()}
              </span>
              <span>
                <strong>{failCount}</strong> fail, <strong>{warnCount}</strong> warn
              </span>
              <span className="muted">
                {report.filesChanged} files (+{report.addedLines} / -{report.removedLines})
              </span>
              <span className="muted mono">
                {report.sourcePrUrl ? (
                  <a href={report.sourcePrUrl} target="_blank" rel="noreferrer">{report.diffPath}</a>
                ) : (
                  report.diffPath
                )}
              </span>
            </div>
            <label className="btn">
              Load report.json
              <input
                type="file"
                accept=".json"
                style={{ display: 'none' }}
                onChange={(e) => loadReportFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
        )}

        {report && tab === 'findings' && (
          <>
            <h2 className="section-title">
              Visual and layout checks
              <small>desktop 1280px and mobile 390px before/after comparison</small>
            </h2>
            {report.visualFindings.length === 0 ? (
              <p className="muted">No visual regressions flagged.</p>
            ) : (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Viewport</th>
                    <th>Rule</th>
                    <th>Finding</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {report.visualFindings.map((v) => (
                    <tr key={v.id}>
                      <td className={`mono nowrap ${statusClass(v.status)}`}>{v.status.toUpperCase()}</td>
                      <td className="mono nowrap">{v.viewport}</td>
                      <td className="mono nowrap">{v.rule}</td>
                      <td>
                        <strong>{v.summary}</strong>
                        <div className="muted" style={{ fontSize: 11.5 }}>{v.detail}</div>
                      </td>
                      <td className="mono nowrap muted">{v.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <h2 className="section-title">
              Links and factual claims
              <small>extracted from added diff lines</small>
            </h2>
            {report.claimFindings.length === 0 ? (
              <p className="muted">No claims extracted from this diff.</p>
            ) : (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Location</th>
                    <th>Kind</th>
                    <th>Claim</th>
                    <th>Result</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {report.claimFindings.map((c) => (
                    <tr key={c.claimId}>
                      <td className={`mono nowrap ${statusClass(c.status)}`}>{c.status.toUpperCase()}</td>
                      <td className="mono nowrap">{c.line > 0 ? `${c.file}:${c.line}` : c.file}</td>
                      <td className="mono nowrap">{c.kind}</td>
                      <td>{c.claim}</td>
                      <td>
                        {c.reason}
                        {c.evidenceUrl && (
                          <div style={{ fontSize: 11.5 }}>
                            <a href={c.evidenceUrl} target="_blank" rel="noreferrer">{c.evidenceUrl}</a>
                          </div>
                        )}
                      </td>
                      <td className="mono nowrap muted">{c.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        {report && tab === 'shots' && (
          <>
            {(report.screenshots.desktopAfterAnnotated || report.screenshots.mobileAfterAnnotated) && (
              <div className="btn-row" style={{ marginTop: 6, marginBottom: 4 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowOverlay((v) => !v)}
                >
                  {showOverlay ? 'Showing red-box overlay (switch to clean after)' : 'Showing clean after (switch to red-box overlay)'}
                </button>
              </div>
            )}
            <h2 className="section-title">
              Desktop ({report.afterProbes.find((p) => p.viewport === 'desktop')?.width ?? 1280} x {report.afterProbes.find((p) => p.viewport === 'desktop')?.height ?? 760})
              <small>captured via headless browser {report.afterProbes.find((p) => p.viewport === 'desktop')?.captureMethod === 'cdp' ? 'CDP exact viewport' : ''}</small>
            </h2>
            <div className="shot-grid">
              <figure className="shot-box">
                <figcaption>
                  <span>before</span>
                  <span>
                    overflow {report.beforeProbes.find((p) => p.viewport === 'desktop')?.horizontalOverflowPx ?? 0}px
                  </span>
                </figcaption>
                {report.screenshots.desktopBefore && <img src={report.screenshots.desktopBefore} alt="Desktop before" />}
              </figure>
              <figure className="shot-box">
                <figcaption>
                  <span>{showOverlay && report.screenshots.desktopAfterAnnotated ? 'after (flagged)' : 'after'}</span>
                  <span>
                    overflow {report.afterProbes.find((p) => p.viewport === 'desktop')?.horizontalOverflowPx ?? 0}px
                  </span>
                </figcaption>
                {(showOverlay && report.screenshots.desktopAfterAnnotated
                  ? report.screenshots.desktopAfterAnnotated
                  : report.screenshots.desktopAfter) && (
                  <img
                    src={showOverlay && report.screenshots.desktopAfterAnnotated
                      ? report.screenshots.desktopAfterAnnotated
                      : report.screenshots.desktopAfter}
                    alt="Desktop after"
                  />
                )}
              </figure>
            </div>

            <h2 className="section-title">
              Mobile ({report.afterProbes.find((p) => p.viewport === 'mobile')?.width ?? 390} x {report.afterProbes.find((p) => p.viewport === 'mobile')?.height ?? 844})
              <small>exact mobile viewport via CDP emulation</small>
            </h2>
            <div className="shot-grid mobile-grid">
              <figure className="shot-box">
                <figcaption>
                  <span>before</span>
                  <span>
                    overflow {report.beforeProbes.find((p) => p.viewport === 'mobile')?.horizontalOverflowPx ?? 0}px
                  </span>
                </figcaption>
                {report.screenshots.mobileBefore && <img src={report.screenshots.mobileBefore} alt="Mobile before" />}
              </figure>
              <figure className="shot-box">
                <figcaption>
                  <span>{showOverlay && report.screenshots.mobileAfterAnnotated ? 'after (flagged)' : 'after'}</span>
                  <span>
                    overflow {report.afterProbes.find((p) => p.viewport === 'mobile')?.horizontalOverflowPx ?? 0}px
                  </span>
                </figcaption>
                {(showOverlay && report.screenshots.mobileAfterAnnotated
                  ? report.screenshots.mobileAfterAnnotated
                  : report.screenshots.mobileAfter) && (
                  <img
                    src={showOverlay && report.screenshots.mobileAfterAnnotated
                      ? report.screenshots.mobileAfterAnnotated
                      : report.screenshots.mobileAfter}
                    alt="Mobile after"
                  />
                )}
              </figure>
            </div>
          </>
        )}

        {report && tab === 'comment' && (
          <>
            <h2 className="section-title">
              Generated GitHub PR comment
              <small>{report.shouldComment ? 'posted via Composio when key is configured' : 'suppressed (clean diff)'}</small>
            </h2>
            <pre className="pre-box">{report.markdownComment}</pre>
          </>
        )}

        {report && tab === 'pipeline' && (
          <>
            <h2 className="section-title">
              Stage execution log
              <small>shows live API calls vs local probes and offline fallbacks</small>
            </h2>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Stage</th>
                  <th>Mode</th>
                  <th>Model / Endpoint</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {report.stages.map((s) => (
                  <tr key={s.name}>
                    <td><strong>{s.name}</strong></td>
                    <td className={`mono nowrap ${s.mode === 'live' ? 'st-pass' : s.mode === 'local' ? '' : 'st-warn'}`}>
                      {s.mode}
                    </td>
                    <td className="mono">{s.modelOrEndpoint}</td>
                    <td>{s.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {tab === 'diffcheck' && (
          <>
            <h2 className="section-title">
              Quick diff claim extractor
              <small>runs purely in this browser tab</small>
            </h2>
            <p className="muted" style={{ margin: '0 0 4px' }}>
              Paste added lines from a git diff to preview what PatchProof pulls out before sending to Nebius Lightning and Tavily.
            </p>
            <textarea
              className="ta"
              placeholder="+ Docs moved to https://example.com/v2&#10;+ Starter plan costs $29/mo and is open now"
              value={diffText}
              onChange={(e) => setDiffText(e.target.value)}
            />
            <div className="btn-row">
              <button
                type="button"
                className="btn"
                onClick={() => setQuickClaims(extractClientClaims(diffText))}
              >
                Scan added lines
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const sample = [
                    '+ Updated docs at https://algora.io/bounties',
                    '+ Airbyte Write for the Community pays $300-$500/article and is open',
                    '+ Using sdk 3.1.0 for traces',
                  ].join('\n');
                  setDiffText(sample);
                  setQuickClaims(extractClientClaims(sample));
                }}
              >
                Load sample diff
              </button>
            </div>

            {quickClaims.length > 0 && (
              <table className="tbl" style={{ marginTop: 12 }}>
                <thead>
                  <tr>
                    <th>Added #</th>
                    <th>Kind</th>
                    <th>Line</th>
                  </tr>
                </thead>
                <tbody>
                  {quickClaims.map((q, i) => (
                    <tr key={i}>
                      <td className="mono nowrap">+{q.line}</td>
                      <td className="mono nowrap">{q.kind}</td>
                      <td>{q.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        <footer className="footer">
          <span>PatchProof checks layout regressions, broken URLs, and stale claims in PRs.</span>
          <span>MIT license</span>
        </footer>
      </main>
    </div>
  );
}
