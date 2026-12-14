import { execFileSync } from "node:child_process";

import { extractFailureExcerpt } from "./logs.js";
import type {
  FailedJobLogEntry,
  GitHubCheckRun,
  GitHubComment,
  GitHubFileChange,
  GitHubIssueSummary,
  GitHubPullRequest,
  GitHubReview,
  GitHubWorkflowJob,
  GitHubWorkflowRun,
  RepoRef,
  ReviewThread,
} from "./types.js";

const GITHUB_API = "https://api.github.com";
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

let cachedToken: string | null | undefined;

export function parseRepoString(input: string): RepoRef {
  const trimmed = input.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "");
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository format "${input}". Expected "owner/repo".`);
  }
  return { owner: parts[0], repo: parts[1] };
}

export function detectRepoFromGit(cwd = process.cwd()): RepoRef | null {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

    const httpsMatch = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(remote);
    if (httpsMatch?.[1] && httpsMatch[2]) {
      return { owner: httpsMatch[1], repo: httpsMatch[2] };
    }
  } catch {
    // Not inside a git repo or no origin remote
  }
  return null;
}

export function resolveRepo(explicitRepo?: string): RepoRef {
  if (explicitRepo) return parseRepoString(explicitRepo);
  const envRepo = process.env.PR_LENS_REPO;
  if (envRepo) return parseRepoString(envRepo);
  const detected = detectRepoFromGit();
  if (detected) return detected;
  throw new Error(
    "Repository not specified and could not be detected from git remote. Pass repo='owner/name' or set PR_LENS_REPO.",
  );
}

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
    "User-Agent": "pr-lens-mcp/0.2.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function handleErrorResponse(response: Response, path: string): Promise<never> {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (response.status === 403 && remaining === "0") {
    const resetTime = reset ? new Date(Number(reset) * 1000).toISOString() : "soon";
    throw new Error(
      `GitHub API rate limit exceeded (resets at ${resetTime}). Set GITHUB_TOKEN or authenticate via "gh auth login".`,
    );
  }
  if (response.status === 401) {
    throw new Error("GitHub authentication failed (401). Check GITHUB_TOKEN or run 'gh auth login'.");
  }
  if (response.status === 404) {
    throw new Error(`GitHub resource not found (404): ${path}. Check repository name or token permissions.`);
  }
  const bodyText = await response.text().catch(() => "");
  throw new Error(`GitHub API error ${response.status} on ${path}: ${bodyText.slice(0, 200)}`);
}

export async function githubGet<T>(path: string): Promise<T> {
  const response = await fetch(`${GITHUB_API}${path}`, { headers: buildHeaders() });
  if (!response.ok) await handleErrorResponse(response, path);
  return (await response.json()) as T;
}

export async function githubGetText(path: string): Promise<string> {
  const response = await fetch(`${GITHUB_API}${path}`, {
    headers: buildHeaders("application/vnd.github+json"),
    redirect: "follow",
  });
  if (!response.ok) await handleErrorResponse(response, path);
  return response.text();
}

export async function githubGraphQL<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  const token = resolveGitHubToken();
  if (!token) return null;

  const response = await fetch(`${GITHUB_API}/graphql`, {
    method: "POST",
    headers: {
      ...buildHeaders("application/json"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) return null;
  const payload = (await response.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (payload.errors?.length || !payload.data) return null;
  return payload.data;
}

export async function getViewerLogin(): Promise<string | null> {
  const token = resolveGitHubToken();
  if (!token) return null;
  try {
    const user = await githubGet<{ login: string }>("/user");
    return user.login;
  } catch {
    return null;
  }
}

export async function listIssuesAndPrs(
  ref: RepoRef,
  options: { state: "open" | "closed" | "all"; label?: string; limit: number },
): Promise<GitHubIssueSummary[]> {
  const params = new URLSearchParams({
    state: options.state,
    per_page: String(Math.min(100, Math.max(1, options.limit))),
    sort: "updated",
    direction: "desc",
  });
  if (options.label) params.set("labels", options.label);
  return githubGet<GitHubIssueSummary[]>(`/repos/${ref.owner}/${ref.repo}/issues?${params.toString()}`);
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

interface GraphQLReviewThreadsResponse {
  repository?: {
    pullRequest?: {
      reviewThreads?: {
        nodes: Array<{
          id: string;
          isResolved: boolean;
          isOutdated: boolean;
          path: string;
          line: number | null;
          comments: {
            nodes: Array<{
              author: { login: string } | null;
              body: string;
              createdAt: string;
            }>;
          };
        }>;
      };
    };
  };
}

export async function getPrReviewThreads(ref: RepoRef, prNumber: number): Promise<ReviewThread[] | null> {
  const data = await githubGraphQL<GraphQLReviewThreadsResponse>(REVIEW_THREADS_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: prNumber,
  });

  const nodes = data?.repository?.pullRequest?.reviewThreads?.nodes;
  if (!nodes) return null;

  return nodes.map((node) => ({
    id: node.id,
    isResolved: node.isResolved,
    isOutdated: node.isOutdated,
    path: node.path,
    line: node.line,
    comments: node.comments.nodes.map((c) => ({
      author: c.author?.login ?? "unknown",
      body: c.body,
      createdAt: c.createdAt,
    })),
  }));
}

export async function getPullRequestData(ref: RepoRef, prNumber: number): Promise<{
  pr: GitHubPullRequest;
  files: GitHubFileChange[];
  reviews: GitHubReview[];
  issueComments: GitHubComment[];
  reviewComments: GitHubComment[];
  reviewThreads: ReviewThread[] | null;
  checks: GitHubCheckRun[];
}> {
  const base = `/repos/${ref.owner}/${ref.repo}`;
  const pr = await githubGet<GitHubPullRequest>(`${base}/pulls/${prNumber}`);

  const [files, reviews, issueComments, reviewComments, reviewThreads, checkSuites] = await Promise.all([
    githubGet<GitHubFileChange[]>(`${base}/pulls/${prNumber}/files?per_page=100`),
    githubGet<GitHubReview[]>(`${base}/pulls/${prNumber}/reviews?per_page=100`),
    githubGet<GitHubComment[]>(`${base}/issues/${prNumber}/comments?per_page=100`),
    githubGet<GitHubComment[]>(`${base}/pulls/${prNumber}/comments?per_page=100`),
    getPrReviewThreads(ref, prNumber).catch(() => null),
    githubGet<{ check_runs?: GitHubCheckRun[] }>(`${base}/commits/${pr.head.sha}/check-runs?per_page=100`).catch(
      () => ({ check_runs: [] }),
    ),
  ]);

  return {
    pr,
    files,
    reviews,
    issueComments,
    reviewComments,
    reviewThreads,
    checks: checkSuites.check_runs ?? [],
  };
}

export async function getFailedPrChecks(
  ref: RepoRef,
  prNumber: number,
  options: { maxLinesPerJob: number; maxCharsPerJob: number; maxJobs: number },
): Promise<{
  pr: GitHubPullRequest;
  failedActionJobs: FailedJobLogEntry[];
  otherFailedChecks: GitHubCheckRun[];
}> {
  const base = `/repos/${ref.owner}/${ref.repo}`;
  const pr = await githubGet<GitHubPullRequest>(`${base}/pulls/${prNumber}`);
  const sha = pr.head.sha;

  const [runsResp, checksResp] = await Promise.all([
    githubGet<{ workflow_runs?: GitHubWorkflowRun[] }>(`${base}/actions/runs?head_sha=${sha}&per_page=30`).catch(
      () => ({ workflow_runs: [] }),
    ),
    githubGet<{ check_runs?: GitHubCheckRun[] }>(`${base}/commits/${sha}/check-runs?per_page=100`).catch(
      () => ({ check_runs: [] }),
    ),
  ]);

  const failedRuns = (runsResp.workflow_runs ?? []).filter(
    (r) => r.conclusion && FAILED_CONCLUSIONS.has(r.conclusion),
  );

  const failedActionJobs: FailedJobLogEntry[] = [];
  const actionJobNames = new Set<string>();

  for (const run of failedRuns) {
    if (failedActionJobs.length >= options.maxJobs) break;
    const jobsResp = await githubGet<{ jobs?: GitHubWorkflowJob[] }>(
      `${base}/actions/runs/${run.id}/jobs?per_page=50`,
    ).catch(() => ({ jobs: [] }));

    for (const job of jobsResp.jobs ?? []) {
      if (failedActionJobs.length >= options.maxJobs) break;
      if (!job.conclusion || !FAILED_CONCLUSIONS.has(job.conclusion)) continue;

      actionJobNames.add(job.name);
      const failedSteps = (job.steps ?? [])
        .filter((s) => s.conclusion && FAILED_CONCLUSIONS.has(s.conclusion))
        .map((s) => `${s.number}. ${s.name} (${s.conclusion})`);

      try {
        const rawLog = await githubGetText(`${base}/actions/jobs/${job.id}/logs`);
        const excerpt = extractFailureExcerpt(rawLog, {
          maxLines: options.maxLinesPerJob,
          maxChars: options.maxCharsPerJob,
        });
        failedActionJobs.push({
          workflowName: run.name,
          jobName: job.name,
          conclusion: job.conclusion,
          htmlUrl: job.html_url,
          failedSteps,
          logExcerpt: excerpt,
        });
      } catch (err) {
        failedActionJobs.push({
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

  // External non-Actions checks (e.g. Vercel, CircleCI, Codecov) that failed
  const otherFailedChecks = (checksResp.check_runs ?? []).filter(
    (c) => c.conclusion && FAILED_CONCLUSIONS.has(c.conclusion) && !actionJobNames.has(c.name),
  );

  return { pr, failedActionJobs, otherFailedChecks };
}

export async function getIssueData(ref: RepoRef, issueNumber: number): Promise<{
  issue: GitHubIssueSummary;
  comments: GitHubComment[];
}> {
  const base = `/repos/${ref.owner}/${ref.repo}`;
  const [issue, comments] = await Promise.all([
    githubGet<GitHubIssueSummary>(`${base}/issues/${issueNumber}`),
    githubGet<GitHubComment[]>(`${base}/issues/${issueNumber}/comments?per_page=100`),
  ]);
  return { issue, comments };
}
