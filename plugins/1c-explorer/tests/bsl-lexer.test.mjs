import test from "node:test";
import assert from "node:assert/strict";
import { lexLine } from "../lib/bsl-lexer.mjs";

function tokens(text) {
  return lexLine(text).tokens.map((token) => ({
    type: token.type,
    text: text.slice(token.start, token.end),
  }));
}

function typesOf(text) {
  return tokens(text)
    .filter((token) => ["routine", "call", "type", "variable", "plain"].includes(token.type))
    .map((token) => `${token.type}:${token.text}`);
}

test("роли идентификаторов: объявление, тип, вызов, переменная", () => {
  assert.deepEqual(
    typesOf("Функция ВыполнитьЗапросСервер(ХранимаяПроцедура) Экспорт"),
    ["routine:ВыполнитьЗапросСервер", "variable:ХранимаяПроцедура"],
  );
  assert.deepEqual(
    typesOf("ЧастиПути: Массив = СтрРазделить(Часть, Разделитель: \"/\");"),
    ["variable:ЧастиПути", "type:Массив", "call:СтрРазделить", "variable:Часть", "variable:Разделитель"],
  );
  assert.deepEqual(
    typesOf("ОдинПараметр = Новый Структура;"),
    ["variable:ОдинПараметр", "type:Структура"],
  );
  assert.deepEqual(
    typesOf("А = Новый Массив(3);"),
    ["variable:А", "type:Массив"],
  );
});

test("двоеточие внутри вызова — именованный аргумент, а не тип", () => {
  assert.deepEqual(
    typesOf("Если СтрНачинаетсяС(Строка: Часть, СтрокаПоиска: \"%\") Тогда"),
    ["call:СтрНачинаетсяС", "variable:Строка", "variable:Часть", "variable:СтрокаПоиска"],
  );
});

test("имя области после #Область не подсвечивается как переменная", () => {
  assert.deepEqual(typesOf("#Область ПрограммныйИнтерфейс3"), ["plain:ПрограммныйИнтерфейс3"]);
});

test("английские ключевые слова дают те же роли", () => {
  assert.deepEqual(
    typesOf("Function Sum(A) Export"),
    ["routine:Sum", "variable:A"],
  );
});

test("знаки и операторы разделены", () => {
  assert.deepEqual(tokens("(A = 1) <> [B, C];").map((token) => `${token.type}:${token.text}`), [
    "sign:(",
    "variable:A",
    "operator:=",
    "number:1",
    "sign:)",
    "sign:<>",
    "sign:[",
    "variable:B",
    "punct:,",
    "variable:C",
    "sign:]",
    "punct:;",
  ]);
  assert.deepEqual(
    tokens("A <= B >= C < D > E + 2 * 3 / 4 - 5")
      .filter((token) => token.type === "operator")
      .map((token) => token.text),
    ["<=", ">=", "<", ">", "+", "*", "/", "-"],
  );
  assert.deepEqual(
    tokens("{A, B}").filter((token) => token.type === "sign").map((token) => token.text),
    ["{", "}"],
  );
});

test("базовые типы токенов не изменились", () => {
  const line = "&НаСервере Процедура Тест() // комментарий";
  assert.deepEqual(tokens(line).map((token) => token.type), [
    "annotation",
    "keyword",
    "routine",
    "sign",
    "sign",
    "comment",
  ]);
  assert.deepEqual(tokens("// строка \"ВЫБРАТЬ * ИЗ Товары\"").map((token) => token.type), ["comment"]);
  assert.deepEqual(tokens("Дата = '20240101';").map((token) => token.type), [
    "variable",
    "operator",
    "date",
    "punct",
  ]);
});
