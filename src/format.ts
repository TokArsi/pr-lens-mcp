import { selectDiffWithinBudget } from "./diff.js";
import type {
  ChangeRequestDetail,
  FailedChecksResult,
  IssueDetail,
  TargetRef,
  WorkItemSummary,
} from "./types.js";

function shortDate(iso: string): string {
  return iso.slice(0, 10);
}

function crLabel(ref: TargetRef, number: number): string {
  return ref.provider === "gitlab" ? `MR !${number}` : `PR #${number}`;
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

export function formatWorkList(ref: TargetRef, items: readonly WorkItemSummary[]): string {
  const hostDisplay = ref.host.replace(/^https?:\/\//, "");
  const lines: string[] = [`# ${hostDisplay}/${ref.projectPath} (${items.length} items)`];
  if (items.length === 0) {
    lines.push("", "No matching issues or pull/merge requests found.");
    return lines.join("\n");
  }

  const crs = items.filter((i) => i.kind === "pr");
  const issues = items.filter((i) => i.kind === "issue");
  const crTitle = ref.provider === "gitlab" ? "Merge Requests" : "Pull Requests";
  const crPrefix = ref.provider === "gitlab" ? "!" : "#";

  const renderSection = (title: string, prefix: string, list: WorkItemSummary[]) => {
    if (list.length === 0) return;
    lines.push("", `## ${title} (${list.length})`);
    for (const item of list) {
      const labels = item.labels.length ? ` [${item.labels.join(", ")}]` : "";
      const draftTag = item.draft ? " (draft)" : "";
      lines.push(
        `- **${prefix}${item.number}** ${item.title}${draftTag}${labels} — @${item.author}, updated ${shortDate(item.updatedAt)}, ${item.commentsCount} comments`,
      );
    }
  };

  renderSection(crTitle, crPrefix, crs);
  renderSection("Issues", "#", issues);
  return lines.join("\n");
}

export function formatChangeRequestBrief(params: {
  ref: TargetRef;
  detail: ChangeRequestDetail;
  maxDiffChars: number;
  commentsLimit: number;
  commentsOffset: number;
  onlyUnresolved?: boolean;
}): string {
  const { ref, detail, maxDiffChars, commentsLimit, commentsOffset, onlyUnresolved = false } = params;
  const statusTag = detail.merged ? "merged" : detail.draft ? "draft" : detail.state;
  const hostDisplay = ref.host.replace(/^https?:\/\//, "");

  const lines: string[] = [
    `# ${crLabel(ref, detail.number)}: ${detail.title}`,
    "",
    `- **Project:** ${hostDisplay}/${ref.projectPath} (${ref.provider})`,
    `- **State:** ${statusTag} | **Branch:** \`${detail.sourceBranch}\` -> \`${detail.targetBranch}\``,
    `- **Author:** @${detail.author} | **Updated:** ${shortDate(detail.updatedAt)}`,
    `- **Scope:** ${detail.changedFilesCount} files (+${detail.additions} / -${detail.deletions})`,
    `- **URL:** ${detail.url}`,
  ];

  if (detail.labels.length > 0) {
    lines.push(`- **Labels:** ${detail.labels.join(", ")}`);
  }

  if (detail.checks.length > 0) {
    const failed = detail.checks.filter(
      (c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion),
    );
    const pending = detail.checks.filter((c) => c.status !== "completed");
    const passed = detail.checks.length - failed.length - pending.length;
    lines.push(`- **CI Checks:** ${passed} passed, ${failed.length} failed, ${pending.length} pending`);
    for (const f of failed) {
      lines.push(`  - FAILED: ${f.name} (${f.conclusion})`);
    }
    if (failed.length > 0) {
      lines.push("  - _Tip: call `pr_lens_get_failed_checks` to inspect the failing CI job logs._");
    }
  }

  if (detail.reviews.length > 0) {
    const summary = detail.reviews.map((r) => `@${r.reviewer}: ${r.state}`).join(", ");
    lines.push(`- **Reviews:** ${summary}`);
  }

  if (detail.threads !== null) {
    const unresolvedCount = detail.threads.filter((t) => !t.isResolved).length;
    const resolvedCount = detail.threads.length - unresolvedCount;
    lines.push(`- **Review Threads:** ${unresolvedCount} unresolved, ${resolvedCount} resolved`);
  }

  lines.push("", "## Description", "", detail.body?.trim() || "_No description provided._");

  lines.push("", `## Changed Files (${detail.files.length})`);
  for (const f of detail.files) {
    lines.push(`- \`${f.filename}\` (${f.status}, +${f.additions}/-${f.deletions})`);
  }

  const diffResult = selectDiffWithinBudget(detail.files, maxDiffChars);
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

  if (detail.threads !== null) {
    const visibleThreads = onlyUnresolved ? detail.threads.filter((t) => !t.isResolved) : detail.threads;
    const hiddenResolved = detail.threads.length - visibleThreads.length;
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

    if (!onlyUnresolved && detail.generalComments.length > 0) {
      const convPage = paginate(detail.generalComments, 0, commentsLimit);
      lines.push("", `## General Comments (${convPage.slice.length} of ${convPage.total})`);
      for (const c of convPage.slice) {
        lines.push("", `**@${c.author}** (${shortDate(c.createdAt)}):`, c.body.trim());
      }
    }
  } else {
    const page = paginate(detail.generalComments, commentsOffset, commentsLimit);
    lines.push("", `## Comments (showing ${page.slice.length} of ${page.total}, offset ${commentsOffset})`);
    if (onlyUnresolved) {
      lines.push(
        "_Note: `only_unresolved` on GitHub requires authentication (set GITHUB_TOKEN or run `gh auth login`). Showing all comments instead._",
      );
    }
    for (const c of page.slice) {
      const loc = c.path ? ` on \`${c.path}${c.line ? `:${c.line}` : ""}\`` : "";
      lines.push("", `**@${c.author}** (${shortDate(c.createdAt)})${loc}:`, c.body.trim());
    }
    if (page.nextOffset !== null) {
      lines.push("", `_More comments available: re-run with comments_offset=${page.nextOffset}._`);
    }
  }

  return lines.join("\n");
}

export function formatFailedChecks(params: { ref: TargetRef; result: FailedChecksResult }): string {
  const { ref, result } = params;
  const totalFailed = result.failedJobs.length + result.otherFailedChecks.length;
  const hostDisplay = ref.host.replace(/^https?:\/\//, "");
  const ciEngine = ref.provider === "gitlab" ? "GitLab CI Jobs" : "GitHub Actions Jobs";

  const lines: string[] = [
    `# Failed CI Checks — ${crLabel(ref, result.number)}: ${result.title}`,
    "",
    `- **Project:** ${hostDisplay}/${ref.projectPath} | **Head SHA:** \`${result.headSha.slice(0, 7)}\``,
    `- **Failed ${ciEngine}:** ${result.failedJobs.length} | **Other Failed Checks:** ${result.otherFailedChecks.length}`,
  ];

  if (totalFailed === 0) {
    lines.push("", "No failed CI checks found for the latest commit.");
    return lines.join("\n");
  }

  for (const job of result.failedJobs) {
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

  if (result.otherFailedChecks.length > 0) {
    lines.push("", "## External Failed Checks");
    for (const check of result.otherFailedChecks) {
      lines.push(`- **${check.name}** (${check.conclusion})${check.url ? ` — ${check.url}` : ""}`);
    }
  }

  return lines.join("\n");
}

export function formatIssueBrief(params: {
  ref: TargetRef;
  issue: IssueDetail;
  commentsLimit: number;
  commentsOffset: number;
}): string {
  const { ref, issue, commentsLimit, commentsOffset } = params;
  const hostDisplay = ref.host.replace(/^https?:\/\//, "");
  const lines: string[] = [
    `# Issue #${issue.number}: ${issue.title}`,
    "",
    `- **Project:** ${hostDisplay}/${ref.projectPath} (${ref.provider})`,
    `- **State:** ${issue.state} | **Author:** @${issue.author}`,
    `- **Updated:** ${shortDate(issue.updatedAt)} | **URL:** ${issue.url}`,
  ];
  if (issue.labels.length > 0) {
    lines.push(`- **Labels:** ${issue.labels.join(", ")}`);
  }
  if (issue.assignees.length > 0) {
    lines.push(`- **Assignees:** ${issue.assignees.map((a) => `@${a}`).join(", ")}`);
  }

  lines.push("", "## Description", "", issue.body?.trim() || "_No description provided._");

  const page = paginate(issue.comments, commentsOffset, commentsLimit);
  lines.push("", `## Comments (showing ${page.slice.length} of ${page.total}, offset ${commentsOffset})`);
  for (const c of page.slice) {
    lines.push("", `**@${c.author}** (${shortDate(c.createdAt)}):`, c.body.trim());
  }
  if (page.nextOffset !== null) {
    lines.push("", `_More comments available: re-run with comments_offset=${page.nextOffset}._`);
  }

  return lines.join("\n");
}
