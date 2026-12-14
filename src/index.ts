#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { formatFailedChecks, formatIssueBrief, formatPrBrief, formatWorkList } from "./format.js";
import {
  detectRepoFromGit,
  getFailedPrChecks,
  getIssueData,
  getPullRequestData,
  getViewerLogin,
  listIssuesAndPrs,
  resolveGitHubToken,
  resolveRepo,
} from "./github.js";

function errorResult(error: unknown) {
  return {
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
    isError: true,
  };
}

async function runCliCheck(): Promise<void> {
  const token = resolveGitHubToken();
  const login = await getViewerLogin();
  const repo = detectRepoFromGit();
  console.log("pr-lens-mcp diagnostics:");
  console.log(
    `  Auth: ${token ? (login ? `OK (@${login})` : "token present (could not resolve /user)") : "unauthenticated (public repos only, 60 req/hr)"}`,
  );
  console.log(
    `  Auto-detected repo: ${repo ? `${repo.owner}/${repo.repo}` : "none (pass repo='owner/name' in tool calls)"}`,
  );
}

if (process.argv.includes("--check")) {
  runCliCheck()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
} else {
  const server = new McpServer({
    name: "pr-lens-mcp",
    version: "0.2.0",
  });

  const READ_ONLY_ANNOTATIONS = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  server.registerTool(
    "pr_lens_list_work",
    {
      title: "List repository PRs and issues",
      description:
        "List pull requests and/or issues in a GitHub repository in compact Markdown. Defaults to the current git repository's origin remote when `repo` is omitted.",
      inputSchema: {
        repo: z.string().optional().describe("Repository as 'owner/repo' (optional inside a git repo)"),
        type: z.enum(["all", "pr", "issue"]).default("all").describe("Filter to PRs, issues, or both"),
        state: z.enum(["open", "closed", "all"]).default("open").describe("Issue/PR state"),
        label: z.string().optional().describe("Optional comma-separated label filter"),
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum items to fetch (1-50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ repo, type, state, label, limit }) => {
      try {
        const ref = resolveRepo(repo);
        const items = await listIssuesAndPrs(ref, { state, label, limit });
        return { content: [{ type: "text", text: formatWorkList(ref, items, type) }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_pr",
    {
      title: "Get token-budgeted PR review brief",
      description:
        "Fetch a structured Markdown review briefing for a GitHub Pull Request: metadata, CI check failures, review decisions, changed file stats, noise-filtered diff within a character budget (skipping lockfiles/build outputs/snapshots), and review threads (with optional only_unresolved filter).",
      inputSchema: {
        number: z.number().int().positive().describe("Pull request number"),
        repo: z.string().optional().describe("Repository as 'owner/repo' (optional inside a git repo)"),
        max_diff_chars: z
          .number()
          .int()
          .min(0)
          .max(60000)
          .default(12000)
          .describe("Maximum characters of diff hunks to include (default 12000; 0 skips diffs)"),
        only_unresolved: z
          .boolean()
          .default(false)
          .describe("When true, show only unresolved inline review threads (requires GitHub token)"),
        comments_limit: z.number().int().min(0).max(50).default(15).describe("Threads/comments per page (0 skips)"),
        comments_offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, max_diff_chars, only_unresolved, comments_limit, comments_offset }) => {
      try {
        const ref = resolveRepo(repo);
        const data = await getPullRequestData(ref, number);
        const text = formatPrBrief({
          ref,
          ...data,
          maxDiffChars: max_diff_chars,
          commentsLimit: comments_limit,
          commentsOffset: comments_offset,
          onlyUnresolved: only_unresolved,
        });
        return { content: [{ type: "text", text }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_failed_checks",
    {
      title: "Get failing CI job logs for a PR",
      description:
        "Inspect failed GitHub Actions jobs and external CI checks for the latest commit of a Pull Request. Strips ANSI/timestamps and extracts concise, token-budgeted error log excerpts for failing steps.",
      inputSchema: {
        number: z.number().int().positive().describe("Pull request number"),
        repo: z.string().optional().describe("Repository as 'owner/repo' (optional inside a git repo)"),
        max_lines_per_job: z
          .number()
          .int()
          .min(10)
          .max(400)
          .default(120)
          .describe("Maximum cleaned log lines per failed job (default 120)"),
        max_chars_per_job: z
          .number()
          .int()
          .min(500)
          .max(25000)
          .default(8000)
          .describe("Maximum characters per failed job excerpt (default 8000)"),
        max_jobs: z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(3)
          .describe("Maximum failed Actions jobs to fetch logs for (default 3)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, max_lines_per_job, max_chars_per_job, max_jobs }) => {
      try {
        const ref = resolveRepo(repo);
        const result = await getFailedPrChecks(ref, number, {
          maxLinesPerJob: max_lines_per_job,
          maxCharsPerJob: max_chars_per_job,
          maxJobs: max_jobs,
        });
        return { content: [{ type: "text", text: formatFailedChecks({ ref, ...result }) }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_pr_file",
    {
      title: "Get full diff patch for one PR file",
      description:
        "Fetch the complete patch for a single file in a Pull Request. Use when pr_lens_get_pr omitted or truncated a file due to the diff character budget.",
      inputSchema: {
        number: z.number().int().positive().describe("Pull request number"),
        filename: z.string().min(1).describe("Exact file path within the repository"),
        repo: z.string().optional().describe("Repository as 'owner/repo' (optional inside a git repo)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, filename, repo }) => {
      try {
        const ref = resolveRepo(repo);
        const { files } = await getPullRequestData(ref, number);
        const match = files.find((f) => f.filename === filename);
        if (!match) {
          return errorResult(new Error(`File "${filename}" not found in PR #${number}.`));
        }
        const text = [
          `# \`${match.filename}\` (PR #${number}, ${match.status}, +${match.additions}/-${match.deletions})`,
          "",
          match.patch
            ? `\`\`\`diff\n${match.patch}\n\`\`\``
            : "_GitHub did not return a text patch (binary or oversized file)._",
        ].join("\n");
        return { content: [{ type: "text", text }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_issue",
    {
      title: "Get structured GitHub issue brief",
      description:
        "Fetch a GitHub issue in clean Markdown: metadata, labels, assignees, full description, and paginated comments with explicit continuation offset.",
      inputSchema: {
        number: z.number().int().positive().describe("Issue number"),
        repo: z.string().optional().describe("Repository as 'owner/repo' (optional inside a git repo)"),
        comments_limit: z.number().int().min(0).max(50).default(20).describe("Comments per page (0 skips comments)"),
        comments_offset: z.number().int().min(0).default(0).describe("Comment pagination offset"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, comments_limit, comments_offset }) => {
      try {
        const ref = resolveRepo(repo);
        const { issue, comments } = await getIssueData(ref, number);
        const text = formatIssueBrief({
          ref,
          issue,
          comments,
          commentsLimit: comments_limit,
          commentsOffset: comments_offset,
        });
        return { content: [{ type: "text", text }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  const transport = new StdioServerTransport();
  server.connect(transport).catch((error) => {
    console.error("Failed to start pr-lens-mcp:", error);
    process.exit(1);
  });
}
