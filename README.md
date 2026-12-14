# pr-lens-mcp

A lightweight, **read-only, token-budgeted** [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for **GitHub** and **any GitLab instance** (`gitlab.com` or self-hosted `https://gitlab.your-company.com`) — built for AI coding agents (**Claude Code**, **Cursor**, **OMP**, **Windsurf**, and any stdio MCP client).

## Why `pr-lens-mcp`?

General-purpose GitHub/GitLab MCP servers expose 40–60 tools and return raw JSON dumps (50k–100k tokens per PR/MR, including lockfiles, SVG assets, and resolved threads) — and most only support GitHub.com or hardcode `gitlab.com`.

`pr-lens-mcp` gives any AI coding agent a **single, provider-agnostic lens**:
- **GitHub + ANY GitLab (Cloud & Self-Hosted)** — pass a custom `host` (`https://gitlab.company.com`), a full URL (`https://gitlab.company.com/group/subgroup/repo`), `GITLAB_HOST`, or let it auto-detect from `git remote origin`. Nested GitLab subgroups work out of the box.
- **5 read-only tools** (minimal system-prompt footprint, `readOnlyHint: true` annotations).
- **Noise-filtered, budgeted diffs** — excludes lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`), `dist/`, snapshots, and binary assets from raw patches while preserving them in the changed-files table. Never truncates silently.
- **Unresolved review threads (`only_unresolved: true`)** — native on GitLab REST v4 and via GraphQL on GitHub so agents focus strictly on open review feedback.
- **Failing CI log excerpts (`pr_lens_get_failed_checks`)** — pulls failing **GitHub Actions** or **GitLab CI** job logs, strips ANSI codes & timestamps, and extracts the error cluster + tail within strict line/char limits.
- **Zero-config auth** — falls back automatically to `gh auth token` (GitHub) and `glab config get token --host <host>` (GitLab).

---

## Quick Start

### 1. Verify auth & auto-detection
```bash
npx -y pr-lens-mcp --check
```

### 2. Connect to Claude Code / Cursor / OMP

#### Standard (auto-detects GitHub or GitLab from current git repo)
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

#### With a self-hosted GitLab instance
```json
{
  "mcpServers": {
    "pr-lens": {
      "command": "npx",
      "args": ["-y", "pr-lens-mcp"],
      "env": {
        "GITLAB_HOST": "https://gitlab.your-company.com",
        "GITLAB_TOKEN": "glpat-..."
      }
    }
  }
}
```

> You can also target any self-hosted GitLab dynamically per tool call without env vars:
> `pr_lens_get_pr({ number: 42, repo: "https://gitlab.your-company.com/platform/frontend/web", only_unresolved: true })`
> or `pr_lens_list_work({ repo: "platform/frontend/web", host: "https://gitlab.your-company.com" })`.

---

## Tools

| Tool | Purpose | Key Options |
| --- | --- | --- |
| `pr_lens_list_work` | Compact Markdown list of open/closed PRs, MRs & issues | `repo`, `provider`, `host`, `type` (`all`/`pr`/`issue`), `state`, `label`, `limit` |
| `pr_lens_get_pr` | Full PR/MR review brief: CI failures, reviews/approvals, filtered diff, review threads | `number`, `repo`, `provider`, `host`, `max_diff_chars` (`12000`), `only_unresolved`, `comments_limit`, `comments_offset` |
| `pr_lens_get_failed_checks` | Cleaned error excerpts from failing GitHub Actions / GitLab CI jobs | `number`, `repo`, `provider`, `host`, `max_lines_per_job` (`120`), `max_chars_per_job` (`8000`), `max_jobs` (`3`) |
| `pr_lens_get_pr_file` | Full patch for one file omitted/truncated by diff budget | `number`, `filename`, `repo`, `provider`, `host` |
| `pr_lens_get_issue` | Structured GitHub/GitLab issue brief with paginated comments | `number`, `repo`, `provider`, `host`, `comments_limit`, `comments_offset` |

---

## Authentication Priority

- **GitHub:** `GITHUB_TOKEN` → `GH_TOKEN` → `gh auth token` → unauthenticated (public repos only)
- **GitLab (any host):** `GITLAB_TOKEN` → `GITLAB_PRIVATE_TOKEN` → `glab config get token --host <hostname>` → unauthenticated (public repos only)

---

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

## License

MIT
