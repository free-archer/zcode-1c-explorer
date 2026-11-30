import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearViewState, readViewState, sanitizeViewState, writeViewState } from "../lib/view-state.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-view-"));
const previous = process.env.ZCODE_PLUGIN_DATA;
process.env.ZCODE_PLUGIN_DATA = dir;

test("сохранение и чтение вида по корню", () => {
  const root = "/project/a";
  const saved = writeViewState(root, {
    openPath: "CommonModules/X/Module.bsl",
    expanded: ["CommonModules", "CommonModules/X"],
    cursor: { line: 12, ch: 3 },
    scrollTop: 240,
    outlineVisible: true,
    outlineShare: 0.5,
    dirty: { path: "CommonModules/X/Module.bsl", text: "новый текст", baseHash: "abc" },
  });
  assert.equal(saved.cursor.line, 12);
  const read = readViewState(root);
  assert.equal(read.openPath, "CommonModules/X/Module.bsl");
  assert.deepEqual(read.expanded, ["CommonModules", "CommonModules/X"]);
  assert.equal(read.dirty.text, "новый текст");
  assert.equal(read.dirty.baseHash, "abc");
});

test("разные корни не смешиваются", () => {
  writeViewState("/project/a", { openPath: "A.bsl" });
  writeViewState("/project/b", { openPath: "B.bsl" });
  assert.equal(readViewState("/project/a").openPath, "A.bsl");
  assert.equal(readViewState("/project/b").openPath, "B.bsl");
});

test("sanitize отбрасывает мусор и ограничивает долю", () => {
  const state = sanitizeViewState({
    expanded: ["a", "a", "", "../x", "b"],
    cursor: { line: -5, ch: -1 },
    outlineShare: 5,
    outlineVisible: "нет",
    dirty: { path: 5, text: 5 },
  }, "/r");
  assert.deepEqual(state.expanded, ["a", "b"]);
  assert.deepEqual(state.cursor, { line: 1, ch: 0 });
  assert.equal(state.outlineShare, 0.7);
  assert.equal(state.outlineVisible, true);
  assert.equal(state.dirty, null);
});

test("очистка вида", () => {
  writeViewState("/project/clear", { openPath: "X.bsl" });
  clearViewState("/project/clear");
  assert.equal(readViewState("/project/clear"), null);
});

test.after(() => {
  if (previous === undefined) delete process.env.ZCODE_PLUGIN_DATA;
  else process.env.ZCODE_PLUGIN_DATA = previous;
  fs.rmSync(dir, { recursive: true, force: true });
});
