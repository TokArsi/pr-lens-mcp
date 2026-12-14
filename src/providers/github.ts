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

const GITHUB_API = "https://api.github.com";
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

let cachedToken: string | null | undefined;

export function resolveGitHubToken(): string | null {
  if (cachedToken !== undefined) return cachedToken;

  const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envToken?.trim()) {
    cachedToken = envToken.trim();
    return cachedToken;
  }

  try {
    const cliToken = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (cliToken) {
      cachedToken = cliToken;
      return cachedToken;
    }
  } catch {
    // gh CLI not installed or not authenticated
  }

  cachedToken = null;
  return null;
}

function buildHeaders(accept = "application/vnd.github+json"): Record<string, string> {
  const token = resolveGitHubToken();
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": "pr-lens-mcp/0.3.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function handleError(response: Response, path: string): Promise<never> {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (response.status === 403 && remaining === "0") {
    const resetTime = reset ? new Date(Number(reset) * 1000).toISOString() : "soon";
    throw new Error(
      `GitHub API rate limit exceeded (resets at ${resetTime}). Set GITHUB_TOKEN or run "gh auth login".`,
    );
  }
  if (response.status === 401) {
    throw new Error("GitHub authentication failed (401). Check GITHUB_TOKEN or run 'gh auth login'.");
  }
  if (response.status === 404) {
    throw new Error(`GitHub resource not found (404): ${path}. Check repository name or token permissions.`);
  }
  const body = await response.text().catch(() => "");
  throw new Error(`GitHub API error ${response.status} on ${path}: ${body.slice(0, 200)}`);
}

async function ghGet<T>(path: string): Promise<T> {
  const resp = await fetch(`${GITHUB_API}${path}`, { headers: buildHeaders() });
  if (!resp.ok) await handleError(resp, path);
  return (await resp.json()) as T;
}

async function ghGetText(path: string): Promise<string> {
  const resp = await fetch(`${GITHUB_API}${path}`, { headers: buildHeaders(), redirect: "follow" });
  if (!resp.ok) await handleError(resp, path);
  return resp.text();
}

async function ghGraphQL<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  const token = resolveGitHubToken();
  if (!token) return null;

  const resp = await fetch(`${GITHUB_API}/graphql`, {
    method: "POST",
    headers: { ...buildHeaders("application/json"), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!resp.ok) return null;
  const payload = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (payload.errors?.length || !payload.data) return null;
  return payload.data;
}

export async function getGitHubViewerLogin(): Promise<string | null> {
  if (!resolveGitHubToken()) return null;
  try {
    const u = await ghGet<{ login: string }>("/user");
    return u.login;
  } catch {
    return null;
  }
}

function splitOwnerRepo(ref: TargetRef): { owner: string; repo: string } {
  const parts = ref.projectPath.split("/").filter(Boolean);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`GitHub expects "owner/repo", got "${ref.projectPath}".`);
  }
  return { owner: parts[0], repo: parts[1] };
}

interface RawGhIssue {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  html_url: string;
  user: { login: string } | null;
  assignees: Array<{ login: string }>;
  labels: Array<{ name: string }>;
  comments: number;
  updated_at: string;
  pull_request?: { url: string };
  body: string | null;
}

export async function listGitHubWork(
  ref: TargetRef,
  options: { type: "all" | "pr" | "issue"; state: "open" | "closed" | "all"; label?: string; limit: number },
): Promise<WorkItemSummary[]> {
  const { owner, repo } = splitOwnerRepo(ref);
  const params = new URLSearchParams({
    state: options.state,
    per_page: String(Math.min(100, Math.max(1, options.limit))),
    sort: "updated",
    direction: "desc",
  });
  if (options.label) params.set("labels", options.label);

  const raw = await ghGet<RawGhIssue[]>(`/repos/${owner}/${repo}/issues?${params.toString()}`);
  return raw
    .map<WorkItemSummary>((item) => ({
      kind: item.pull_request ? "pr" : "issue",
      number: item.number,
      title: item.title,
      state: item.state,
      draft: Boolean(item.draft),
      url: item.html_url,
      author: item.user?.login ?? "unknown",
      labels: item.labels.map((l) => l.name),
      commentsCount: item.comments,
      updatedAt: item.updated_at,
    }))
    .filter((item) => options.type === "all" || item.kind === options.type);
}

const REVIEW_THREADS_QUERY = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100) {
          nodes {
            id
            isResolved
            isOutdated
            path
            line
            comments(first: 20) {
              nodes {
                author { login }
                body
                createdAt
              }
            }
          }
        }
      }
    }
  }
`;

interface GraphQLThreadsResp {
  repository?: {
    pullRequest?: {
      reviewThreads?: {
        nodes: Array<{
          id: string;
          isResolved: boolean;
          isOutdated: boolean;
          path: string;
          line: number | null;
          comments: { nodes: Array<{ author: { login: string } | null; body: string; createdAt: string }> };
        }>;
      };
    };
  };
}

interface RawGhPr {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged: boolean;
  html_url: string;
  user: { login: string } | null;
  body: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  additions: number;
  deletions: number;
  changed_files: number;
  labels: Array<{ name: string }>;
  updated_at: string;
}

interface RawGhComment {
  user: { login: string } | null;
  body: string;
  created_at: string;
  path?: string;
  line?: number | null;
}

interface RawGhReview {
  user: { login: string } | null;
  state: string;
}

interface RawGhCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
  details_url?: string;
}

export async function getGitHubChangeRequest(ref: TargetRef, prNumber: number): Promise<ChangeRequestDetail> {
  const { owner, repo } = splitOwnerRepo(ref);
  const base = `/repos/${owner}/${repo}`;
  const pr = await ghGet<RawGhPr>(`${base}/pulls/${prNumber}`);

  const [files, reviewsRaw, issueCommentsRaw, reviewCommentsRaw, threadsResp, checkSuites] = await Promise.all([
    ghGet<FileDiff[]>(`${base}/pulls/${prNumber}/files?per_page=100`),
    ghGet<RawGhReview[]>(`${base}/pulls/${prNumber}/reviews?per_page=100`),
    ghGet<RawGhComment[]>(`${base}/issues/${prNumber}/comments?per_page=100`),
    ghGet<RawGhComment[]>(`${base}/pulls/${prNumber}/comments?per_page=100`),
    ghGraphQL<GraphQLThreadsResp>(REVIEW_THREADS_QUERY, { owner, repo, number: prNumber }).catch(() => null),
    ghGet<{ check_runs?: RawGhCheckRun[] }>(`${base}/commits/${pr.head.sha}/check-runs?per_page=100`).catch(
      () => ({ check_runs: [] }),
    ),
  ]);

  const latestReviews = new Map<string, string>();
  for (const r of reviewsRaw) {
    if (r.user?.login && r.state !== "COMMENTED") {
      latestReviews.set(r.user.login, r.state);
    }
  }
  const reviews: ReviewVerdict[] = [...latestReviews.entries()].map(([reviewer, state]) => ({ reviewer, state }));

  const checks: CheckSummary[] = (checkSuites.check_runs ?? []).map((c) => ({
    name: c.name,
    status: c.status,
    conclusion: c.conclusion,
    url: c.details_url || c.html_url,
  }));

  const threadNodes = threadsResp?.repository?.pullRequest?.reviewThreads?.nodes ?? null;
  const threads: DiscussionThread[] | null = threadNodes
    ? threadNodes.map((n) => ({
        id: n.id,
        isResolved: n.isResolved,
        isOutdated: n.isOutdated,
        path: n.path,
        line: n.line,
        comments: n.comments.nodes.map((c) => ({
          author: c.author?.login ?? "unknown",
          body: c.body,
          createdAt: c.createdAt,
        })),
      }))
    : null;

  const mapComment = (c: RawGhComment): DiscussionComment => ({
    author: c.user?.login ?? "unknown",
    body: c.body,
    createdAt: c.created_at,
    path: c.path,
    line: c.line,
  });

  const generalComments =
    threads !== null
      ? issueCommentsRaw.map(mapComment)
      : [...issueCommentsRaw, ...reviewCommentsRaw]
          .map(mapComment)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return {
    number: pr.number,
    title: pr.title,
    state: pr.state,
    draft: pr.draft,
    merged: pr.merged,
    url: pr.html_url,
    author: pr.user?.login ?? "unknown",
    body: pr.body,
    sourceBranch: pr.head.ref,
    targetBranch: pr.base.ref,
    headSha: pr.head.sha,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFilesCount: pr.changed_files,
    labels: pr.labels.map((l) => l.name),
    updatedAt: pr.updated_at,
    files,
    reviews,
    checks,
    threads,
    generalComments,
  };
}

export async function getGitHubFailedChecks(
  ref: TargetRef,
  prNumber: number,
  options: { maxLinesPerJob: number; maxCharsPerJob: number; maxJobs: number },
): Promise<FailedChecksResult> {
  const { owner, repo } = splitOwnerRepo(ref);
  const base = `/repos/${owner}/${repo}`;
  const pr = await ghGet<RawGhPr>(`${base}/pulls/${prNumber}`);
  const sha = pr.head.sha;

  const [runsResp, checksResp] = await Promise.all([
    ghGet<{ workflow_runs?: Array<{ id: number; name: string; conclusion: string | null }> }>(
      `${base}/actions/runs?head_sha=${sha}&per_page=30`,
    ).catch(() => ({ workflow_runs: [] })),
    ghGet<{ check_runs?: RawGhCheckRun[] }>(`${base}/commits/${sha}/check-runs?per_page=100`).catch(() => ({
      check_runs: [],
    })),
  ]);

  const failedRuns = (runsResp.workflow_runs ?? []).filter(
    (r) => r.conclusion && FAILED_CONCLUSIONS.has(r.conclusion),
  );

  const failedJobs: FailedJobLogEntry[] = [];
  const actionJobNames = new Set<string>();

  for (const run of failedRuns) {
    if (failedJobs.length >= options.maxJobs) break;
    const jobsResp = await ghGet<{
      jobs?: Array<{
        id: number;
        name: string;
        conclusion: string | null;
        html_url: string;
        steps?: Array<{ name: string; conclusion: string | null; number: number }>;
      }>;
    }>(`${base}/actions/runs/${run.id}/jobs?per_page=50`).catch(() => ({ jobs: [] }));

    for (const job of jobsResp.jobs ?? []) {
      if (failedJobs.length >= options.maxJobs) break;
      if (!job.conclusion || !FAILED_CONCLUSIONS.has(job.conclusion)) continue;

      actionJobNames.add(job.name);
      const failedSteps = (job.steps ?? [])
        .filter((s) => s.conclusion && FAILED_CONCLUSIONS.has(s.conclusion))
        .map((s) => `${s.number}. ${s.name} (${s.conclusion})`);

      try {
        const rawLog = await ghGetText(`${base}/actions/jobs/${job.id}/logs`);
        failedJobs.push({
          workflowName: run.name,
          jobName: job.name,
          conclusion: job.conclusion,
          htmlUrl: job.html_url,
          failedSteps,
          logExcerpt: extractFailureExcerpt(rawLog, {
            maxLines: options.maxLinesPerJob,
            maxChars: options.maxCharsPerJob,
          }),
        });
      } catch (err) {
        failedJobs.push({
          workflowName: run.name,
          jobName: job.name,
          conclusion: job.conclusion,
          htmlUrl: job.html_url,
          failedSteps,
          logExcerpt: null,
          logError: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const otherFailedChecks: CheckSummary[] = (checksResp.check_runs ?? [])
    .filter((c) => c.conclusion && FAILED_CONCLUSIONS.has(c.conclusion) && !actionJobNames.has(c.name))
    .map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion, url: c.details_url || c.html_url }));

  return { number: pr.number, title: pr.title, headSha: sha, failedJobs, otherFailedChecks };
}

export async function getGitHubIssue(ref: TargetRef, issueNumber: number): Promise<IssueDetail> {
  const { owner, repo } = splitOwnerRepo(ref);
  const base = `/repos/${owner}/${repo}`;
  const [issue, comments] = await Promise.all([
    ghGet<RawGhIssue>(`${base}/issues/${issueNumber}`),
    ghGet<RawGhComment[]>(`${base}/issues/${issueNumber}/comments?per_page=100`),
  ]);

  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    url: issue.html_url,
    author: issue.user?.login ?? "unknown",
    assignees: issue.assignees.map((a) => a.login),
    labels: issue.labels.map((l) => l.name),
    updatedAt: issue.updated_at,
    body: issue.body,
    comments: comments.map((c) => ({
      author: c.user?.login ?? "unknown",
      body: c.body,
      createdAt: c.created_at,
    })),
  };
}
