// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const GH_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;
const ERROR_SIGNAL_PATTERN = /(##\[error\]|\b(FAIL|ERROR|ERR!|Exception|AssertionError|TypeError|SyntaxError|Command failed|Process completed with exit code [1-9])\b)/i;

/**
 * Cleans ANSI color codes and GitHub Actions timestamps from raw job logs.
 */
export function cleanActionLogLine(line: string): string {
  return line
    .replace(ANSI_PATTERN, "")
    .replace(GH_TIMESTAMP_PATTERN, "")
    .replace(/\r$/, "");
}

/**
 * Extracts a compact, high-signal error excerpt from a raw GitHub Actions job log.
 * If explicit error lines appear earlier in a huge log, centers around the last error cluster
 * plus the final lines; otherwise returns the clean tail within maxLines & maxChars.
 */
export function extractFailureExcerpt(
  rawLog: string,
  options: { maxLines?: number; maxChars?: number } = {},
): string {
  const maxLines = Math.max(10, options.maxLines ?? 120);
  const maxChars = Math.max(500, options.maxChars ?? 8000);

  const cleaned = rawLog
    .split("\n")
    .map(cleanActionLogLine)
    .filter((line) => !line.startsWith("##[group]") && !line.startsWith("##[endgroup]"));

  if (cleaned.length === 0) return "_Empty log output._";

  let selected: string[];
  if (cleaned.length <= maxLines) {
    selected = cleaned;
  } else {
    // Check if there are clear error lines earlier than the final tail
    const tailStart = cleaned.length - maxLines;
    let lastErrorIdx = -1;
    for (let i = cleaned.length - 1; i >= 0; i--) {
      if (ERROR_SIGNAL_PATTERN.test(cleaned[i] ?? "")) {
        lastErrorIdx = i;
        break;
      }
    }

    if (lastErrorIdx >= 0 && lastErrorIdx < tailStart) {
      const errorBudget = Math.floor(maxLines * 0.65);
      const tailBudget = maxLines - errorBudget;
      const errStart = Math.max(0, lastErrorIdx - Math.floor(errorBudget * 0.7));
      const errEnd = Math.min(cleaned.length, errStart + errorBudget);
      const tailSlice = cleaned.slice(cleaned.length - tailBudget);
      selected = [
        `... [${errStart} earlier lines omitted] ...`,
        ...cleaned.slice(errStart, errEnd),
        `... [${cleaned.length - tailBudget - errEnd} intermediate lines omitted] ...`,
        ...tailSlice,
      ];
    } else {
      selected = [
        `... [${tailStart} earlier lines omitted] ...`,
        ...cleaned.slice(tailStart),
      ];
    }
  }

  let joined = selected.join("\n").trim();
  if (joined.length > maxChars) {
    joined = `... [truncated to last ${maxChars} chars] ...\n${joined.slice(-maxChars)}`;
  }
  return joined;
}
