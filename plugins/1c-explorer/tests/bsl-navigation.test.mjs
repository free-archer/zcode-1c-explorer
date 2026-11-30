import test from "node:test";
import assert from "node:assert/strict";
import { chainAt, describeDefinitionMiss, parseCallee, wordAt } from "../lib/bsl-navigation.mjs";

test("wordAt: слово под курсором и сразу за ним", () => {
  const line = "Результат = ОбщийМодуль.Метод(Параметр);";
  const start = line.indexOf("ОбщийМодуль");
  assert.equal(wordAt(line, start + 2).word, "ОбщийМодуль");
  assert.equal(wordAt(line, start + "ОбщийМодуль".length).word, "ОбщийМодуль");
  assert.equal(wordAt(line, 0).word, "Результат");
});

test("wordAt: пунктуация и пустая строка", () => {
  assert.equal(wordAt("=", 0), null);
  assert.equal(wordAt("", 0), null);
  assert.equal(wordAt("  ", 1), null);
});

test("chainAt: точечная цепочка", () => {
  const line = "Справочники.Товары.НайтиТовар(Код);";
  const chain = chainAt(line, line.indexOf("НайтиТовар"));
  assert.equal(chain.text, "Справочники.Товары.НайтиТовар");
  assert.equal(chain.segments.length, 3);
});

test("parseCallee: локальный, общий модуль, объект", () => {
  assert.deepEqual(parseCallee("Метод"), { kind: "local", name: "Метод" });
  assert.deepEqual(parseCallee("ЭтотОбъект.Метод"), { kind: "local", name: "Метод" });
  assert.deepEqual(parseCallee("ОбщегоНазначения.ЗначениеЗаполнено"), {
    kind: "module", module: "ОбщегоНазначения", name: "ЗначениеЗаполнено",
  });
  assert.deepEqual(parseCallee("Справочники.Товары.НайтиТовар"), {
    kind: "object", collection: "Catalogs", collectionName: "Справочники", object: "Товары", name: "НайтиТовар",
  });
  // Двухзвенная запись трактуется как общий модуль; если его нет, сервер
  // честно ответит module-not-found, а не сделает вид, что вызов платформенный.
  assert.deepEqual(parseCallee("Запрос.Выполнить"), { kind: "module", module: "Запрос", name: "Выполнить" });
  assert.equal(parseCallee("Метаданные.Справочники.Товары"), null);
  assert.equal(parseCallee(""), null);
});

test("describeDefinitionMiss объясняет причину", () => {
  assert.match(describeDefinitionMiss({ found: false, reason: "method-not-found", module: "X", method: "Y" }), /в модуле X нет метода Y/);
  assert.match(describeDefinitionMiss({ found: false, reason: "module-not-found", module: "X" }), /модуль X не найден/);
  assert.match(describeDefinitionMiss({ found: false, reason: "not-a-call" }), /не вызов/);
});
