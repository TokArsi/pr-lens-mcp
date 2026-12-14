import { describe, expect, it } from "vitest";

import { isNoisyFile, selectDiffWithinBudget } from "../src/diff.js";
import type { GitHubFileChange } from "../src/types.js";

describe("isNoisyFile", () => {
  it("flags lockfiles, build outputs, snapshots, and binary assets", () => {
    expect(isNoisyFile("pnpm-lock.yaml")).toBe(true);
    expect(isNoisyFile("apps/web/package-lock.json")).toBe(true);
    expect(isNoisyFile("dist/index.js")).toBe(true);
    expect(isNoisyFile("src/__snapshots__/App.test.tsx.snap")).toBe(true);
    expect(isNoisyFile("public/logo.svg")).toBe(true);
  });

  it("keeps source code and config files", () => {
    expect(isNoisyFile("src/index.ts")).toBe(false);
    expect(isNoisyFile("apps/web/next.config.ts")).toBe(false);
    expect(isNoisyFile("package.json")).toBe(false);
    expect(isNoisyFile(".github/workflows/ci.yml")).toBe(false);
  });
});

describe("selectDiffWithinBudget", () => {
  const mkFile = (filename: string, patch: string): GitHubFileChange => ({
    filename,
    status: "modified",
    additions: 5,
    deletions: 2,
    changes: 7,
    patch,
  });

  it("excludes noisy files from diff output while budgeting source files", () => {
    const files = [
      mkFile("pnpm-lock.yaml", "+".repeat(5000)),
      mkFile("src/a.ts", "+const a = 1;"),
      mkFile("src/b.ts", "+const b = 2;"),
    ];

    const result = selectDiffWithinBudget(files, 1000);
    expect(result.skippedNoise.map((f) => f.filename)).toEqual(["pnpm-lock.yaml"]);
    expect(result.included.map((i) => i.file.filename)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(result.skippedBudget).toEqual([]);
  });

  it("truncates oversized patch when >= 400 chars remain and skips subsequent files", () => {
    const files = [
      mkFile("src/large.ts", "x".repeat(1200)),
      mkFile("src/next.ts", "+const next = true;"),
    ];

    const result = selectDiffWithinBudget(files, 600);
    expect(result.included).toHaveLength(1);
    expect(result.included[0]?.truncated).toBe(true);
    expect(result.included[0]?.patch).toContain("pr_lens_get_pr_file");
    expect(result.skippedBudget.map((f) => f.filename)).toEqual(["src/next.ts"]);
  });

  it("skips all diffs cleanly when budget is 0", () => {
    const files = [mkFile("src/a.ts", "+const a = 1;")];
    const result = selectDiffWithinBudget(files, 0);
    expect(result.included).toEqual([]);
    expect(result.skippedBudget).toHaveLength(1);
  });
});
