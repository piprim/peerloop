import { readFileSync } from "node:fs";
import { isAbsolute, normalize, resolve } from "node:path";
import { PeerloopError } from "./types.ts";
import type { Config } from "./types.ts";

export const DEFAULT_CONFIG: Config = {
  backend: "auto",
  maxRounds: 4,
  timeoutSeconds: 600,
  manageGitExclude: true,
  paths: { planSuffix: "-plan.md", workDir: ".peerloop", commitMsgFile: "COMMIT_MSG" },
  builder: { backend: "auto", provider: "anthropic", model: "", timeoutSeconds: 3600, extraAllowedTools: [] },
  critic: { backend: "auto", provider: "google", model: "", maxSnapshotFileBytes: 65536, withRoborev: false, extraAllowedTools: [], useTools: false, instructions: "" },
};

// Keeps the Critic prompt, with a format reminder appended, far below MAX_PROMPT_BYTES.
export const MAX_INSTRUCTIONS_BYTES = 16384;

// The CLI that runs the Critic: `claude` when `critic.provider` is `anthropic`, else `agy`.
export const criticCli = (config: Config): "claude" | "agy" => (config.critic.provider === "anthropic" ? "claude" : "agy");

export interface ConfigSources {
  cwd: string;
  home: string; // user home directory
  env: Record<string, string | undefined>;
  flags: { backend?: string; maxRounds?: string }; // raw CLI strings
}

type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

// Plain objects merge recursively; arrays and scalars replace. `undefined` means "not set".
function merge(base: Obj, over: Obj): Obj {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue;
    const prev = out[key];
    out[key] = isObject(prev) && isObject(value) ? merge(prev, value) : value;
  }
  return out;
}

function readConfigFile(path: string): Obj {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new PeerloopError(`cannot load config ${path}: ${(e as Error).message}`, 2);
  }
  if (!isObject(parsed)) throw new PeerloopError(`cannot load config ${path}: not a JSON object`, 2);
  return parsed;
}

// Plain decimal digits only (no `1e3`, `0x10` or spaces); anything else becomes NaN and fails validation.
const toNumber = (v: string | undefined) => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);

// Node timers overflow above 2^31 - 1 ms.
const MAX_TIMEOUT_SECONDS = 2147483;
const BACKENDS = ["auto", "vendor-cli", "pi"];

function validate(c: Config): void {
  const check = (ok: boolean, key: string, expected: string) => {
    if (!ok) throw new PeerloopError(`invalid config: ${key} must be ${expected}`, 2);
  };
  // `?.` because a file may have replaced a whole section with a scalar or null.
  const positive: [string, unknown][] = [
    ["maxRounds", c.maxRounds],
    ["timeoutSeconds", c.timeoutSeconds],
    ["builder.timeoutSeconds", c.builder?.timeoutSeconds],
    ["critic.maxSnapshotFileBytes", c.critic?.maxSnapshotFileBytes],
  ];
  for (const [key, v] of positive) check(Number.isInteger(v) && (v as number) > 0, key, "a positive integer");
  check(c.timeoutSeconds <= MAX_TIMEOUT_SECONDS, "timeoutSeconds", `at most ${MAX_TIMEOUT_SECONDS}`);
  check(c.builder.timeoutSeconds <= MAX_TIMEOUT_SECONDS, "builder.timeoutSeconds", `at most ${MAX_TIMEOUT_SECONDS}`);
  check(typeof c.manageGitExclude === "boolean", "manageGitExclude", "a boolean");
  check(typeof c.critic?.withRoborev === "boolean", "critic.withRoborev", "a boolean");
  check(typeof c.critic?.useTools === "boolean", "critic.useTools", "a boolean");
  const instructions: unknown = c.critic?.instructions;
  check(typeof instructions === "string" && Buffer.byteLength(instructions) <= MAX_INSTRUCTIONS_BYTES, "critic.instructions", `a string of at most ${MAX_INSTRUCTIONS_BYTES} bytes`);
  check(BACKENDS.includes(c.backend), "backend", "auto, vendor-cli or pi");
  for (const role of ["builder", "critic"] as const) {
    // `agy` is kept for existing config files; for the Critic it means the same as `auto`.
    const agy = role === "critic" && c.critic.backend === "agy";
    check(agy || BACKENDS.includes(c[role].backend), `${role}.backend`, role === "critic" ? "auto, vendor-cli, pi or agy" : "auto, vendor-cli or pi");
    for (const key of ["model", "provider"] as const) check(typeof c[role][key] === "string", `${role}.${key}`, "a string");
  }
  check(["google", "anthropic"].includes(c.critic.provider), "critic.provider", "google or anthropic");
  check(!(c.critic.provider === "anthropic" && c.critic.backend === "agy"), "critic.backend", "other than agy when critic.provider is anthropic");
  for (const role of ["builder", "critic"] as const) {
    const tools: unknown = c[role]?.extraAllowedTools;
    check(Array.isArray(tools) && tools.every((t) => typeof t === "string" && t !== ""), `${role}.extraAllowedTools`, "an array of non-empty strings");
  }
  // The Critic's list is written into its prompt, as `a`, `b`: that text is what is capped.
  const listed = c.critic.extraAllowedTools.map((t) => `\`${t}\``).join(", ");
  check(Buffer.byteLength(listed) <= MAX_INSTRUCTIONS_BYTES, "critic.extraAllowedTools", `at most ${MAX_INSTRUCTIONS_BYTES} bytes once listed in the Critic prompt`);
  for (const key of ["planSuffix", "workDir", "commitMsgFile"] as const) {
    const v: unknown = c.paths?.[key];
    check(typeof v === "string" && v !== "", `paths.${key}`, "a non-empty string");
  }
  // `clean` runs `rm -rf` on these, so each must stay strictly inside cwd.
  const inside = (p: string) => normalize(p).replace(/\/+$/, "");
  const escapes = (n: string) => n === "." || n === "" || n === ".." || n.startsWith("../");
  for (const key of ["workDir", "commitMsgFile"] as const) {
    const p = c.paths[key];
    check(!isAbsolute(p) && !escapes(inside(p)), `paths.${key}`, "a relative path inside the project");
  }
  for (const key of ["workDir", "commitMsgFile"] as const) {
    const p = inside(c.paths[key]);
    check(p !== ".git" && !p.startsWith(".git/"), `paths.${key}`, "outside .git");
  }
}

export function loadConfig({ cwd, home, env: rawEnv, flags }: ConfigSources): Config {
  // An empty variable (`PEERLOOP_MAX_ROUNDS=`) counts as unset.
  const env = Object.fromEntries(Object.entries(rawEnv).map(([k, v]) => [k, v === "" ? undefined : v]));
  const layers: Obj[] = [
    readConfigFile(resolve(cwd, home, ".config/peerloop/config.json")),
    readConfigFile(resolve(cwd, ".peerloop.json")),
    {
      backend: env.PEERLOOP_BACKEND,
      maxRounds: toNumber(env.PEERLOOP_MAX_ROUNDS),
      timeoutSeconds: toNumber(env.PEERLOOP_TIMEOUT_SECONDS),
      builder: { timeoutSeconds: toNumber(env.PEERLOOP_BUILDER_TIMEOUT_SECONDS), model: env.PEERLOOP_BUILDER_MODEL },
      critic: { model: env.PEERLOOP_CRITIC_MODEL, backend: env.PEERLOOP_CRITIC_BACKEND },
    },
    { backend: flags.backend, maxRounds: toNumber(flags.maxRounds) },
  ];
  const config = layers.reduce(merge, structuredClone(DEFAULT_CONFIG) as unknown as Obj) as unknown as Config;
  validate(config);
  return config;
}

export function planPathFor(specPath: string, config: Config): string {
  return specPath.replace(/\.md$/, "") + config.paths.planSuffix;
}
