import { describe, expect, it } from "vitest";

import { formatChangeRequestBrief, formatFailedChecks, formatWorkList, paginate } from "../src/format.js";
import type { ChangeRequestDetail, TargetRef, WorkItemSummary } from "../src/types.js";

const GH_REF: TargetRef = { provider: "github", host: "https://github.com", projectPath: "acme/web" };
const GL_REF: TargetRef = { provider: "gitlab", host: "https://gitlab.corp.io", projectPath: "platform/frontend/web" };

describe("paginate", () => {
  it("returns explicit nextOffset when more items exist", () => {
    const items = [1, 2, 3, 4, 5];
    expect(paginate(items, 0, 2)).toEqual({ slice: [1, 2], nextOffset: 2, total: 5 });
    expect(paginate(items, 4, 2)).toEqual({ slice: [5], nextOffset: null, total: 5 });
    expect(paginate(items, 0, 0)).toEqual({ slice: [], nextOffset: 0, total: 5 });
  });
});

describe("formatWorkList", () => {
  const sample: WorkItemSummary[] = [
    {
      kind: "pr",
      number: 12,
      title: "Fix ISR cache headers",
      state: "open",
      draft: false,
      url: "https://gitlab.corp.io/platform/frontend/web/-/merge_requests/12",
      author: "alice",
      labels: ["perf"],
      commentsCount: 3,
      updatedAt: "2026-12-02T10:00:00Z",
    },
    {
      kind: "issue",
      number: 11,
      title: "Support dark theme",
      state: "open",
      draft: false,
      url: "https://gitlab.corp.io/platform/frontend/web/-/issues/11",
      author: "bob",
      labels: [],
      commentsCount: 1,
      updatedAt: "2026-12-01T09:00:00Z",
    },
  ];

  it("renders GitHub Pull Requests (#) and GitLab Merge Requests (!) appropriately", () => {
    const gh = formatWorkList(GH_REF, sample);
    expect(gh).toContain("## Pull Requests (1)");
    expect(gh).toContain("**#12**");

    const gl = formatWorkList(GL_REF, sample);
    expect(gl).toContain("# gitlab.corp.io/platform/frontend/web");
    expect(gl).toContain("## Merge Requests (1)");
    expect(gl).toContain("**!12**");
  });
});

describe("formatChangeRequestBrief", () => {
  const baseDetail: ChangeRequestDetail = {
    number: 42,
    title: "Add ISR caching to catalog routes",
    state: "open",
    draft: false,
    merged: false,
    url: "https://gitlab.corp.io/platform/frontend/web/-/merge_requests/42",
    author: "arsen",
    body: "Cuts SSR CPU by 5x.",
    sourceBranch: "feat/isr-cache",
    targetBranch: "main",
    headSha: "abc1234567",
    additions: 120,
    deletions: 15,
    changedFilesCount: 2,
    labels: ["performance"],
    updatedAt: "2026-12-11T10:00:00Z",
    files: [
      { filename: "pnpm-lock.yaml", status: "modified", additions: 100, deletions: 10, changes: 110, patch: "+lock" },
      { filename: "src/cache.ts", status: "modified", additions: 20, deletions: 5, changes: 25, patch: "+export const ttl = 300;" },
    ],
    reviews: [{ reviewer: "lead", state: "APPROVED" }],
    checks: [
      { name: "typecheck", status: "completed", conclusion: "success" },
      { name: "e2e", status: "completed", conclusion: "failure" },
    ],
    threads: [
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
    generalComments: [{ author: "qa", body: "Verified on stage", createdAt: "2026-12-10T12:00:00Z" }],
  };

  it("renders GitLab MR header, CI failures, noise filter, and unresolved-only threads", () => {
    const md = formatChangeRequestBrief({
      ref: GL_REF,
      detail: baseDetail,
      maxDiffChars: 5000,
      commentsLimit: 10,
      commentsOffset: 0,
      onlyUnresolved: true,
    });

    expect(md).toContain("# MR !42: Add ISR caching to catalog routes");
    expect(md).toContain("FAILED: e2e (failure)");
    expect(md).toContain("@lead: APPROVED");
    expect(md).toContain("Skipped 1 generated/lock/binary file(s): `pnpm-lock.yaml`");
    expect(md).toContain("[UNRESOLVED] `src/cache.ts:42`");
    expect(md).not.toContain("Rename variable");
    expect(md).toContain("Hid 1 resolved thread(s)");
  });
});

describe("formatFailedChecks", () => {
  it("renders failed GitLab CI job logs cleanly", () => {
    const md = formatFailedChecks({
      ref: GL_REF,
      result: {
        number: 99,
        title: "Refactor auth middleware",
        headSha: "deadbeef1234",
        failedJobs: [
          {
            workflowName: "Pipeline #501 (test)",
            jobName: "unit-tests",
            conclusion: "failed",
            htmlUrl: "https://gitlab.corp.io/platform/frontend/web/-/jobs/777",
            failedSteps: [],
            logExcerpt: "FAIL tests/auth.test.ts\nAssertionError: 401 !== 200",
          },
        ],
        otherFailedChecks: [],
      },
    });

    expect(md).toContain("# Failed CI Checks — MR !99: Refactor auth middleware");
    expect(md).toContain("Failed GitLab CI Jobs:** 1");
    expect(md).toContain("## Pipeline #501 (test) / unit-tests (failed)");
    expect(md).toContain("AssertionError: 401 !== 200");
  });
});
