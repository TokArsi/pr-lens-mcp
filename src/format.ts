import { selectDiffWithinBudget } from "./diff.js";
import type {
  FailedJobLogEntry,
  GitHubCheckRun,
  GitHubComment,
  GitHubFileChange,
  GitHubIssueSummary,
  GitHubPullRequest,
  GitHubReview,
  RepoRef,
  ReviewThread,
} from "./types.js";

function shortDate(iso: string): string {
  return iso.slice(0, 10);
}

export function paginate<T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { slice: T[]; nextOffset: number | null; total: number } {
  const safeOffset = Math.max(0, offset);
  const safeLimit = Math.max(0, limit);
  const slice = safeLimit === 0 ? [] : items.slice(safeOffset, safeOffset + safeLimit);
  const nextOffset = safeOffset + slice.length < items.length ? safeOffset + slice.length : null;
  return { slice, nextOffset, total: items.length };
}

export function formatWorkList(
  ref: RepoRef,
  items: readonly GitHubIssueSummary[],
  kind: "all" | "pr" | "issue",
): string {
  const filtered = items.filter((item) => {
    const isPr = Boolean(item.pull_request);
    if (kind === "pr") return isPr;
    if (kind === "issue") return !isPr;
    return true;
  });

  const lines: string[] = [`# ${ref.owner}/${ref.repo} (${filtered.length} items)`];
  if (filtered.length === 0) {
    lines.push("", "No matching issues or pull requests found.");
    return lines.join("\n");
  }

  const prs = filtered.filter((i) => Boolean(i.pull_request));
  const issues = filtered.filter((i) => !i.pull_request);

  const renderSection = (title: string, list: GitHubIssueSummary[]) => {
    if (list.length === 0) return;
    lines.push("", `## ${title} (${list.length})`);
    for (const item of list) {
      const labels = item.labels.length ? ` [${item.labels.map((l) => l.name).join(", ")}]` : "";
      const author = item.user?.login ?? "unknown";
      const draftTag = item.draft ? " (draft)" : "";
      lines.push(
        `- **#${item.number}** ${item.title}${draftTag}${labels} — @${author}, updated ${shortDate(item.updated_at)}, ${item.comments} comments`,
      );
    }
  };

  renderSection("Pull Requests", prs);
  renderSection("Issues", issues);
  return lines.join("\n");
}

export function formatPrBrief(params: {
  ref: RepoRef;
  pr: GitHubPullRequest;
  files: readonly GitHubFileChange[];
  reviews: readonly GitHubReview[];
  issueComments: readonly GitHubComment[];
  reviewComments: readonly GitHubComment[];
  reviewThreads?: readonly ReviewThread[] | null;
  checks: readonly GitHubCheckRun[];
  maxDiffChars: number;
  commentsLimit: number;
  commentsOffset: number;
  onlyUnresolved?: boolean;
}): string {
  const {
    ref,
    pr,
    files,
    reviews,
    issueComments,
    reviewComments,
    reviewThreads = null,
    checks,
    maxDiffChars,
    commentsLimit,
    commentsOffset,
    onlyUnresolved = false,
  } = params;

  const statusTag = pr.merged ? "merged" : pr.draft ? "draft" : pr.state;
  const lines: string[] = [
    `# PR #${pr.number}: ${pr.title}`,
    "",
    `- **Repo:** ${ref.owner}/${ref.repo}`,
    `- **State:** ${statusTag} | **Branch:** \`${pr.head.ref}\` -> \`${pr.base.ref}\``,
    `- **Author:** @${pr.user?.login ?? "unknown"} | **Updated:** ${shortDate(pr.updated_at)}`,
    `- **Scope:** ${pr.changed_files} files (+${pr.additions} / -${pr.deletions})`,
    `- **URL:** ${pr.html_url}`,
  ];

  if (pr.labels.length > 0) {
    lines.push(`- **Labels:** ${pr.labels.map((l) => l.name).join(", ")}`);
  }

  // CI Checks summary
  if (checks.length > 0) {
    const failed = checks.filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion));
    const pending = checks.filter((c) => c.status !== "completed");
    const passed = checks.length - failed.length - pending.length;
    lines.push(`- **CI Checks:** ${passed} passed, ${failed.length} failed, ${pending.length} pending`);
    for (const f of failed) {
      lines.push(`  - FAILED: ${f.name} (${f.conclusion})`);
    }
    if (failed.length > 0) {
      lines.push("  - _Tip: call `pr_lens_get_failed_checks` to inspect the failing CI job logs._");
    }
  }

  // Latest review per reviewer
  const latestReviews = new Map<string, string>();
  for (const r of reviews) {
    if (r.user?.login && r.state !== "COMMENTED") {
      latestReviews.set(r.user.login, r.state);
    }
  }
  if (latestReviews.size > 0) {
    const summary = [...latestReviews.entries()].map(([u, s]) => `@${u}: ${s}`).join(", ");
    lines.push(`- **Reviews:** ${summary}`);
  }

  // Unresolved review thread count when GraphQL data is present
  if (reviewThreads !== null) {
    const unresolvedCount = reviewThreads.filter((t) => !t.isResolved).length;
    const resolvedCount = reviewThreads.length - unresolvedCount;
    lines.push(`- **Review Threads:** ${unresolvedCount} unresolved, ${resolvedCount} resolved`);
  }

  lines.push("", "## Description", "", pr.body?.trim() || "_No description provided._");

  // Changed files table
  lines.push("", `## Changed Files (${files.length})`);
  for (const f of files) {
    lines.push(`- \`${f.filename}\` (${f.status}, +${f.additions}/-${f.deletions})`);
  }

  // Token-budgeted diff
  const diffResult = selectDiffWithinBudget(files, maxDiffChars);
  lines.push("", `## Diff Summary (${diffResult.totalCharsUsed} / ${maxDiffChars} chars budget)`);

  if (diffResult.skippedNoise.length > 0) {
    lines.push(
      `_Skipped ${diffResult.skippedNoise.length} generated/lock/binary file(s): ${diffResult.skippedNoise.map((f) => `\`${f.filename}\``).join(", ")}_`,
    );
  }
  if (diffResult.skippedBudget.length > 0) {
    lines.push(
      `_Omitted ${diffResult.skippedBudget.length} file(s) due to char budget (call \`pr_lens_get_pr_file\` to inspect): ${diffResult.skippedBudget.map((f) => `\`${f.filename}\``).join(", ")}_`,
    );
  }

  for (const entry of diffResult.included) {
    lines.push("", `### \`${entry.file.filename}\``, "```diff", entry.patch, "```");
  }

  // Review threads (GraphQL) or fallback REST comments
  if (reviewThreads !== null) {
    const visibleThreads = onlyUnresolved ? reviewThreads.filter((t) => !t.isResolved) : reviewThreads;
    const hiddenResolved = reviewThreads.length - visibleThreads.length;
    const threadPage = paginate(visibleThreads, commentsOffset, commentsLimit);

    const headerSuffix = onlyUnresolved ? " [unresolved only]" : "";
    lines.push(
      "",
      `## Review Threads${headerSuffix} (showing ${threadPage.slice.length} of ${threadPage.total}, offset ${commentsOffset})`,
    );
    if (hiddenResolved > 0) {
      lines.push(`_Hid ${hiddenResolved} resolved thread(s). Pass only_unresolved=false to include them._`);
    }
    if (threadPage.slice.length === 0) {
      lines.push("", onlyUnresolved ? "_No unresolved review threads._" : "_No inline review threads._");
    }
    for (const thread of threadPage.slice) {
      const stateBadge = thread.isResolved ? "[RESOLVED]" : "[UNRESOLVED]";
      const outdatedBadge = thread.isOutdated ? " (outdated)" : "";
      const loc = `${thread.path}${thread.line ? `:${thread.line}` : ""}`;
      lines.push("", `### ${stateBadge} \`${loc}\`${outdatedBadge}`);
      for (const c of thread.comments) {
        lines.push(`- **@${c.author}** (${shortDate(c.createdAt)}): ${c.body.trim()}`);
      }
    }
    if (threadPage.nextOffset !== null) {
      lines.push("", `_More review threads available: re-run with comments_offset=${threadPage.nextOffset}._`);
    }

    // General PR conversation comments (shown unless onlyUnresolved hides non-thread chatter? Keep concise!)
    if (!onlyUnresolved && issueComments.length > 0) {
      const convPage = paginate(issueComments, 0, commentsLimit);
      lines.push("", `## General Comments (${convPage.slice.length} of ${convPage.total})`);
      for (const c of convPage.slice) {
        lines.push("", `**@${c.user?.login ?? "unknown"}** (${shortDate(c.created_at)}):`, c.body.trim());
      }
    }
  } else {
    // Fallback when unauthenticated / GraphQL unavailable
    const allComments = [...issueComments, ...reviewComments].sort((a, b) =>
      a.created_at.localeCompare(b.created_at),
    );
    const page = paginate(allComments, commentsOffset, commentsLimit);
    lines.push("", `## Comments (showing ${page.slice.length} of ${page.total}, offset ${commentsOffset})`);
    if (onlyUnresolved) {
      lines.push(
        "_Note: `only_unresolved` requires GitHub GraphQL authentication (set GITHUB_TOKEN or run `gh auth login`). Showing all comments instead._",
      );
    }
    for (const c of page.slice) {
      const loc = c.path ? ` on \`${c.path}${c.line ? `:${c.line}` : ""}\`` : "";
      lines.push("", `**@${c.user?.login ?? "unknown"}** (${shortDate(c.created_at)})${loc}:`, c.body.trim());
    }
    if (page.nextOffset !== null) {
      lines.push("", `_More comments available: re-run with comments_offset=${page.nextOffset}._`);
    }
  }

  return lines.join("\n");
}

export function formatFailedChecks(params: {
  ref: RepoRef;
  pr: GitHubPullRequest;
  failedActionJobs: readonly FailedJobLogEntry[];
  otherFailedChecks: readonly GitHubCheckRun[];
}): string {
  const { ref, pr, failedActionJobs, otherFailedChecks } = params;
  const totalFailed = failedActionJobs.length + otherFailedChecks.length;

  const lines: string[] = [
    `# Failed CI Checks — PR #${pr.number}: ${pr.title}`,
    "",
    `- **Repo:** ${ref.owner}/${ref.repo} | **Head SHA:** \`${pr.head.sha.slice(0, 7)}\``,
    `- **Failed GitHub Actions Jobs:** ${failedActionJobs.length} | **Other Failed Checks:** ${otherFailedChecks.length}`,
  ];

  if (totalFailed === 0) {
    lines.push("", "No failed CI checks found for the latest commit on this PR.");
    return lines.join("\n");
  }

  for (const job of failedActionJobs) {
    lines.push(
      "",
      `## ${job.workflowName} / ${job.jobName} (${job.conclusion})`,
      `- **URL:** ${job.htmlUrl}`,
    );
    if (job.failedSteps.length > 0) {
      lines.push(`- **Failed Step(s):** ${job.failedSteps.join(", ")}`);
    }
    if (job.logExcerpt) {
      lines.push("", "```text", job.logExcerpt, "```");
    } else if (job.logError) {
      lines.push("", `_Could not fetch job logs: ${job.logError}_`);
    }
  }

  if (otherFailedChecks.length > 0) {
    lines.push("", "## External / Non-Actions Failed Checks");
    for (const check of otherFailedChecks) {
      const url = check.details_url || check.html_url || "";
      lines.push(`- **${check.name}** (${check.conclusion})${url ? ` — ${url}` : ""}`);
    }
  }

  return lines.join("\n");
}

export function formatIssueBrief(params: {
  ref: RepoRef;
  issue: GitHubIssueSummary;
  comments: readonly GitHubComment[];
  commentsLimit: number;
  commentsOffset: number;
}): string {
  const { ref, issue, comments, commentsLimit, commentsOffset } = params;
  const lines: string[] = [
    `# Issue #${issue.number}: ${issue.title}`,
    "",
    `- **Repo:** ${ref.owner}/${ref.repo}`,
    `- **State:** ${issue.state} | **Author:** @${issue.user?.login ?? "unknown"}`,
    `- **Updated:** ${shortDate(issue.updated_at)} | **URL:** ${issue.html_url}`,
  ];
  if (issue.labels.length > 0) {
    lines.push(`- **Labels:** ${issue.labels.map((l) => l.name).join(", ")}`);
  }
  if (issue.assignees.length > 0) {
    lines.push(`- **Assignees:** ${issue.assignees.map((a) => `@${a.login}`).join(", ")}`);
  }

  lines.push("", "## Description", "", issue.body?.trim() || "_No description provided._");

  const page = paginate(comments, commentsOffset, commentsLimit);
  lines.push("", `## Comments (showing ${page.slice.length} of ${page.total}, offset ${commentsOffset})`);
  for (const c of page.slice) {
    lines.push("", `**@${c.user?.login ?? "unknown"}** (${shortDate(c.created_at)}):`, c.body.trim());
  }
  if (page.nextOffset !== null) {
    lines.push("", `_More comments available: re-run with comments_offset=${page.nextOffset}._`);
  }

  return lines.join("\n");
}
