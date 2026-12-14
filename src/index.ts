#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { formatChangeRequestBrief, formatFailedChecks, formatIssueBrief, formatWorkList } from "./format.js";
import { getGitHubViewerLogin, resolveGitHubToken } from "./providers/github.js";
import { getGitLabViewerLogin, resolveGitLabToken } from "./providers/gitlab.js";
import { getChangeRequest, getFailedChecks, getIssue, listWork } from "./providers/index.js";
import { detectTargetFromGit, normalizeHost, resolveTarget } from "./target.js";

function errorResult(error: unknown) {
  return {
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
    isError: true,
  };
}

async function runCliCheck(): Promise<void> {
  const detected = detectTargetFromGit();
  const ghToken = resolveGitHubToken();
  const ghLogin = await getGitHubViewerLogin();

  const glHost =
    detected?.provider === "gitlab"
      ? detected.host
      : normalizeHost(process.env.GITLAB_HOST || process.env.GITLAB_URL || "https://gitlab.com");
  const glToken = resolveGitLabToken(glHost);
  const glLogin = await getGitLabViewerLogin(glHost);

  console.log("pr-lens-mcp diagnostics:");
  console.log(
    `  GitHub auth: ${ghToken ? (ghLogin ? `OK (@${ghLogin})` : "token present (could not resolve /user)") : "unauthenticated (public repos only)"}`,
  );
  console.log(
    `  GitLab auth (${glHost}): ${glToken ? (glLogin ? `OK (@${glLogin})` : "token present (could not resolve /user)") : "unauthenticated (public repos only)"}`,
  );
  console.log(
    `  Auto-detected target: ${detected ? `${detected.provider} -> ${detected.host}/${detected.projectPath}` : "none (pass repo='owner/repo' or full GitHub/GitLab URL)"}`,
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
    version: "0.3.0",
  });

  const READ_ONLY_ANNOTATIONS = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  const targetSchema = {
    repo: z
      .string()
      .optional()
      .describe(
        "Repository path ('owner/repo' or GitLab 'group/sub/project') or full URL ('https://gitlab.company.com/group/project'). Optional inside a git repo.",
      ),
    provider: z
      .enum(["auto", "github", "gitlab"])
      .default("auto")
      .describe("Forge provider: 'auto' (inferred from URL/host/git remote), 'github', or 'gitlab'"),
    host: z
      .string()
      .optional()
      .describe("Custom GitLab instance URL, e.g. 'https://gitlab.company.com' (defaults to gitlab.com or GITLAB_HOST)"),
  };

  server.registerTool(
    "pr_lens_list_work",
    {
      title: "List repository PRs/MRs and issues",
      description:
        "List pull/merge requests and/or issues on GitHub or any GitLab instance (gitlab.com or self-hosted) in compact Markdown. Auto-detects provider, host, and project from git remote when omitted.",
      inputSchema: {
        ...targetSchema,
        type: z.enum(["all", "pr", "issue"]).default("all").describe("Filter to PRs/MRs ('pr'), issues, or both"),
        state: z.enum(["open", "closed", "all"]).default("open").describe("Item state"),
        label: z.string().optional().describe("Optional comma-separated label filter"),
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum items to fetch (1-50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ repo, provider, host, type, state, label, limit }) => {
      try {
        const ref = resolveTarget({ repo, provider, host });
        const items = await listWork(ref, { type, state, label, limit });
        return { content: [{ type: "text", text: formatWorkList(ref, items) }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_pr",
    {
      title: "Get token-budgeted PR / MR review brief",
      description:
        "Fetch a structured Markdown review briefing for a GitHub PR or GitLab MR (including self-hosted GitLab): metadata, CI failures, approvals/reviews, changed file stats, noise-filtered diff within a character budget, and review threads (with optional only_unresolved filter).",
      inputSchema: {
        number: z.number().int().positive().describe("Pull Request number (GitHub) or Merge Request IID (GitLab)"),
        ...targetSchema,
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
          .describe("When true, show only unresolved review threads (native on GitLab; requires token on GitHub)"),
        comments_limit: z.number().int().min(0).max(50).default(15).describe("Threads/comments per page (0 skips)"),
        comments_offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, provider, host, max_diff_chars, only_unresolved, comments_limit, comments_offset }) => {
      try {
        const ref = resolveTarget({ repo, provider, host });
        const detail = await getChangeRequest(ref, number);
        const text = formatChangeRequestBrief({
          ref,
          detail,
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
      title: "Get failing CI job logs for a PR / MR",
      description:
        "Inspect failed GitHub Actions jobs or GitLab CI pipeline jobs for the latest commit of a PR/MR. Strips ANSI/timestamps and extracts concise, token-budgeted error excerpts.",
      inputSchema: {
        number: z.number().int().positive().describe("Pull Request number (GitHub) or Merge Request IID (GitLab)"),
        ...targetSchema,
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
        max_jobs: z.number().int().min(1).max(10).default(3).describe("Maximum failed jobs to fetch logs for"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, provider, host, max_lines_per_job, max_chars_per_job, max_jobs }) => {
      try {
        const ref = resolveTarget({ repo, provider, host });
        const result = await getFailedChecks(ref, number, {
          maxLinesPerJob: max_lines_per_job,
          maxCharsPerJob: max_chars_per_job,
          maxJobs: max_jobs,
        });
        return { content: [{ type: "text", text: formatFailedChecks({ ref, result }) }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "pr_lens_get_pr_file",
    {
      title: "Get full diff patch for one PR / MR file",
      description:
        "Fetch the complete patch for a single file in a GitHub PR or GitLab MR. Use when pr_lens_get_pr omitted or truncated a file due to the diff character budget.",
      inputSchema: {
        number: z.number().int().positive().describe("Pull Request number (GitHub) or Merge Request IID (GitLab)"),
        filename: z.string().min(1).describe("Exact file path within the repository"),
        ...targetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, filename, repo, provider, host }) => {
      try {
        const ref = resolveTarget({ repo, provider, host });
        const detail = await getChangeRequest(ref, number);
        const match = detail.files.find((f) => f.filename === filename);
        if (!match) {
          return errorResult(new Error(`File "${filename}" not found in #${number}.`));
        }
        const prefix = ref.provider === "gitlab" ? `MR !${number}` : `PR #${number}`;
        const text = [
          `# \`${match.filename}\` (${prefix}, ${match.status}, +${match.additions}/-${match.deletions})`,
          "",
          match.patch
            ? `\`\`\`diff\n${match.patch}\n\`\`\``
            : "_No text patch returned (binary or oversized file)._",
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
      title: "Get structured GitHub / GitLab issue brief",
      description:
        "Fetch a GitHub or GitLab issue in clean Markdown: metadata, labels, assignees, full description, and paginated comments.",
      inputSchema: {
        number: z.number().int().positive().describe("Issue number / IID"),
        ...targetSchema,
        comments_limit: z.number().int().min(0).max(50).default(20).describe("Comments per page (0 skips comments)"),
        comments_offset: z.number().int().min(0).default(0).describe("Comment pagination offset"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ number, repo, provider, host, comments_limit, comments_offset }) => {
      try {
        const ref = resolveTarget({ repo, provider, host });
        const issue = await getIssue(ref, number);
        const text = formatIssueBrief({
          ref,
          issue,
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
