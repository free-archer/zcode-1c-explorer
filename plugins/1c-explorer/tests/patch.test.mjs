import test from "node:test";
import assert from "node:assert/strict";
import { hunkRange, parseHunks, patchDelta, patchTextOf } from "../lib/patch.mjs";

const patch = [
  "--- a/Module.bsl",
  "+++ b/Module.bsl",
  "@@ -98,2 +98,3 @@",
  "-\tСтандартнаяОбработка = Ложь;",
  "+\tСтандартнаяОбработка = Ложь;",
  "+\t// комментарий",
  "@@ -200,1 +201,1 @@",
  "-\tВозврат;",
  "+\tВозврат; // ok",
].join("\n");

test("находит текст патча в разных полях", () => {
  assert.equal(patchTextOf({ patch }), patch);
  assert.equal(patchTextOf({ input: patch }), patch);
  assert.equal(patchTextOf({ command: "ls" }), null);
});

test("разбирает участки и дельту", () => {
  const hunks = parseHunks(patch);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0], { oldStart: 98, oldCount: 2, newCount: 3 });
  assert.deepEqual(hunkRange(hunks[0]), { startLine: 98, endLine: 99 });
  assert.equal(patchDelta(hunks), 1 + 0);
});

test("участок без старых строк привязывается к строке вставки", () => {
  const hunks = parseHunks("@@ -5,0 +6,2 @@");
  assert.deepEqual(hunkRange(hunks[0]), { startLine: 5, endLine: 5 });
});
