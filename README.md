# PatchProof

Live report viewer: https://square-4.github.io/patchproof/

PR regression check for web apps and docs. Unit tests can pass while a CSS edit overflows mobile screens or a docs PR adds a dead link or stale rate. PatchProof captures before/after desktop and mobile screenshots via Chrome DevTools Protocol (CDP), draws red-box outlines on clipped or overflowing elements, extracts factual claims from the git diff (local diff or live `--pr-url` GitHub PR), verifies URLs and claims against live sources, and formats one GitHub PR comment only when something fails or warns.

![PatchProof findings table](docs/screenshots/01-findings.png)

![PatchProof side-by-side screenshots with red-box overlays](docs/screenshots/02-screenshots.png)

## How the pipeline works

1. **Browser capture & DOM probe** (local Edge or Chrome headless via CDP): captures exact desktop (`1280x760`) and mobile (`390x844`) viewports before and after the change, checking horizontal overflow (measured against target viewport width even when mobile emulation widens `window.innerWidth`), clipped elements, broken images, and small mobile tap targets. Writes both clean `after` PNGs and annotated `*-after-annotated.png` PNGs with red boxes and pixel deltas.
2. **VL screenshot audit** (Nebius Token Factory, `nvidia/nemotron-3.5-super-vl-120b-a12b`): compares before/after PNG pairs to catch visual issues that raw DOM boxes miss.
3. **Claim extraction** (Nebius Token Factory, `nvidia/Nemotron-3_5-Lightning`): pulls added URLs, pricing, deadlines, versions, and program-status claims from the unified diff.
4. **Claim & link verification** (HTTP GET + Tavily Search API): checks live HTTP statuses and redirects, then queries Tavily for external text claims and checks contradictions against returned snippets.
5. **PR comment** (Composio `GITHUB_CREATE_ISSUE_COMMENT`): posts a single Markdown summary table when checks warn or fail, and stays silent on clean diffs.

Without API keys set, the CLI still runs real CDP screenshots, red-box annotations, DOM geometry probes, live GitHub PR fetching (`--pr-url`), live HTTP status checks, local diff claim extraction, and a dry-run PR comment preview. Every check row prints its exact source (`nebius-vl`, `nebius-lightning`, `tavily`, `local-probe`, or `offline-heuristic`).

## Sample live GitHub PR checks (Dec 21, 2026)

| Public PR | Overall | Extracted URL | HTTP Result | Comment |
| --- | --- | --- | --- | --- |
| `public-apis/public-apis#10724` | `WARN` | `https://node.somenano.com` | Redirected to `https://node.somenano.com/` (`HTTP 200`) | generated (`dry-run`) |
| `public-apis/public-apis#10722` | `PASS` | `https://portal.opentopography.org/apidocs/` | Reachable (`HTTP 200`) | suppressed (clean) |

*(Ran without `NEBIUS_API_KEY`, `TAVILY_API_KEY`, or `COMPOSIO_API_KEY`.)*

## Run locally

Requires Node.js 22+ (uses built-in `WebSocket` for CDP) and Edge or Chrome for screenshot capture.

```bash
npm install
npm test
npm run demo
npm run build
npm run dev:web
```

Check any public GitHub PR directly (diff-only, or add `--before-url` / `--after-url` for screenshots):

```bash
node dist-cli/cli.js check --pr-url https://github.com/public-apis/public-apis/pull/10724 --out pr-report.json
```

To enable live Nebius Token Factory, Tavily, and Composio calls, copy `.env.example` to `.env`, export the keys, and run:

```bash
node dist-cli/cli.js check --diff path/to/pr.diff --before-url http://... --after-url http://... --out report.json
```

See `.github/workflows/patchproof.yml` for a starter GitHub Actions workflow.

## License

MIT. See [LICENSE](./LICENSE).
