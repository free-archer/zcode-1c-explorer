import test from "node:test";
import assert from "node:assert/strict";
import {
  changedRegion,
  findOccurrences,
  isInside,
  shiftScope,
  countLines,
} from "../lib/range-guard.mjs";

const scope = { startLine: 3, endLine: 5 };

test("находит вхождения с номерами строк", () => {
  const content = "a\nb\nc\nd\nc\n";
  const found = findOccurrences(content, "c");
  assert.equal(found.length, 2);
  assert.deepEqual(found.map((item) => [item.startLine, item.endLine]), [[3, 3], [5, 5]]);
});

test("многострочное вхождение", () => {
  const content = "a\nb\nc\nd\ne";
  const [found] = findOccurrences(content, "b\nc\nd");
  assert.equal(found.startLine, 2);
  assert.equal(found.endLine, 4);
});

test("проверка попадания в область", () => {
  assert.equal(isInside(scope, 3, 3), true);
  assert.equal(isInside(scope, 3, 5), true);
  assert.equal(isInside(scope, 2, 3), false);
  assert.equal(isInside(scope, 5, 6), false);
});

test("изменённый участок при перезаписи файла", () => {
  const before = "1\n2\n3\n4\n5";
  const after = "1\n2\n3 изменено\n4\n5";
  assert.deepEqual(changedRegion(before, after), { startLine: 3, endLine: 3 });
});

test("вставка строк без удаления", () => {
  const before = "1\n2\n3";
  const after = "1\n2\nновая\n3";
  const region = changedRegion(before, after);
  assert.equal(region.startLine, 3);
  assert.equal(region.endLine, 3);
});

test("сдвиг области при правке внутри и выше", () => {
  const inside = shiftScope(scope, 4, 4, 2);
  assert.deepEqual([inside.startLine, inside.endLine], [3, 7]);
  const above = shiftScope(scope, 1, 1, 1);
  assert.deepEqual([above.startLine, above.endLine], [4, 6]);
  const outside = shiftScope(scope, 8, 9, 3);
  assert.deepEqual([outside.startLine, outside.endLine], [3, 5]);
});

test("число строк", () => {
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines("a\r\nb"), 2);
  assert.equal(countLines(""), 1);
});
