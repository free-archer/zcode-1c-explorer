import test from "node:test";
import assert from "node:assert/strict";
import { findMethodAtLine, stripStringsAndComments } from "../lib/bsl-method.mjs";

const moduleText = [
  "#Область СлужебныеПроцедурыИФункции", // 1
  "", // 2
  "&НаСервере", // 3
  "Функция СрокГодности(ДатаОтсчета, КоличествоПериодов, РасчетСрокаВЧасах)", // 4
  "\tЕсли РасчетСрокаВЧасах Тогда", // 5
  "\t\tВозврат ДатаОтсчета + КоличествоПериодов * 3600;", // 6
  "\tКонецЕсли;", // 7
  "\tВозврат ДатаОтсчета;", // 8
  "КонецФункции", // 9
  "", // 10
  "Процедура Тест()", // 11
  '\tСообщить("Процедура внутри строки");', // 12
  "КонецПроцедуры", // 13
].join("\n");

test("находит функцию по строке объявления", () => {
  const method = findMethodAtLine(moduleText, 4);
  assert.deepEqual(method, { startLine: 4, endLine: 9, name: "СрокГодности", kind: "function" });
});

test("находит процедуру и пропускает строку с ключевым словом", () => {
  const method = findMethodAtLine(moduleText, 11);
  assert.equal(method.startLine, 11);
  assert.equal(method.endLine, 13);
  assert.equal(method.name, "Тест");
});

test("не считает объявлением строку внутри тела", () => {
  assert.equal(findMethodAtLine(moduleText, 5), null);
  assert.equal(findMethodAtLine(moduleText, 12), null);
});

test("не находит метод при незакрытом объявлении", () => {
  const broken = "Процедура Тест()\n\t// без конца";
  assert.equal(findMethodAtLine(broken, 1), null);
});

test("строки и комментарии не дают ложных объявлений", () => {
  const line = '\tСообщить("Процедура Тест()"); // Процедура Другая()';
  const stripped = stripStringsAndComments(line);
  assert.doesNotMatch(stripped, /Процедура/);
});
