import { describe, expect, it } from "vitest";

import { normalizeHost, parseTarget } from "../src/target.js";

describe("normalizeHost", () => {
  it("adds https when missing and trims trailing slashes", () => {
    expect(normalizeHost("gitlab.company.com/")).toBe("https://gitlab.company.com");
    expect(normalizeHost("http://gitlab.local:8080///")).toBe("http://gitlab.local:8080");
  });
});

describe("parseTarget", () => {
  it("parses GitHub short paths, HTTPS URLs, and SSH remotes", () => {
    expect(parseTarget("TokArsi/pr-lens-mcp")).toEqual({
      provider: "github",
      host: "https://github.com",
      projectPath: "TokArsi/pr-lens-mcp",
    });
    expect(parseTarget("https://github.com/TokArsi/pr-lens-mcp.git")).toEqual({
      provider: "github",
      host: "https://github.com",
      projectPath: "TokArsi/pr-lens-mcp",
    });
    expect(parseTarget("git@github.com:TokArsi/pr-lens-mcp.git")).toEqual({
      provider: "github",
      host: "https://github.com",
      projectPath: "TokArsi/pr-lens-mcp",
    });
  });

  it("parses GitLab.com and arbitrary self-hosted GitLab URLs with nested subgroups", () => {
    expect(parseTarget("https://gitlab.com/gitlab-org/cli")).toEqual({
      provider: "gitlab",
      host: "https://gitlab.com",
      projectPath: "gitlab-org/cli",
    });
    expect(parseTarget("https://gitlab.corp.internal/edtech/frontend/web.git")).toEqual({
      provider: "gitlab",
      host: "https://gitlab.corp.internal",
      projectPath: "edtech/frontend/web",
    });
    expect(parseTarget("git@git.company.io:platform/sub/service.git")).toEqual({
      provider: "gitlab",
      host: "https://git.company.io",
      projectPath: "platform/sub/service",
    });
    expect(parseTarget("ssh://git@gitlab.local/team/app.git")).toEqual({
      provider: "gitlab",
      host: "https://gitlab.local",
      projectPath: "team/app",
    });
  });

  it("supports custom self-hosted host override with short repo path", () => {
    expect(parseTarget("team/web", { host: "https://gitlab.myorg.dev" })).toEqual({
      provider: "gitlab",
      host: "https://gitlab.myorg.dev",
      projectPath: "team/web",
    });
    expect(parseTarget("group/subgroup/web")).toEqual({
      provider: "gitlab",
      host: "https://gitlab.com",
      projectPath: "group/subgroup/web",
    });
  });

  it("rejects malformed repository references", () => {
    expect(() => parseTarget("just-a-name")).toThrow(/Invalid repository format/);
  });
});
