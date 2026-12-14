import type { GitHubFileChange } from "./types.js";

const NOISY_FILE_PATTERNS: readonly RegExp[] = [
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$/i,
  /(^|\/)(dist|build|\.next|coverage|vendor)\//i,
  /\.(min\.js|min\.css|map|snap|svg|png|jpe?g|webp|ico|woff2?|ttf|eot|pdf|lock)$/i,
  /(^|\/)__snapshots__\//i,
];

export function isNoisyFile(filename: string): boolean {
  return NOISY_FILE_PATTERNS.some((pattern) => pattern.test(filename));
}

export interface DiffBudgetResult {
  included: Array<{ file: GitHubFileChange; patch: string; truncated: boolean }>;
  skippedNoise: GitHubFileChange[];
  skippedBudget: GitHubFileChange[];
  totalCharsUsed: number;
}

/**
 * Selects high-signal file patches within a strict character budget.
 * Lockfiles, build outputs, snapshots, and binary assets are kept in the summary
 * table but excluded from raw diff output so they do not waste agent context.
 */
export function selectDiffWithinBudget(
  files: readonly GitHubFileChange[],
  maxDiffChars: number,
): DiffBudgetResult {
  const included: DiffBudgetResult["included"] = [];
  const skippedNoise: GitHubFileChange[] = [];
  const skippedBudget: GitHubFileChange[] = [];
  let remaining = Math.max(0, maxDiffChars);
  let totalCharsUsed = 0;

  for (const file of files) {
    if (isNoisyFile(file.filename)) {
      skippedNoise.push(file);
      continue;
    }

    const patch = file.patch ?? "";
    if (!patch) {
      skippedBudget.push(file);
      continue;
    }

    if (remaining <= 0) {
      skippedBudget.push(file);
      continue;
    }

    if (patch.length <= remaining) {
      included.push({ file, patch, truncated: false });
      remaining -= patch.length;
      totalCharsUsed += patch.length;
    } else if (remaining >= 400) {
      const slice = `${patch.slice(0, remaining)}\n... [truncated; use pr_lens_get_pr_file for full patch]`;
      included.push({ file, patch: slice, truncated: true });
      totalCharsUsed += remaining;
      remaining = 0;
    } else {
      skippedBudget.push(file);
    }
  }

  return { included, skippedNoise, skippedBudget, totalCharsUsed };
}
