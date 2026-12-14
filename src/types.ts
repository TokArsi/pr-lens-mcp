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
  name: string;
  status: string;
  conclusion: string | null;
}
