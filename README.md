# PatchProof

Live report viewer: https://square-4.github.io/patchproof/

PR regression check for web apps and docs. Unit tests can pass while a CSS edit overflows mobile screens or a docs PR adds a dead link or stale rate. PatchProof captures before/after desktop and mobile screenshots, probes layout geometry, extracts factual claims from the git diff, verifies URLs and claims against live sources, and formats one GitHub PR comment only when something fails or warns.

![PatchProof findings table](docs/screenshots/01-findings.png)

![PatchProof side-by-side screenshots](docs/screenshots/02-screenshots.png)

## How the pipeline works

1. **Browser capture & DOM probe** (local Edge or Chrome headless): captures desktop (`1280px` target) and narrow mobile (`390px` target; Edge on Windows clamps outer width to `~500px` / `492px` inner) screenshots before and after the change, checking horizontal overflow, clipped elements, broken images, and small mobile tap targets.
2. **VL screenshot audit** (Nebius Token Factory, `nvidia/nemotron-3.5-super-vl-120b-a12b`): compares before/after PNG pairs to catch visual issues that raw DOM boxes miss.
3. **Claim extraction** (Nebius Token Factory, `nvidia/Nemotron-3_5-Lightning`): pulls added URLs, pricing, deadlines, versions, and program-status claims from the unified diff.
4. **Claim & link verification** (HTTP GET + Tavily Search API): checks live HTTP statuses and redirects, then queries Tavily for external text claims and checks contradictions against returned snippets.
5. **PR comment** (Composio `GITHUB_CREATE_ISSUE_COMMENT`): posts a single Markdown summary table when checks warn or fail, and stays silent on clean diffs.

Without API keys set, the CLI still runs real headless screenshots, DOM geometry probes, live HTTP status checks, local diff claim extraction, and a dry-run PR comment preview. Every check row prints its exact source (`nebius-vl`, `nebius-lightning`, `tavily`, `local-probe`, or `offline-heuristic`).

## Run locally

Requires Node.js 20+ and Edge or Chrome for screenshot capture.

```bash
npm install
npm test
npm run demo
npm run build
npm run dev:web
```

To enable live Nebius Token Factory, Tavily, and Composio calls, copy `.env.example` to `.env`, export the keys, and run:

```bash
node dist-cli/cli.js check --diff path/to/pr.diff --before-url http://... --after-url http://... --out report.json
```

See `.github/workflows/patchproof.yml` for a starter GitHub Actions workflow.

## License

MIT. See [LICENSE](./LICENSE).
