export interface RepoRef {
  owner: string;
  repo: string;
}

export interface GitHubUser {
  login: string;
}

export interface GitHubLabel {
  name: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: "open" | "closed";
  draft?: boolean;
  html_url: string;
  user: GitHubUser | null;
  assignees: GitHubUser[];
  labels: GitHubLabel[];
  comments: number;
  created_at: string;
  updated_at: string;
  pull_request?: { url: string };
  body: string | null;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  mergeable_state?: string;
  html_url: string;
  user: GitHubUser | null;
  body: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  additions: number;
  deletions: number;
  changed_files: number;
  labels: GitHubLabel[];
  requested_reviewers: GitHubUser[];
  created_at: string;
  updated_at: string;
}

export interface GitHubFileChange {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface GitHubComment {
  id: number;
  user: GitHubUser | null;
  body: string;
  created_at: string;
  path?: string;
  line?: number | null;
}

export interface GitHubReview {
  id: number;
  user: GitHubUser | null;
  state: string;
  body: string | null;
  submitted_at: string;
}

export interface GitHubCheckRun {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
  details_url?: string;
}

export interface ReviewThreadComment {
  author: string;
  body: string;
  createdAt: string;
}

export interface ReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  comments: ReviewThreadComment[];
}

export interface GitHubWorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

export interface GitHubWorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  steps?: Array<{
    name: string;
    status: string;
    conclusion: string | null;
    number: number;
  }>;
}

export interface FailedJobLogEntry {
  workflowName: string;
  jobName: string;
  conclusion: string;
  htmlUrl: string;
  failedSteps: string[];
  logExcerpt: string | null;
  logError?: string;
}
