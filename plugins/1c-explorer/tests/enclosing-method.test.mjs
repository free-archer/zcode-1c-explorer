import test from "node:test";
import assert from "node:assert/strict";
import { findEnclosingMethod } from "../lib/bsl-method.mjs";

const moduleText = [
  "#Область СлужебныеПроцедурыИФункции", // 1
  "", // 2
  "&НаСервере", // 3
  "Функция СрокГодности(ДатаОтсчета)", // 4
  "\tЕсли Истина Тогда", // 5
  "\t\tВозврат ДатаОтсчета;", // 6
  "\tКонецЕсли;", // 7
  "КонецФункции", // 8
  "", // 9
  "Процедура Тест()", // 10
  '\tСообщить("Процедура внутри строки");', // 11
  "КонецПроцедуры", // 12
].join("\n");

test("находит метод по строке внутри тела", () => {
  const method = findEnclosingMethod(moduleText, 5);
  assert.equal(method.name, "СрокГодности");
  assert.deepEqual([method.startLine, method.endLine], [4, 8]);
});

test("находит метод по строке объявления", () => {
  const method = findEnclosingMethod(moduleText, 10);
  assert.equal(method.name, "Тест");
});

test("вне метода возвращает null", () => {
  assert.equal(findEnclosingMethod(moduleText, 1), null);
  assert.equal(findEnclosingMethod(moduleText, 9), null);
});

test("строка с ключевым словом в литерале не создаёт метод", () => {
  const method = findEnclosingMethod(moduleText, 11);
  assert.equal(method.name, "Тест");
});
