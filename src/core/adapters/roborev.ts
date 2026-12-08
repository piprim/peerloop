import { criticCli } from "../config.ts";
import { PeerloopError } from "../types.ts";
import type { Config, RoborevReview, Verdict } from "../types.ts";
import { runCli } from "./vendor-cli.ts";

const OUTPUT_TAIL_CHARS = 4096;

// `--local`: no daemon, and nothing stored for roborev's agent hook to pick up.
// `--agent`: `gemini` is roborev's name for the agent that drives `agy`, `claude-code` the one that drives `claude`.
// Without it roborev picks its own agent, whatever `critic.provider` says.
// `since` is a commit SHA: the review covers the commits after it. Without it, uncommitted work is reviewed.
export function roborevArgs(since?: string, agent: "gemini" | "claude-code" = "gemini"): string[] {
  return ["review", "--local", "--wait", "--agent", agent, since === undefined ? "--dirty" : `--since=${since}`];
}

// stdout is a progress line, one JSON line carrying the verdict, then the review as Markdown.
// roborev's exit code is not a verdict: a failed review exits 0.
export function parseRoborev(stdout: string): { verdict: Verdict; review: string } {
  const lines = stdout.split(/\r?\n/);
  for (const [n, line] of lines.entries()) {
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || !Object.hasOwn(parsed, "verdict")) continue;
    const value = (parsed as { verdict: unknown }).verdict;
    if (value !== "pass" && value !== "fail") throw new PeerloopError(`roborev returned an unknown verdict: ${JSON.stringify(value)}`, 1);
    const markdown = lines.slice(n + 1).join("\n").trim();
    return { verdict: value === "pass" ? "APPROVED" : "CHANGES_REQUIRED", review: markdown || stdout.trim() };
  }
  throw new PeerloopError(`roborev printed no verdict: ${stdout.trim().slice(-OUTPUT_TAIL_CHARS)}`, 1);
}

export function createRoborevReview(config: Config): RoborevReview {
  return async ({ since, cwd, signal }) =>
    parseRoborev(await runCli("roborev", roborevArgs(since, criticCli(config) === "claude" ? "claude-code" : "gemini"), { cwd, signal, timeoutMs: config.timeoutSeconds * 1000, requireOutput: true }));
}
