export type Phase = "spec" | "plan-gen" | "plan" | "exec" | "code" | "commit-msg";
export const PHASES: readonly Phase[] = ["spec", "plan-gen", "plan", "exec", "code", "commit-msg"];
export type Gate = "spec" | "plan" | "code";
export type Verdict = "APPROVED" | "CHANGES_REQUIRED";
export type ParsedVerdict = { status: Verdict } | { status: "MALFORMED"; rawLastLine: string };
export type Status = "RUNNING" | "ESCALATED" | "FAILED" | "INTERRUPTED" | "DONE";
export type BuilderTask = "fix-spec" | "write-plan" | "fix-plan" | "execute-plan" | "fix-code" | "write-commit-msg";

export interface Config {
  backend: "auto" | "vendor-cli" | "pi";
  maxRounds: number;
  timeoutSeconds: number;
  manageGitExclude: boolean;
  paths: { planSuffix: string; workDir: string; commitMsgFile: string };
  builder: { backend: string; provider: string; model: string; timeoutSeconds: number; extraAllowedTools: string[] };
  critic: { backend: string; provider: string; model: string; maxSnapshotFileBytes: number; withRoborev: boolean; extraAllowedTools: string[]; useTools: boolean; instructions: string };
}
export interface State {
  specPath: string;
  planPath: string;
  phase: Phase;
  round: number;
  status: Status;
  lastReviewPath?: string;
  pid?: number; // the `run` process, recorded only while RUNNING
}
export interface CriticInput {
  phase: Gate;
  prompt: string;
  round: number;
  cwd: string;
  signal?: AbortSignal;
}
export interface CriticAdapter {
  review(input: CriticInput): Promise<string>; // resolves to raw stdout
}
export interface RoborevInput {
  since?: string; // fork-point commit SHA; absent means review uncommitted work
  cwd: string;
  signal?: AbortSignal;
}
// Runs the code gate with roborev instead of the Critic CLI.
export type RoborevReview = (input: RoborevInput) => Promise<{ verdict: Verdict; review: string }>;
export interface BuilderInput {
  task: BuilderTask;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
}
export interface BuilderAdapter {
  run(input: BuilderInput): Promise<void>;
}
export interface CriticResult {
  verdict: Verdict;
  reviewMarkdown: string;
  reviewFilePath: string;
  durationMs: number;
}

export class PeerloopError extends Error {
  exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = "PeerloopError";
    this.exitCode = exitCode;
  }
}
