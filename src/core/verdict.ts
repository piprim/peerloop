import type { ParsedVerdict, Verdict } from "./types.ts";

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const VERDICT = /^VERDICT:\s*(APPROVED|CHANGES_REQUIRED)\s*$/;

export function parseVerdict(output: string): ParsedVerdict {
  const lines = output
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const rawLastLine = lines.at(-1) ?? "";
  const last = VERDICT.exec(rawLastLine)?.[1] as Verdict | undefined;
  if (!last) return { status: "MALFORMED", rawLastLine };
  const conflict = lines.some((l) => {
    const m = VERDICT.exec(l)?.[1];
    return m !== undefined && m !== last;
  });
  return conflict ? { status: "MALFORMED", rawLastLine } : { status: last };
}
