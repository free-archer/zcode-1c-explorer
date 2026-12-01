import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readActiveScopes, writeState, clearScopes, statePath, SCOPE_TTL_MS } from "../lib/scope-store.mjs";

function withTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zce-test-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try {
    run(dir);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("свежая область возвращается", () => {
  withTempDir(() => {
    writeState("/w1", [{ file: "/tmp/a.bsl", display: "a.bsl", startLine: 1, endLine: 2 }]);
    assert.equal(readActiveScopes("/w1").length, 1);
  });
});

test("просроченная область не возвращается", () => {
  withTempDir((dir) => {
    writeState("/w2", [{ file: "/tmp/a.bsl", display: "a.bsl", startLine: 1, endLine: 2 }]);
    const file = statePath("/w2");
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    state.updatedAt = new Date(Date.now() - SCOPE_TTL_MS - 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(state));
    assert.equal(readActiveScopes("/w2").length, 0);
  });
});

test("без файла состояния область пуста", () => {
  withTempDir(() => {
    assert.deepEqual(readActiveScopes("/missing-workspace"), []);
  });
});

test("clearScopes снимает область и возвращает снятое", () => {
  withTempDir(() => {
    const scope = { file: "/tmp/a.bsl", display: "a.bsl", startLine: 1, endLine: 2 };
    writeState("/w3", [scope]);
    assert.deepEqual(clearScopes("/w3"), [scope]);
    assert.deepEqual(readActiveScopes("/w3"), []);
    assert.deepEqual(clearScopes("/w3"), []);
  });
});
