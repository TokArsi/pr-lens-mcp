import { execFileSync } from "node:child_process";

import { extractFailureExcerpt } from "../logs.js";
import type {
  ChangeRequestDetail,
  CheckSummary,
  DiscussionComment,
  DiscussionThread,
  FailedChecksResult,
  FailedJobLogEntry,
  FileDiff,
  IssueDetail,
  ReviewVerdict,
  TargetRef,
  WorkItemSummary,
} from "../types.js";

const tokenCache = new Map<string, string | null>();

export function resolveGitLabToken(hostUrl: string): string | null {
  const hostname = new URL(hostUrl).hostname.toLowerCase();
  if (tokenCache.has(hostname)) return tokenCache.get(hostname) ?? null;

  // 1. Standard env variables
  const envToken = process.env.GITLAB_TOKEN || process.env.GITLAB_PRIVATE_TOKEN;
  if (envToken?.trim()) {
    tokenCache.set(hostname, envToken.trim());
    return envToken.trim();
  }

  // 2. Fallback to glab CLI config for the specific GitLab host (works for any self-hosted instance!)
  try {
    const cliToken = execFileSync("glab", ["config", "get", "token", "--host", hostname], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (cliToken) {
      tokenCache.set(hostname, cliToken);
      return cliToken;
    }
  } catch {
    // glab CLI not installed or host not configured
  }

  tokenCache.set(hostname, null);
  return null;
}

function buildHeaders(hostUrl: string): Record<string, string> {
  const token = resolveGitLabToken(hostUrl);
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "pr-lens-mcp/0.3.0",
  };
  if (token) headers["PRIVATE-TOKEN"] = token;
  return headers;
}

async function handleError(response: Response, hostUrl: string, path: string): Promise<never> {
  if (response.status === 401) {
    throw new Error(
      `GitLab authentication failed (401) on ${hostUrl}. Set GITLAB_TOKEN or run "glab auth login --hostname ${new URL(hostUrl).hostname}".`,
    );
  }
  if (response.status === 403) {
    throw new Error(`GitLab access forbidden (403) on ${hostUrl}${path}. Check token scopes (read_api).`);
  }
  if (response.status === 404) {
    throw new Error(`GitLab resource not found (404): ${hostUrl}${path}. Check project path or token access.`);
  }
  const body = await response.text().catch(() => "");
  throw new Error(`GitLab API error ${response.status} on ${hostUrl}${path}: ${body.slice(0, 200)}`);
}

async function glGet<T>(hostUrl: string, path: string): Promise<T> {
  const resp = await fetch(`${hostUrl}/api/v4${path}`, { headers: buildHeaders(hostUrl) });
  if (!resp.ok) await handleError(resp, hostUrl, path);
  return (await resp.json()) as T;
}

async function glGetText(hostUrl: string, path: string): Promise<string> {
  const resp = await fetch(`${hostUrl}/api/v4${path}`, { headers: buildHeaders(hostUrl) });
  if (!resp.ok) await handleError(resp, hostUrl, path);
  return resp.text();
}

export async function getGitLabViewerLogin(hostUrl: string): Promise<string | null> {
  if (!resolveGitLabToken(hostUrl)) return null;
  try {
    const u = await glGet<{ username: string }>(hostUrl, "/user");
    return u.username;
  } catch {
    return null;
  }
}

function encodeProject(ref: TargetRef): string {
  return encodeURIComponent(ref.projectPath);
}

function mapStateForGitLab(state: "open" | "closed" | "all", kind: "mr" | "issue"): string {
  if (state === "all") return "all";
  if (state === "open") return "opened";
  return kind === "mr" ? "closed" : "closed";
}

function countDiffLines(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

interface RawGlMr {
  iid: number;
  title: string;
  state: string;
  draft?: boolean;
  work_in_progress?: boolean;
  web_url: string;
  author?: { username: string };
  description: string | null;
  source_branch: string;
  target_branch: string;
  sha?: string;
  diff_refs?: { head_sha?: string };
  labels: string[];
  user_notes_count?: number;
  updated_at: string;
  head_pipeline?: { id: number; status: string; web_url?: string };
}

interface RawGlIssue {
  iid: number;
  title: string;
  state: string;
  web_url: string;
  author?: { username: string };
  assignees?: Array<{ username: string }>;
  labels: string[];
  user_notes_count?: number;
  updated_at: string;
  description: string | null;
}

interface RawGlDiff {
  old_path: string;
  new_path: string;
  new_file: boolean;
  deleted_file: boolean;
  renamed_file: boolean;
  diff: string;
}

interface RawGlDiscussion {
  id: string;
  individual_note: boolean;
  notes: Array<{
    system: boolean;
    resolvable?: boolean;
    resolved?: boolean;
    author?: { username: string };
    body: string;
    created_at: string;
    position?: { new_path?: string; old_path?: string; new_line?: number | null; old_line?: number | null };
  }>;
}

interface RawGlJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  web_url: string;
  allow_failure?: boolean;
}

export async function listGitLabWork(
  ref: TargetRef,
  options: { type: "all" | "pr" | "issue"; state: "open" | "closed" | "all"; label?: string; limit: number },
): Promise<WorkItemSummary[]> {
  const pid = encodeProject(ref);
  const perPage = String(Math.min(100, Math.max(1, options.limit)));
  const results: WorkItemSummary[] = [];

  const fetchMrs = async () => {
    const params = new URLSearchParams({
      state: mapStateForGitLab(options.state, "mr"),
      per_page: perPage,
      order_by: "updated_at",
      sort: "desc",
    });
    if (options.label) params.set("labels", options.label);
    const mrs = await glGet<RawGlMr[]>(ref.host, `/projects/${pid}/merge_requests?${params.toString()}`);
    for (const mr of mrs) {
      results.push({
        kind: "pr",
        number: mr.iid,
        title: mr.title,
        state: mr.state,
        draft: Boolean(mr.draft || mr.work_in_progress),
        url: mr.web_url,
        author: mr.author?.username ?? "unknown",
        labels: mr.labels ?? [],
        commentsCount: mr.user_notes_count ?? 0,
        updatedAt: mr.updated_at,
      });
    }
  };

  const fetchIssues = async () => {
    const params = new URLSearchParams({
      state: mapStateForGitLab(options.state, "issue"),
      per_page: perPage,
      order_by: "updated_at",
      sort: "desc",
    });
    if (options.label) params.set("labels", options.label);
    const issues = await glGet<RawGlIssue[]>(ref.host, `/projects/${pid}/issues?${params.toString()}`);
    for (const issue of issues) {
      results.push({
        kind: "issue",
        number: issue.iid,
        title: issue.title,
        state: issue.state,
        draft: false,
        url: issue.web_url,
        author: issue.author?.username ?? "unknown",
        labels: issue.labels ?? [],
        commentsCount: issue.user_notes_count ?? 0,
        updatedAt: issue.updated_at,
      });
    }
  };

  const tasks: Array<Promise<void>> = [];
  if (options.type === "all" || options.type === "pr") tasks.push(fetchMrs());
  if (options.type === "all" || options.type === "issue") tasks.push(fetchIssues());
  await Promise.all(tasks);

  return results
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, options.limit);
}

export async function getGitLabChangeRequest(ref: TargetRef, mrIid: number): Promise<ChangeRequestDetail> {
  const pid = encodeProject(ref);
  const mrBase = `/projects/${pid}/merge_requests/${mrIid}`;

  const [mr, diffsRaw, discussionsRaw, approvalsRaw] = await Promise.all([
    glGet<RawGlMr>(ref.host, mrBase),
    glGet<RawGlDiff[]>(ref.host, `${mrBase}/diffs?per_page=100`).catch(async () => {
      const legacy = await glGet<{ changes?: RawGlDiff[] }>(ref.host, `${mrBase}/changes`);
      return legacy.changes ?? [];
    }),
    glGet<RawGlDiscussion[]>(ref.host, `${mrBase}/discussions?per_page=100`).catch(() => []),
    glGet<{ approved_by?: Array<{ user?: { username: string } }> }>(ref.host, `${mrBase}/approvals`).catch(() => ({
      approved_by: [],
    })),
  ]);

  let checks: CheckSummary[] = [];
  const pipelineId = mr.head_pipeline?.id;
  if (pipelineId) {
    const jobs = await glGet<RawGlJob[]>(ref.host, `/projects/${pid}/pipelines/${pipelineId}/jobs?per_page=100`).catch(
      () => [],
    );
    checks = jobs.map((j) => ({
      name: `${j.stage} / ${j.name}`,
      status: ["success", "failed", "canceled", "skipped"].includes(j.status) ? "completed" : j.status,
      conclusion:
        j.status === "failed"
          ? j.allow_failure
            ? "neutral"
            : "failure"
          : j.status === "success"
            ? "success"
            : j.status === "skipped"
              ? "skipped"
              : null,
      url: j.web_url,
    }));
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  const files: FileDiff[] = diffsRaw.map((d) => {
    const counts = countDiffLines(d.diff ?? "");
    totalAdditions += counts.additions;
    totalDeletions += counts.deletions;
    const status = d.new_file ? "added" : d.deleted_file ? "removed" : d.renamed_file ? "renamed" : "modified";
    return {
      filename: d.new_path || d.old_path,
      status,
      additions: counts.additions,
      deletions: counts.deletions,
      changes: counts.additions + counts.deletions,
      patch: d.diff || undefined,
    };
  });

  const reviews: ReviewVerdict[] = (approvalsRaw.approved_by ?? [])
    .filter((a) => a.user?.username)
    .map((a) => ({ reviewer: a.user!.username, state: "APPROVED" }));

  const threads: DiscussionThread[] = [];
  const generalComments: DiscussionComment[] = [];

  for (const disc of discussionsRaw) {
    const humanNotes = disc.notes.filter((n) => !n.system);
    if (humanNotes.length === 0) continue;

    const first = humanNotes[0]!;
    const isThread = Boolean(first.resolvable || first.position);
    if (isThread) {
      const resolvableNotes = humanNotes.filter((n) => n.resolvable);
      const isResolved = resolvableNotes.length > 0 && resolvableNotes.every((n) => n.resolved);
      threads.push({
        id: disc.id,
        isResolved,
        isOutdated: false,
        path: first.position?.new_path || first.position?.old_path || "(general thread)",
        line: first.position?.new_line ?? first.position?.old_line ?? null,
        comments: humanNotes.map((n) => ({
          author: n.author?.username ?? "unknown",
          body: n.body,
          createdAt: n.created_at,
        })),
      });
    } else {
      for (const n of humanNotes) {
        generalComments.push({
          author: n.author?.username ?? "unknown",
          body: n.body,
          createdAt: n.created_at,
        });
      }
    }
  }

  return {
    number: mr.iid,
    title: mr.title,
    state: mr.state,
    draft: Boolean(mr.draft || mr.work_in_progress),
    merged: mr.state === "merged",
    url: mr.web_url,
    author: mr.author?.username ?? "unknown",
    body: mr.description,
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    headSha: mr.diff_refs?.head_sha || mr.sha || "",
    additions: totalAdditions,
    deletions: totalDeletions,
    changedFilesCount: files.length,
    labels: mr.labels ?? [],
    updatedAt: mr.updated_at,
    files,
    reviews,
    checks,
    threads,
    generalComments,
  };
}

export async function getGitLabFailedChecks(
  ref: TargetRef,
  mrIid: number,
  options: { maxLinesPerJob: number; maxCharsPerJob: number; maxJobs: number },
): Promise<FailedChecksResult> {
  const pid = encodeProject(ref);
  const mrBase = `/projects/${pid}/merge_requests/${mrIid}`;
  const mr = await glGet<RawGlMr>(ref.host, mrBase);

  let pipelineId = mr.head_pipeline?.id;
  if (!pipelineId) {
    const pipelines = await glGet<Array<{ id: number }>>(ref.host, `${mrBase}/pipelines?per_page=1`).catch(() => []);
    pipelineId = pipelines[0]?.id;
  }

  const headSha = mr.diff_refs?.head_sha || mr.sha || "unknown";
  if (!pipelineId) {
    return { number: mr.iid, title: mr.title, headSha, failedJobs: [], otherFailedChecks: [] };
  }

  const jobs = await glGet<RawGlJob[]>(
    ref.host,
    `/projects/${pid}/pipelines/${pipelineId}/jobs?scope[]=failed&per_page=50`,
  ).catch(() => []);

  const failedJobs: FailedJobLogEntry[] = [];
  for (const job of jobs) {
    if (failedJobs.length >= options.maxJobs) break;
    if (job.allow_failure) continue;

    try {
      const rawTrace = await glGetText(ref.host, `/projects/${pid}/jobs/${job.id}/trace`);
      failedJobs.push({
        workflowName: `Pipeline #${pipelineId} (${job.stage})`,
        jobName: job.name,
        conclusion: job.status,
        htmlUrl: job.web_url,
        failedSteps: [],
        logExcerpt: extractFailureExcerpt(rawTrace, {
          maxLines: options.maxLinesPerJob,
          maxChars: options.maxCharsPerJob,
        }),
      });
    } catch (err) {
      failedJobs.push({
        workflowName: `Pipeline #${pipelineId} (${job.stage})`,
        jobName: job.name,
        conclusion: job.status,
        htmlUrl: job.web_url,
        failedSteps: [],
        logExcerpt: null,
        logError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { number: mr.iid, title: mr.title, headSha, failedJobs, otherFailedChecks: [] };
}

export async function getGitLabIssue(ref: TargetRef, issueIid: number): Promise<IssueDetail> {
  const pid = encodeProject(ref);
  const issueBase = `/projects/${pid}/issues/${issueIid}`;
  const [issue, notes] = await Promise.all([
    glGet<RawGlIssue>(ref.host, issueBase),
    glGet<Array<{ system: boolean; author?: { username: string }; body: string; created_at: string }>>(
      ref.host,
      `${issueBase}/notes?per_page=100&sort=asc`,
    ),
  ]);

  return {
    number: issue.iid,
    title: issue.title,
    state: issue.state,
    url: issue.web_url,
    author: issue.author?.username ?? "unknown",
    assignees: (issue.assignees ?? []).map((a) => a.username),
    labels: issue.labels ?? [],
    updatedAt: issue.updated_at,
    body: issue.description,
    comments: notes
      .filter((n) => !n.system)
      .map((n) => ({
        author: n.author?.username ?? "unknown",
        body: n.body,
        createdAt: n.created_at,
      })),
  };
}
