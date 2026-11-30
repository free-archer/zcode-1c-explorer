import test from "node:test";
import assert from "node:assert/strict";
import { diffLines, diffRows, lineDiff, lineMarks, quickDiffSummary } from "../lib/bsl-diff.mjs";

test("lineDiff: одна правка внутри файла", () => {
  const result = lineDiff("a\nb\nc\n", "a\nB\nc\n");
  assert.equal(result.changed, true);
  assert.equal(result.addedCount, 1);
  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.hunks[0].added, ["B"]);
});

test("lineDiff: одинаковый текст", () => {
  assert.deepEqual(lineDiff("a\nb", "a\nb"), { changed: false, hunks: [], addedCount: 0, removedCount: 0 });
});

test("diffLines: разбросанные правки не красят весь файл", () => {
  const beforeLines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const afterLines = [...beforeLines];
  afterLines[1] = "line 2 changed";
  afterLines[27] = "line 28 changed";
  const before = beforeLines.join("\n");
  const after = afterLines.join("\n");
  const result = diffLines(before, after);
  assert.equal(result.changed, true);
  assert.equal(result.addedCount, 2);
  assert.equal(result.removedCount, 2);
  assert.equal(result.hunks.length, 2, "два отдельных участка, а не один на весь файл");
});

test("lineMarks: added, modified и removedAt", () => {
  const before = ["one", "two", "three", "four"].join("\n");
  const after = ["one", "TWO", "three", "four", "five"].join("\n");
  const result = diffLines(before, after, { context: 1 });
  const marks = lineMarks(result.hunks);
  assert.deepEqual(marks.modified, [2]);
  assert.deepEqual(marks.added, [5]);
  assert.deepEqual(marks.removedAt, []);
});

test("lineMarks: удалённый блок привязан к позиции после последней выжившей строки", () => {
  const before = ["a", "b", "c", "d"].join("\n");
  const after = ["a", "d"].join("\n");
  const result = diffLines(before, after, { context: 0 });
  const marks = lineMarks(result.hunks);
  assert.equal(marks.removedAt.length, 1);
  assert.equal(marks.removedAt[0].count, 2);
});

test("lineMarks: непохожая строка отделена от изменённой похожей", () => {
  const before = [
    "Функция ТекущаяТранзакция()",
    '\tРезультат = "";',
    "",
    "\tПозиция = Кеш.ВГраница();",
    "\tЕсли Позиция >= 0 Тогда",
    "\tКонецЕсли;",
    "КонецФункции",
  ].join("\n");
  const after = [
    "Функция ТекущаяТранзакция()",
    "\t//Удалил строку",
    "\tПозиция = Кеш.ВГраница(1);",
    "\tЕсли Позиция >= 10 Тогда",
    "\tКонецЕсли;",
    "КонецФункции",
  ].join("\n");
  const marks = lineMarks(diffLines(before, after, { context: 1 }).hunks);
  assert.deepEqual(marks.modified, [3, 4]);
  assert.deepEqual(marks.added, [2]);
  assert.equal(marks.removedAt.length, 1);
  assert.equal(marks.removedAt[0].line, 2);
  assert.deepEqual(
    marks.removedAt[0].lines.map((line) => line.text.trim()).filter(Boolean),
    ['Результат = "";'],
  );
});

test("lineMarks: непохожая замена — добавлено и удалено, а не изменено", () => {
  const before = ["a", "very old line", "z"].join("\n");
  const after = ["a", "brand new content", "z"].join("\n");
  const marks = lineMarks(diffLines(before, after, { context: 1 }).hunks);
  assert.deepEqual(marks.modified, []);
  assert.deepEqual(marks.added, [2]);
  assert.equal(marks.removedAt[0].count, 1);
  assert.equal(marks.removedAt[0].lines[0].text, "very old line");
});

test("diffRows: удалённая и новая строка стоят в одном ряду", () => {
  const result = diffLines("a\nb", "a\nB");
  const rows = diffRows(result.hunks);
  const change = rows.find((row) => row.kind === "chg");
  assert.equal(change.oldText, "b");
  assert.equal(change.newText, "B");
});

test("quickDiffSummary считает добавленные и удалённые строки", () => {
  assert.deepEqual(quickDiffSummary("a\nb", "a\nb\nc"), { changed: true, added: 1, removed: 0 });
  assert.deepEqual(quickDiffSummary("a\nb", "a\nb"), { changed: false, added: 0, removed: 0 });
});

test("новый файл читается как все строки добавлены", () => {
  const result = diffLines("", "a\nb");
  assert.equal(result.addedCount, 2);
  assert.equal(result.removedCount, 0);
});
