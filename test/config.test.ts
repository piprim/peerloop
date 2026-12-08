import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_CONFIG, MAX_INSTRUCTIONS_BYTES, criticCli, loadConfig, planPathFor, type ConfigSources } from "../src/core/config.ts";
import { PeerloopError } from "../src/core/types.ts";

function setup(t: TestContext, files: { project?: unknown; global?: unknown } = {}): ConfigSources {
  const root = mkdtempSync(join(tmpdir(), "peerloop-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src: ConfigSources = { cwd: join(root, "cwd"), home: join(root, "home"), env: {}, flags: {} };
  mkdirSync(src.cwd);
  mkdirSync(src.home);
  const write = (path: string, value: unknown) => {
    if (value === undefined) return;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  };
  write(join(src.cwd, ".peerloop.json"), files.project);
  write(join(src.home, ".config/peerloop/config.json"), files.global);
  return src;
}

const exits2 = (pattern: RegExp) => (e: unknown) =>
  e instanceof PeerloopError && e.exitCode === 2 && pattern.test(e.message);

test("defaults when nothing is set", (t) => {
  const config = loadConfig(setup(t));
  assert.deepEqual(config, DEFAULT_CONFIG);
  assert.notEqual(config, DEFAULT_CONFIG);
  assert.notEqual(config.builder.extraAllowedTools, DEFAULT_CONFIG.builder.extraAllowedTools);
  assert.equal(config.maxRounds, 4);
  assert.equal(config.timeoutSeconds, 600);
  assert.equal(config.builder.timeoutSeconds, 3600);
  assert.deepEqual(config.builder.extraAllowedTools, []);
  assert.equal(config.critic.maxSnapshotFileBytes, 65536);
  assert.deepEqual(config.paths, { planSuffix: "-plan.md", workDir: ".peerloop", commitMsgFile: "COMMIT_MSG" });
  assert.equal(config.backend, "auto");
  assert.equal(config.manageGitExclude, true);
});

test("global config overrides defaults", (t) => {
  assert.equal(loadConfig(setup(t, { global: { maxRounds: 6 } })).maxRounds, 6);
});

test("project config overrides global", (t) => {
  assert.equal(loadConfig(setup(t, { global: { maxRounds: 6 }, project: { maxRounds: 2 } })).maxRounds, 2);
});

test("nested keys merge instead of replacing", (t) => {
  const config = loadConfig(setup(t, { project: { critic: { model: "pro" } } }));
  assert.equal(config.critic.model, "pro");
  assert.equal(config.critic.maxSnapshotFileBytes, 65536);
});

test("env overrides files", (t) => {
  const env = {
    PEERLOOP_MAX_ROUNDS: "7",
    PEERLOOP_BACKEND: "vendor-cli",
    PEERLOOP_TIMEOUT_SECONDS: "11",
    PEERLOOP_BUILDER_TIMEOUT_SECONDS: "12",
    PEERLOOP_BUILDER_MODEL: "opus",
    PEERLOOP_CRITIC_MODEL: "pro",
  };
  const config = loadConfig({ ...setup(t, { project: { maxRounds: 2 } }), env });
  assert.equal(config.maxRounds, 7);
  assert.equal(config.backend, "vendor-cli");
  assert.equal(config.timeoutSeconds, 11);
  assert.equal(config.builder.timeoutSeconds, 12);
  assert.equal(config.builder.model, "opus");
  assert.equal(config.critic.model, "pro");
});

test("an empty PEERLOOP_* variable counts as unset", (t) => {
  const env = {
    PEERLOOP_MAX_ROUNDS: "",
    PEERLOOP_BACKEND: "",
    PEERLOOP_TIMEOUT_SECONDS: "",
    PEERLOOP_BUILDER_TIMEOUT_SECONDS: "",
    PEERLOOP_BUILDER_MODEL: "",
    PEERLOOP_CRITIC_MODEL: "",
  };
  assert.deepEqual(loadConfig({ ...setup(t, { project: { maxRounds: 2 } }), env }), { ...DEFAULT_CONFIG, maxRounds: 2 });
});

test("flags override env", (t) => {
  const src = { ...setup(t), env: { PEERLOOP_MAX_ROUNDS: "7", PEERLOOP_BACKEND: "pi" } };
  const config = loadConfig({ ...src, flags: { maxRounds: "3", backend: "vendor-cli" } });
  assert.equal(config.maxRounds, 3);
  assert.equal(config.backend, "vendor-cli");
});

test("invalid JSON exits 2", (t) => {
  assert.throws(() => loadConfig(setup(t, { project: "{nope" })), exits2(/\.peerloop\.json/));
});

test("a config file that is not a JSON object exits 2", (t) => {
  assert.throws(() => loadConfig(setup(t, { project: "null" })), exits2(/\.peerloop\.json/));
});

for (const value of ["0", "-1", "abc", "1.5"]) {
  test(`non-positive or non-integer maxRounds exits 2: ${value}`, (t) => {
    const src = { ...setup(t), flags: { maxRounds: value } };
    assert.throws(() => loadConfig(src), exits2(/maxRounds/));
  });
}

test("unknown backend exits 2", (t) => {
  const src = { ...setup(t), flags: { backend: "foo" } };
  assert.throws(() => loadConfig(src), exits2(/backend/));
});

const badFileValues: [unknown, RegExp][] = [
  [{ maxRounds: 0 }, /maxRounds/],
  [{ maxRounds: "3" }, /maxRounds/],
  [{ backend: "foo" }, /backend/],
  [{ timeoutSeconds: 0 }, /timeoutSeconds/],
  [{ builder: { timeoutSeconds: 1.5 } }, /builder\.timeoutSeconds/],
  [{ critic: { maxSnapshotFileBytes: -1 } }, /critic\.maxSnapshotFileBytes/],
  [{ builder: { extraAllowedTools: "x" } }, /builder\.extraAllowedTools/],
  [{ builder: { extraAllowedTools: [1] } }, /builder\.extraAllowedTools/],
  [{ paths: { planSuffix: "" } }, /paths\.planSuffix/],
  [{ paths: { workDir: 1 } }, /paths\.workDir/],
  [{ paths: { commitMsgFile: "" } }, /paths\.commitMsgFile/],
  [{ paths: null }, /paths\./],
];
for (const [project, key] of badFileValues) {
  test(`invalid values in a config file exit 2: ${JSON.stringify(project)}`, (t) => {
    assert.throws(() => loadConfig(setup(t, { project })), exits2(key));
  });
}

const planPaths: [string, string, string][] = [
  ["replaces the .md extension", "docs/x.md", "docs/x-plan.md"],
  ["keeps spaces", "my docs/a spec.md", "my docs/a spec-plan.md"],
  ["appends when there is no .md extension", "SPEC", "SPEC-plan.md"],
];
for (const [name, spec, plan] of planPaths) {
  test(`planPathFor ${name}`, () => assert.equal(planPathFor(spec, DEFAULT_CONFIG), plan));
}

const rejectedPaths: [string, string][] = [
  ["workDir", "."], ["workDir", ".."], ["workDir", "../x"], ["workDir", "/abs"], ["workDir", ".git"], ["workDir", ".git/x"],
  ["commitMsgFile", "."], ["commitMsgFile", "../x"], ["commitMsgFile", "/abs"], ["commitMsgFile", ".git/config"], ["commitMsgFile", ".git"],
];
for (const [key, value] of rejectedPaths) {
  test(`paths.${key} ${JSON.stringify(value)} exits 2`, (t) => {
    assert.throws(() => loadConfig(setup(t, { project: { paths: { [key]: value } } })), exits2(new RegExp(`paths\\.${key}`)));
  });
}

test("a nested relative work dir is accepted", (t) => {
  assert.equal(loadConfig(setup(t, { project: { paths: { workDir: "tmp/peerloop" } } })).paths.workDir, "tmp/peerloop");
});

for (const value of ["1e3", "0x10", " 5 ", "+5"]) {
  test(`a numeric flag that is not plain decimal digits exits 2: ${JSON.stringify(value)}`, (t) => {
    assert.throws(() => loadConfig({ ...setup(t), flags: { maxRounds: value } }), exits2(/maxRounds/));
  });
  test(`a numeric env variable that is not plain decimal digits exits 2: ${JSON.stringify(value)}`, (t) => {
    assert.throws(() => loadConfig({ ...setup(t), env: { PEERLOOP_TIMEOUT_SECONDS: value } }), exits2(/timeoutSeconds/));
  });
}

const badKeyValues: [unknown, RegExp][] = [
  [{ manageGitExclude: "no" }, /manageGitExclude/],
  [{ builder: { model: 1 } }, /builder\.model/],
  [{ critic: { model: null } }, /critic\.model/],
  [{ builder: { provider: 1 } }, /builder\.provider/],
  [{ critic: { provider: false } }, /critic\.provider/],
  [{ critic: { provider: "antropic" } }, /critic\.provider/],
  [{ critic: { useTools: "true" } }, /critic\.useTools/],
  [{ critic: { instructions: null } }, /critic\.instructions/],
  [{ critic: { instructions: 1 } }, /critic\.instructions/],
  [{ critic: { extraAllowedTools: "Skill" } }, /critic\.extraAllowedTools/],
  [{ critic: { extraAllowedTools: [""] } }, /critic\.extraAllowedTools/],
  [{ critic: { provider: "anthropic", backend: "agy" } }, /critic\.backend/],
  [{ builder: { backend: "foo" } }, /builder\.backend/],
  [{ critic: { backend: 1 } }, /critic\.backend/],
  [{ timeoutSeconds: 2147484 }, /timeoutSeconds/],
  [{ builder: { timeoutSeconds: 2147484 } }, /builder\.timeoutSeconds/],
];
for (const [project, key] of badKeyValues) {
  test(`invalid values in a config file exit 2: ${JSON.stringify(project)}`, (t) => {
    assert.throws(() => loadConfig(setup(t, { project })), exits2(key));
  });
}

test("the largest timer-safe timeouts are accepted", (t) => {
  const config = loadConfig(setup(t, { project: { timeoutSeconds: 2147483, builder: { timeoutSeconds: 2147483 } } }));
  assert.equal(config.timeoutSeconds, 2147483);
  assert.equal(config.builder.timeoutSeconds, 2147483);
});

test("critic.provider accepts anthropic", (t) => {
  assert.equal(loadConfig(setup(t, { project: { critic: { provider: "anthropic" } } })).critic.provider, "anthropic");
});

test("the new critic keys default to off", (t) => {
  const { critic } = loadConfig(setup(t));
  assert.equal(critic.useTools, false);
  assert.equal(critic.instructions, "");
});

test("critic.instructions accepts exactly the byte limit", (t) => {
  const text = "a".repeat(MAX_INSTRUCTIONS_BYTES);
  assert.equal(loadConfig(setup(t, { project: { critic: { instructions: text } } })).critic.instructions, text);
});

test("critic.instructions over the byte limit exits 2", (t) => {
  const over = (instructions: string) => () => loadConfig(setup(t, { project: { critic: { instructions } } }));
  assert.throws(over("a".repeat(MAX_INSTRUCTIONS_BYTES + 1)), exits2(/critic\.instructions/));
  // 16386 bytes, though its .length (8193) is under the limit.
  assert.throws(over("é".repeat(MAX_INSTRUCTIONS_BYTES / 2 + 1)), exits2(/critic\.instructions/));
});

test("critic.extraAllowedTools is capped in total bytes", (t) => {
  const load = (extraAllowedTools: string[]) => () => loadConfig(setup(t, { project: { critic: { extraAllowedTools } } }));
  // Listed in the prompt as `a`, `b`: two backticks per entry and ", " between entries count.
  assert.doesNotThrow(load(["a".repeat(MAX_INSTRUCTIONS_BYTES - 2)]));
  assert.throws(load(["a".repeat(MAX_INSTRUCTIONS_BYTES - 1)]), exits2(/critic\.extraAllowedTools/));
  assert.throws(load(Array.from({ length: MAX_INSTRUCTIONS_BYTES / 4 }, () => "a")), exits2(/critic\.extraAllowedTools/));
});

test("the project file replaces the user file's critic.instructions", (t) => {
  const config = loadConfig(setup(t, { global: { critic: { instructions: "from user" } }, project: { critic: { instructions: "from project" } } }));
  assert.equal(config.critic.instructions, "from project");
});

test("criticCli follows critic.provider", () => {
  assert.equal(criticCli(DEFAULT_CONFIG), "agy");
  assert.equal(criticCli({ ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, provider: "anthropic" } }), "claude");
});

test("only critic.backend accepts agy", (t) => {
  assert.equal(loadConfig(setup(t, { project: { critic: { backend: "agy" } } })).critic.backend, "agy");
  assert.equal(loadConfig({ ...setup(t), env: { PEERLOOP_CRITIC_BACKEND: "agy" } }).critic.backend, "agy");
  assert.throws(() => loadConfig(setup(t, { project: { builder: { backend: "agy" } } })), exits2(/builder\.backend/));
  assert.throws(() => loadConfig(setup(t, { project: { backend: "agy" } })), exits2(/backend/));
});

test("per-role backends accept auto, vendor-cli and pi", (t) => {
  const config = loadConfig(setup(t, { project: { builder: { backend: "pi" }, critic: { backend: "vendor-cli" } } }));
  assert.equal(config.builder.backend, "pi");
  assert.equal(config.critic.backend, "vendor-cli");
});

test("critic.withRoborev defaults to false and accepts a boolean", (t) => {
  assert.equal(loadConfig(setup(t)).critic.withRoborev, false);
  assert.equal(loadConfig(setup(t, { project: { critic: { withRoborev: true } } })).critic.withRoborev, true);
});

test("critic.withRoborev must be a boolean", (t) => {
  assert.throws(() => loadConfig(setup(t, { project: { critic: { withRoborev: "yes" } } })), exits2(/critic\.withRoborev/));
});
