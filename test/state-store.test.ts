import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { readState, writeState } from "../src/core/state-store.ts";
import { PeerloopError } from "../src/core/types.ts";
import type { State } from "../src/core/types.ts";

const state: State = {
  specPath: "docs/x.md",
  planPath: "docs/x-plan.md",
  phase: "plan",
  round: 2,
  status: "ESCALATED",
  lastReviewPath: ".peerloop/reviews/plan-round-2.md",
};

function tmp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "peerloop-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withStateFile(t: TestContext, content: string): string {
  const cwd = tmp(t);
  mkdirSync(join(cwd, ".peerloop"));
  writeFileSync(join(cwd, ".peerloop/state.json"), content);
  return cwd;
}

const exits2 = (e: unknown) => e instanceof PeerloopError && e.exitCode === 2 && e.message.includes("state.json");

const rejects = (t: TestContext, content: string) =>
  assert.rejects(readState(withStateFile(t, content), DEFAULT_CONFIG), exits2);

test("returns null when there is no state file", async (t) => {
  assert.equal(await readState(tmp(t), DEFAULT_CONFIG), null);
});

test("round-trips a state", async (t) => {
  const cwd = tmp(t);
  await writeState(cwd, DEFAULT_CONFIG, state);
  assert.deepEqual(await readState(cwd, DEFAULT_CONFIG), state);
});

test("leaves no temp file behind", async (t) => {
  const cwd = tmp(t);
  await writeState(cwd, DEFAULT_CONFIG, state);
  await writeState(cwd, DEFAULT_CONFIG, { ...state, round: 3 });
  assert.deepEqual(readdirSync(join(cwd, ".peerloop")), ["state.json"]);
});

test("rejects invalid JSON with exit 2", (t) => rejects(t, "{oops"));

test("rejects a non-object with exit 2", (t) => rejects(t, "null"));

test("rejects an unreadable state file with exit 2", async (t) => {
  const cwd = tmp(t);
  mkdirSync(join(cwd, ".peerloop/state.json"), { recursive: true });
  await assert.rejects(readState(cwd, DEFAULT_CONFIG), exits2);
});

test("rejects a state with an unknown phase with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, phase: "nope" })));

test("rejects a state with an unknown status with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, status: "nope" })));

test("rejects a state with a non-integer round with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, round: 1.5 })));

test("rejects a state with a non-string specPath with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, specPath: 1 })));

test("rejects a state with a missing planPath with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, planPath: undefined })));

test("rejects a state with a non-string lastReviewPath with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, lastReviewPath: 3 })));

test("rejects a state with a non-integer pid with exit 2", (t) =>
  rejects(t, JSON.stringify({ ...state, pid: "12" })));

for (const pid of [0, -1]) {
  test(`rejects a state with a non-positive pid with exit 2: ${pid}`, (t) => rejects(t, JSON.stringify({ ...state, pid })));
}

test("round-trips a state with a pid", async (t) => {
  const cwd = tmp(t);
  await writeState(cwd, DEFAULT_CONFIG, { ...state, status: "RUNNING", pid: 1234 });
  assert.equal((await readState(cwd, DEFAULT_CONFIG))?.pid, 1234);
});

test("removes its temp file when the rename fails, and rethrows", async (t) => {
  const cwd = tmp(t);
  // A non-empty directory where state.json should be makes the rename fail.
  mkdirSync(join(cwd, ".peerloop/state.json/x"), { recursive: true });
  await assert.rejects(writeState(cwd, DEFAULT_CONFIG, state), (e: unknown) => (e as NodeJS.ErrnoException).code !== undefined);
  assert.deepEqual(readdirSync(join(cwd, ".peerloop")), ["state.json"]);
});
