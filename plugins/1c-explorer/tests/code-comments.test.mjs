import test from "node:test";
import assert from "node:assert/strict";
import { parseCodeComments, parseLines } from "../lib/code-comments.mjs";

const single = [
  "Что делает эта строка?",
  "",
  "# Code comments:",
  "",
  "## Comment",
  "File: src/CommonModules/СписанияТоваровСервер/Module.bsl",
  "Side: R",
  "Lines: 99-101",
  "Selected text:",
  "```",
  "Если ЕстьХарактеристика Или ЕстьИд_контр Тогда",
  "```",
  "Comment:",
  "проверь условие",
].join("\n");

test("разбирает один комментарий", () => {
  const [comment] = parseCodeComments(single);
  assert.equal(comment.file, "src/CommonModules/СписанияТоваровСервер/Module.bsl");
  assert.equal(comment.startLine, 99);
  assert.equal(comment.endLine, 101);
  assert.equal(comment.selectedText, "Если ЕстьХарактеристика Или ЕстьИд_контр Тогда");
  assert.equal(comment.comment, "проверь условие");
});

test("разбирает два комментария", () => {
  const two = [
    "# Code comments:",
    "",
    "## Comment",
    "File: a.bsl",
    "Side: R",
    "Lines: 5",
    "Selected text:",
    "```",
    "Процедура Тест()",
    "```",
    "Comment:",
    "первый",
    "",
    "## Comment 2",
    "File: b.bsl",
    "Side: R",
    "Lines: 7-8",
    "Selected text:",
    "```",
    "КонецПроцедуры",
    "```",
    "Comment:",
  ].join("\n");

  const comments = parseCodeComments(two);
  assert.equal(comments.length, 2);
  assert.equal(comments[1].file, "b.bsl");
  assert.equal(comments[1].comment, "");
});

test("без раздела возвращает пусто", () => {
  assert.deepEqual(parseCodeComments("просто вопрос"), []);
  assert.deepEqual(parseCodeComments(""), []);
});

test("понимает переносы CRLF", () => {
  const crlf = single.replace(/\n/g, "\r\n");
  const [comment] = parseCodeComments(crlf);
  assert.equal(comment.comment, "проверь условие");
  assert.equal(comment.startLine, 99);
});

test("строки диапазона", () => {
  assert.deepEqual(parseLines("99"), { startLine: 99, endLine: 99 });
  assert.deepEqual(parseLines("99-101"), { startLine: 99, endLine: 101 });
  assert.equal(parseLines("101-99"), null);
  assert.equal(parseLines("abc"), null);
});
