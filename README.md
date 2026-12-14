# pr-lens-mcp

A lightweight, **read-only, token-budgeted** [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for GitHub Pull Requests, Issues, and Failing CI Logs — built for AI coding agents (**Claude Code**, **Cursor**, **OMP**, **Windsurf**, and any stdio MCP client).

## Why another GitHub MCP server?

General-purpose GitHub MCP servers expose 40–60 tools and dump massive raw JSON payloads (50k–100k tokens per PR, including lockfiles, SVG assets, and resolved review noise).

`pr-lens-mcp` is built for **focused code review & CI debugging**:
- **5 read-only tools** (minimal system-prompt overhead, `readOnlyHint: true` annotations).
- **Compact Markdown output** instead of raw GitHub REST JSON.
- **Noise-filtered diffs** — automatically excludes lockfiles (`pnpm-lock.yaml`, `package-lock.json`), `dist/`, snapshots, and binary assets from raw patches while keeping them in the changed-files summary.
- **Explicit character budget + drill-down** — never silently drops context; tells the agent which files exceeded the budget so it can inspect any file via `pr_lens_get_pr_file`.
- **Unresolved review threads (`only_unresolved: true`)** — fetches GraphQL review thread resolution state so the agent focuses only on open feedback.
- **Failing CI log excerpts (`pr_lens_get_failed_checks`)** — fetches failing GitHub Actions job logs, strips ANSI codes & timestamps, and extracts the high-signal error cluster + tail instead of dumping 10,000 lines.
- **Zero-config auth & repo detection** — auto-detects `owner/repo` from local git `origin` and falls back to `gh auth token` when `GITHUB_TOKEN` is not set.

---

## Quick Start

### 1. Verify auth & repo detection
```bash
npx -y pr-lens-mcp --check
```

### 2. Connect to your AI coding client

#### Claude Code (`.mcp.json` or `~/.claude.json`)
```json
{
  "mcpServers": {
    "pr-lens": {
      "command": "npx",
      "args": ["-y", "pr-lens-mcp"]
    }
  }
}
```
*(Uses `GITHUB_TOKEN` / `GH_TOKEN` if provided, or falls back automatically to `gh auth token`.)*

#### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "pr-lens": {
      "command": "npx",
      "args": ["-y", "pr-lens-mcp"]
    }
  }
}
```

#### Local build (from source)
```bash
git clone https://github.com/TokArsi/pr-lens-mcp.git
cd pr-lens-mcp
npm install
npm run build
node dist/index.js --check
```

Then point your MCP client to `node /absolute/path/to/pr-lens-mcp/dist/index.js`.

---

## Tools

| Tool | Purpose | Key Options |
| --- | --- | --- |
| `pr_lens_list_work` | Compact Markdown list of open/closed PRs & issues | `repo`, `type` (`all`/`pr`/`issue`), `state`, `label`, `limit` |
| `pr_lens_get_pr` | Full PR review brief: CI failures, review states, filtered diff, and review threads | `number`, `repo`, `max_diff_chars` (default `12000`), `only_unresolved`, `comments_limit`, `comments_offset` |
| `pr_lens_get_failed_checks` | Cleaned, token-budgeted error excerpts from failing GitHub Actions jobs + external checks | `number`, `repo`, `max_lines_per_job` (default `120`), `max_chars_per_job` (default `8000`), `max_jobs` (default `3`) |
| `pr_lens_get_pr_file` | Full patch for a single PR file omitted/truncated by budget | `number`, `filename`, `repo` |
| `pr_lens_get_issue` | Structured issue brief with full description and paginated comments | `number`, `repo`, `comments_limit`, `comments_offset` |

---

## Authentication Priority

1. `GITHUB_TOKEN` environment variable
2. `GH_TOKEN` environment variable
3. `gh auth token` (GitHub CLI fallback)
4. Unauthenticated mode (public repositories only, 60 req/hr; GraphQL `only_unresolved` requires auth)

---

## Development

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT
