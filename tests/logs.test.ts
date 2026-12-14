import { describe, expect, it } from "vitest";

import { cleanActionLogLine, extractFailureExcerpt } from "../src/logs.js";

describe("cleanActionLogLine", () => {
  it("strips GitHub Actions UTC timestamps and ANSI escape sequences", () => {
    const raw = "2026-12-14T21:13:45.1234567Z \x1b[31mFAIL\x1b[0m src/cache.test.ts\r";
    expect(cleanActionLogLine(raw)).toBe("FAIL src/cache.test.ts");
  });
});

describe("extractFailureExcerpt", () => {
  it("removes group markers and returns concise output for short logs", () => {
    const raw = [
      "2026-12-14T21:00:00.000Z ##[group]Run npm test",
      "2026-12-14T21:00:01.000Z running vitest...",
      "2026-12-14T21:00:02.000Z ##[error]Process completed with exit code 1.",
      "2026-12-14T21:00:03.000Z ##[endgroup]",
    ].join("\n");

    const excerpt = extractFailureExcerpt(raw, { maxLines: 50, maxChars: 2000 });
    expect(excerpt).not.toContain("##[group]");
    expect(excerpt).toContain("running vitest...");
    expect(excerpt).toContain("##[error]Process completed with exit code 1.");
  });

  it("centers around earlier error cluster plus tail when log exceeds maxLines", () => {
    const lines: string[] = [];
    for (let i = 0; i < 40; i++) lines.push(`setup line ${i}`);
    lines.push("AssertionError: expected 914 to equal 148");
    for (let i = 0; i < 120; i++) lines.push(`cleanup teardown line ${i}`);

    const excerpt = extractFailureExcerpt(lines.join("\n"), { maxLines: 20, maxChars: 4000 });
    expect(excerpt).toContain("AssertionError: expected 914 to equal 148");
    expect(excerpt).toContain("cleanup teardown line 119");
    expect(excerpt).toContain("omitted");
  });

  it("enforces maxChars hard ceiling", () => {
    const raw = Array.from({ length: 30 }, (_, i) => `line-${i}: ${"x".repeat(80)}`).join("\n");
    const excerpt = extractFailureExcerpt(raw, { maxLines: 30, maxChars: 600 });
    expect(excerpt).toContain("truncated to last 600 chars");
  });
});
