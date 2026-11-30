import test from "node:test";
import assert from "node:assert/strict";
import { findMethod, foldRangeFor, methodAtLine, parseOutline, sliceLines } from "../lib/bsl-outline.mjs";

const module = [
  "#Область Служебные",
  "",
  "&НаКлиенте",
  "&НаСервере",
  "Процедура ПриОткрытии(Отказ) Экспорт",
  "\tЕсли Истина Тогда",
  "\tКонецЕсли;",
  "КонецПроцедуры",
  "",
  "Функция Сумма(А,",
  "\tБ) Экспорт",
  "\tВозврат А + Б;",
  "КонецФункции",
  "",
  "#КонецОбласти",
  "",
  "Процедура Незакрытая()",
  "\t// нет КонецПроцедуры",
].join("\n");

test("методы: имя, вид, директивы, Экспорт, диапазоны", () => {
  const outline = parseOutline(module);
  assert.equal(outline.methods.length, 3);
  const first = outline.methods[0];
  assert.equal(first.name, "ПриОткрытии");
  assert.equal(first.kind, "procedure");
  assert.equal(first.exported, true);
  assert.deepEqual(first.directives, ["&НаКлиенте", "&НаСервере"]);
  assert.equal(first.startLine, 3);
  assert.equal(first.signatureLine, 5);
  assert.equal(first.endLine, 8);
  assert.equal(first.closed, true);
});

test("многострочная подпись и функция", () => {
  const outline = parseOutline(module);
  const sum = outline.methods[1];
  assert.equal(sum.name, "Сумма");
  assert.equal(sum.kind, "function");
  assert.equal(sum.exported, true);
  assert.equal(sum.endLine, 13);
});

test("области #Область/#КонецОбласти", () => {
  const outline = parseOutline(module);
  assert.equal(outline.regions.length, 1);
  assert.equal(outline.regions[0].name, "Служебные");
  assert.equal(outline.regions[0].startLine, 1);
  assert.equal(outline.regions[0].endLine, 15);
  assert.equal(outline.methods[0].region[0], "Служебные");
});

test("незакрытый метод помечается closed: false", () => {
  const outline = parseOutline(module);
  const open = outline.methods[2];
  assert.equal(open.name, "Незакрытая");
  assert.equal(open.closed, false);
  assert.equal(open.endLine, outline.totalLines);
});

test("псевдообъявление в строке и комментарии не открывает метод", () => {
  const text = [
    'Текст = "Процедура Подделка()";',
    "// Процедура ВКомментарии()",
    "Процедура Настоящая()",
    "КонецПроцедуры",
  ].join("\n");
  const outline = parseOutline(text);
  assert.deepEqual(outline.methods.map((method) => method.name), ["Настоящая"]);
});

test("methodAtLine и findMethod", () => {
  const outline = parseOutline(module);
  assert.equal(methodAtLine(outline, 6).name, "ПриОткрытии");
  assert.equal(methodAtLine(outline, 10).name, "Сумма");
  assert.equal(methodAtLine(outline, 16), undefined);
  assert.equal(findMethod(outline, "сумма").name, "Сумма");
});

test("foldRangeFor: область важнее метода", () => {
  const outline = parseOutline(module);
  assert.deepEqual(foldRangeFor(outline, 1), { startLine: 1, endLine: 15 });
  assert.deepEqual(foldRangeFor(outline, 3), { startLine: 3, endLine: 8 });
  assert.equal(foldRangeFor(outline, 9), null);
});

test("sliceLines сохраняет EOL документа", () => {
  assert.equal(sliceLines("a\r\nb\r\nc", 2, 3), "b\r\nc");
  assert.equal(sliceLines("a\nb\nc", 1, 1), "a");
});
