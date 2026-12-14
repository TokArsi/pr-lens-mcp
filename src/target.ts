import { execFileSync } from "node:child_process";

import type { ForgeProvider, TargetRef } from "./types.js";

export function normalizeHost(rawHost: string): string {
  const trimmed = rawHost.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function inferProviderFromHost(hostUrl: string): ForgeProvider {
  const hostname = new URL(normalizeHost(hostUrl)).hostname.toLowerCase();
  if (hostname === "github.com" || hostname.endsWith(".github.com")) return "github";
  // Any non-github.com host (gitlab.com, gitlab.company.com, git.corp.io, etc.) defaults to GitLab
  return "gitlab";
}

function cleanProjectPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
}

/**
 * Parses a repository reference in any of these forms:
 * - Full HTTP(S) URL: "https://gitlab.company.com/group/sub/project(.git)"
 * - SSH URL: "git@gitlab.company.com:group/sub/project.git" or "ssh://git@host/group/project.git"
 * - Short path: "owner/repo" or "group/subgroup/repo" (combined with host / provider)
 */
export function parseTarget(
  input: string,
  options: { provider?: ForgeProvider | "auto"; host?: string } = {},
): TargetRef {
  const trimmed = input.trim();
  const explicitProvider = options.provider && options.provider !== "auto" ? options.provider : undefined;

  // 1. HTTP(S) URL
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    const host = `${parsed.protocol}//${parsed.host}`;
    const projectPath = cleanProjectPath(parsed.pathname);
    if (!projectPath.includes("/")) {
      throw new Error(`Invalid repository URL "${input}". Expected at least "owner/repo" in path.`);
    }
    const provider = explicitProvider ?? inferProviderFromHost(host);
    return { provider, host, projectPath };
  }

  // 2. SCP-style SSH URL: git@host:group/sub/repo.git
  const scpMatch = /^[^@\s]+@([^:\s/]+):(.+)$/.exec(trimmed);
  if (scpMatch?.[1] && scpMatch[2]) {
    const host = normalizeHost(options.host ?? scpMatch[1]);
    const projectPath = cleanProjectPath(scpMatch[2]);
    if (!projectPath.includes("/")) {
      throw new Error(`Invalid SSH remote "${input}".`);
    }
    const provider = explicitProvider ?? inferProviderFromHost(host);
    return { provider, host, projectPath };
  }

  // 3. ssh:// URL
  if (/^ssh:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    const host = normalizeHost(options.host ?? parsed.hostname);
    const projectPath = cleanProjectPath(parsed.pathname);
    if (!projectPath.includes("/")) {
      throw new Error(`Invalid SSH URL "${input}".`);
    }
    const provider = explicitProvider ?? inferProviderFromHost(host);
    return { provider, host, projectPath };
  }

  // 4. Short path: "owner/repo" or "group/subgroup/repo"
  const projectPath = cleanProjectPath(trimmed);
  const segments = projectPath.split("/").filter(Boolean);
  if (segments.length < 2) {
    throw new Error(`Invalid repository format "${input}". Expected "owner/repo", "group/sub/repo", or full URL.`);
  }

  // Determine host & provider
  const envGitLabHost = process.env.GITLAB_HOST || process.env.GITLAB_URL;
  let host: string;
  let provider: ForgeProvider;

  if (options.host) {
    host = normalizeHost(options.host);
    provider = explicitProvider ?? inferProviderFromHost(host);
  } else if (explicitProvider === "gitlab") {
    provider = "gitlab";
    host = normalizeHost(envGitLabHost || "https://gitlab.com");
  } else if (explicitProvider === "github") {
    provider = "github";
    host = "https://github.com";
  } else if (segments.length > 2) {
    // Nested subgroups (3+ segments) are GitLab-specific
    provider = "gitlab";
    host = normalizeHost(envGitLabHost || "https://gitlab.com");
  } else if (envGitLabHost && !process.env.GITHUB_TOKEN) {
    provider = "gitlab";
    host = normalizeHost(envGitLabHost);
  } else {
    provider = "github";
    host = "https://github.com";
  }

  return { provider, host, projectPath };
}

export function detectTargetFromGit(
  cwd = process.cwd(),
  options: { provider?: ForgeProvider | "auto"; host?: string } = {},
): TargetRef | null {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!remote) return null;
    return parseTarget(remote, options);
  } catch {
    return null;
  }
}

export function resolveTarget(options: {
  repo?: string;
  provider?: ForgeProvider | "auto";
  host?: string;
  cwd?: string;
} = {}): TargetRef {
  if (options.repo) {
    return parseTarget(options.repo, { provider: options.provider, host: options.host });
  }
  const envRepo = process.env.PR_LENS_REPO;
  if (envRepo) {
    return parseTarget(envRepo, { provider: options.provider, host: options.host });
  }
  const detected = detectTargetFromGit(options.cwd, { provider: options.provider, host: options.host });
  if (detected) return detected;

  throw new Error(
    "Repository not specified and could not be detected from git remote. Pass repo='owner/repo' (or a full GitHub/GitLab URL) or set PR_LENS_REPO.",
  );
}
