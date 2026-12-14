import type { ChangeRequestDetail, FailedChecksResult, IssueDetail, TargetRef, WorkItemSummary } from "../types.js";
import {
  getGitHubChangeRequest,
  getGitHubFailedChecks,
  getGitHubIssue,
  listGitHubWork,
} from "./github.js";
import {
  getGitLabChangeRequest,
  getGitLabFailedChecks,
  getGitLabIssue,
  listGitLabWork,
} from "./gitlab.js";

export async function listWork(
  ref: TargetRef,
  options: { type: "all" | "pr" | "issue"; state: "open" | "closed" | "all"; label?: string; limit: number },
): Promise<WorkItemSummary[]> {
  return ref.provider === "gitlab" ? listGitLabWork(ref, options) : listGitHubWork(ref, options);
}

export async function getChangeRequest(ref: TargetRef, number: number): Promise<ChangeRequestDetail> {
  return ref.provider === "gitlab" ? getGitLabChangeRequest(ref, number) : getGitHubChangeRequest(ref, number);
}

export async function getFailedChecks(
  ref: TargetRef,
  number: number,
  options: { maxLinesPerJob: number; maxCharsPerJob: number; maxJobs: number },
): Promise<FailedChecksResult> {
  return ref.provider === "gitlab"
    ? getGitLabFailedChecks(ref, number, options)
    : getGitHubFailedChecks(ref, number, options);
}

export async function getIssue(ref: TargetRef, number: number): Promise<IssueDetail> {
  return ref.provider === "gitlab" ? getGitLabIssue(ref, number) : getGitHubIssue(ref, number);
}
