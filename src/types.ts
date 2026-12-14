export type ForgeProvider = "github" | "gitlab";

export interface TargetRef {
  provider: ForgeProvider;
  /** Base origin URL without trailing slash, e.g. "https://github.com" or "https://gitlab.company.com" */
  host: string;
  /** Repository or nested GitLab project path, e.g. "owner/repo" or "group/subgroup/project" */
  projectPath: string;
}

export interface FileDiff {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface WorkItemSummary {
  kind: "pr" | "issue";
  number: number;
  title: string;
  state: string;
  draft: boolean;
  url: string;
  author: string;
  labels: string[];
  commentsCount: number;
  updatedAt: string;
}

export interface CheckSummary {
  name: string;
  status: string;
  conclusion: string | null;
  url?: string;
}

export interface ReviewVerdict {
  reviewer: string;
  state: string;
}

export interface DiscussionComment {
  author: string;
  body: string;
  createdAt: string;
  path?: string;
  line?: number | null;
}

export interface DiscussionThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  comments: DiscussionComment[];
}

export interface ChangeRequestDetail {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged: boolean;
  url: string;
  author: string;
  body: string | null;
  sourceBranch: string;
  targetBranch: string;
  headSha: string;
  additions: number;
  deletions: number;
  changedFilesCount: number;
  labels: string[];
  updatedAt: string;
  files: FileDiff[];
  reviews: ReviewVerdict[];
  checks: CheckSummary[];
  /** Structured inline threads with resolution state (null when unavailable, e.g. unauthenticated GitHub) */
  threads: DiscussionThread[] | null;
  /** General PR/MR comments or flat fallback comments */
  generalComments: DiscussionComment[];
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

export interface FailedChecksResult {
  number: number;
  title: string;
  headSha: string;
  failedJobs: FailedJobLogEntry[];
  otherFailedChecks: CheckSummary[];
}

export interface IssueDetail {
  number: number;
  title: string;
  state: string;
  url: string;
  author: string;
  assignees: string[];
  labels: string[];
  updatedAt: string;
  body: string | null;
  comments: DiscussionComment[];
}
