import { describe, expect, it } from "vitest";

import { formatFailedChecks, formatPrBrief, formatWorkList, paginate } from "../src/format.js";
import { parseRepoString } from "../src/github.js";
import type { GitHubIssueSummary, GitHubPullRequest } from "../src/types.js";

describe("parseRepoString", () => {
  it("parses owner/repo and full GitHub URLs", () => {
    expect(parseRepoString("TokArsi/pr-lens-mcp")).toEqual({ owner: "TokArsi", repo: "pr-lens-mcp" });
    expect(parseRepoString("https://github.com/TokArsi/pr-lens-mcp.git")).toEqual({
      owner: "TokArsi",
      repo: "pr-lens-mcp",
    });
  });

  it("rejects malformed strings", () => {
    expect(() => parseRepoString("only-one-segment")).toThrow(/Invalid repository format/);
  });
});

describe("paginate", () => {
  it("returns explicit nextOffset when more items exist", () => {
    const items = [1, 2, 3, 4, 5];
    expect(paginate(items, 0, 2)).toEqual({ slice: [1, 2], nextOffset: 2, total: 5 });
    expect(paginate(items, 4, 2)).toEqual({ slice: [5], nextOffset: null, total: 5 });
    expect(paginate(items, 0, 0)).toEqual({ slice: [], nextOffset: 0, total: 5 });
  });
});

describe("formatWorkList", () => {
  const sample: GitHubIssueSummary[] = [
    {
      number: 12,
      title: "Fix ISR cache headers",
      state: "open",
      draft: false,
      html_url: "https://github.com/acme/web/pull/12",
      user: { login: "alice" },
      assignees: [],
      labels: [{ name: "perf" }],
      comments: 3,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-02T10:00:00Z",
      pull_request: { url: "https://api.github.com/repos/acme/web/pulls/12" },
      body: null,
    },
    {
      number: 11,
      title: "Support dark theme",
      state: "open",
      html_url: "https://github.com/acme/web/issues/11",
      user: { login: "bob" },
      assignees: [],
      labels: [],
      comments: 1,
      created_at: "2026-12-01T08:00:00Z",
      updated_at: "2026-12-01T09:00:00Z",
      body: null,
    },
  ];

  it("groups PRs and issues cleanly and filters by type", () => {
    const all = formatWorkList({ owner: "acme", repo: "web" }, sample, "all");
    expect(all).toContain("## Pull Requests (1)");
    expect(all).toContain("## Issues (1)");

    const prsOnly = formatWorkList({ owner: "acme", repo: "web" }, sample, "pr");
    expect(prsOnly).toContain("#12");
    expect(prsOnly).not.toContain("#11");
  });
});

describe("formatPrBrief", () => {
  const pr: GitHubPullRequest = {
    number: 42,
    title: "Add ISR caching to catalog routes",
    state: "open",
    draft: false,
    merged: false,
    html_url: "https://github.com/acme/web/pull/42",
    user: { login: "arsen" },
    body: "Cuts SSR CPU by 5x.",
    head: { ref: "feat/isr-cache", sha: "abc123" },
    base: { ref: "main" },
    additions: 120,
    deletions: 15,
    changed_files: 2,
    labels: [{ name: "performance" }],
    requested_reviewers: [],
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-11T10:00:00Z",
  };

  it("renders CI failures, latest review state, noise notice, and comment pagination hint", () => {
    const md = formatPrBrief({
      ref: { owner: "acme", repo: "web" },
      pr,
      files: [
        { filename: "pnpm-lock.yaml", status: "modified", additions: 100, deletions: 10, changes: 110, patch: "+lock" },
        { filename: "src/cache.ts", status: "modified", additions: 20, deletions: 5, changes: 25, patch: "+export const ttl = 300;" },
      ],
      reviews: [{ id: 1, user: { login: "lead" }, state: "APPROVED", body: null, submitted_at: "2026-12-11T09:00:00Z" }],
      issueComments: [
        { id: 1, user: { login: "qa" }, body: "First comment", created_at: "2026-12-10T12:00:00Z" },
        { id: 2, user: { login: "qa" }, body: "Second comment", created_at: "2026-12-10T13:00:00Z" },
      ],
      reviewComments: [],
      checks: [
        { name: "typecheck", status: "completed", conclusion: "success" },
        { name: "e2e", status: "completed", conclusion: "failure" },
      ],
      maxDiffChars: 5000,
      commentsLimit: 1,
      commentsOffset: 0,
    });

    expect(md).toContain("FAILED: e2e (failure)");
    expect(md).toContain("@lead: APPROVED");
    expect(md).toContain("Skipped 1 generated/lock/binary file(s): `pnpm-lock.yaml`");
    expect(md).toContain("export const ttl = 300;");
    expect(md).toContain("comments_offset=1");
  });

  it("filters to unresolved review threads when GraphQL threads are provided", () => {
    const md = formatPrBrief({
      ref: { owner: "acme", repo: "web" },
      pr,
      files: [],
      reviews: [],
      issueComments: [{ id: 1, user: { login: "bot" }, body: "Deploy preview ready", created_at: "2026-12-10T12:00:00Z" }],
      reviewComments: [],
      reviewThreads: [
        {
          id: "t1",
          isResolved: true,
          isOutdated: true,
          path: "src/old.ts",
          line: 10,
          comments: [{ author: "lead", body: "Rename variable", createdAt: "2026-12-10T10:00:00Z" }],
        },
        {
          id: "t2",
          isResolved: false,
          isOutdated: false,
          path: "src/cache.ts",
          line: 42,
          comments: [{ author: "lead", body: "Add cache-control header", createdAt: "2026-12-10T11:00:00Z" }],
        },
      ],
      checks: [],
      maxDiffChars: 2000,
      commentsLimit: 10,
      commentsOffset: 0,
      onlyUnresolved: true,
    });

    expect(md).toContain("1 unresolved, 1 resolved");
    expect(md).toContain("[UNRESOLVED] `src/cache.ts:42`");
    expect(md).toContain("Add cache-control header");
    expect(md).not.toContain("Rename variable");
    expect(md).toContain("Hid 1 resolved thread(s)");
  });
});

describe("formatFailedChecks", () => {
  const pr: GitHubPullRequest = {
    number: 99,
    title: "Refactor auth middleware",
    state: "open",
    draft: false,
    merged: false,
    html_url: "https://github.com/acme/web/pull/99",
    user: { login: "arsen" },
    body: null,
    head: { ref: "fix/auth", sha: "deadbeef123456" },
    base: { ref: "main" },
    additions: 10,
    deletions: 4,
    changed_files: 1,
    labels: [],
    requested_reviewers: [],
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-11T10:00:00Z",
  };

  it("renders failed Actions job logs and external check links", () => {
    const md = formatFailedChecks({
      ref: { owner: "acme", repo: "web" },
      pr,
      failedActionJobs: [
        {
          workflowName: "CI",
          jobName: "verify (22)",
          conclusion: "failure",
          htmlUrl: "https://github.com/acme/web/actions/runs/1/job/2",
          failedSteps: ["4. Run tests (failure)"],
          logExcerpt: "FAIL tests/auth.test.ts\nAssertionError: 401 !== 200",
        },
      ],
      otherFailedChecks: [
        {
          name: "Vercel Preview",
          status: "completed",
          conclusion: "failure",
          details_url: "https://vercel.com/acme/deployments/123",
        },
      ],
    });

    expect(md).toContain("## CI / verify (22) (failure)");
    expect(md).toContain("4. Run tests (failure)");
    expect(md).toContain("AssertionError: 401 !== 200");
    expect(md).toContain("**Vercel Preview** (failure)");
  });
});
