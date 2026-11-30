import test from "node:test";
import assert from "node:assert/strict";
import { searchModules, normalize, translit, editDistance } from "../lib/search.mjs";

const modules = [
  { path: "Catalogs/Фотографии/ManagerModule.bsl", title: "Фотографии/ManagerModule.bsl", size: 10 },
  { path: "Catalogs/Стеллажи/ObjectModule.bsl", title: "Стеллажи/ObjectModule.bsl", size: 10 },
  { path: "Documents/ПеремещениеТоваров/ObjectModule.bsl", title: "ПеремещениеТоваров/ObjectModule.bsl", size: 10 },
  { path: "CommonModules/РаботаСФайлами/Module.bsl", title: "РаботаСФайлами/Module.bsl", size: 10 },
  { path: "DataProcessors/Stellazhi/Module.bsl", title: "Stellazhi/Module.bsl", size: 10 },
];

function paths(query, list = modules) {
  return searchModules(list, query).map((item) => item.path);
}

test("нормализация регистра и ё", () => {
  assert.equal(normalize("Фотографии Ёлка"), "фотографии елка");
});

test("транслитерация", () => {
  assert.equal(translit("Фотографии"), "fotografii");
});

test("расстояние правки", () => {
  assert.equal(editDistance("стелажи", "стеллажи"), 1);
});

test("находит объект по русскому названию", () => {
  assert.deepEqual(paths("фотографии"), ["Catalogs/Фотографии/ManagerModule.bsl"]);
});

test("находит при опечатке в названии", () => {
  const found = paths("стелажи");
  assert.ok(found.includes("Catalogs/Стеллажи/ObjectModule.bsl"), found.join(", "));
});

test("находит по латинице", () => {
  assert.ok(paths("fotografii").includes("Catalogs/Фотографии/ManagerModule.bsl"));
});

test("понимает русское название служебной папки", () => {
  assert.ok(paths("справочники").some((path) => path.startsWith("Catalogs/")));
  assert.ok(paths("документы").some((path) => path.startsWith("Documents/")));
});

test("несколько слов ищутся независимо от порядка", () => {
  const a = paths("товаров перемещение");
  const b = paths("перемещение товаров");
  assert.deepEqual(a, b);
  assert.ok(a.includes("Documents/ПеремещениеТоваров/ObjectModule.bsl"));
});

test("без совпадений возвращает пусто", () => {
  assert.deepEqual(paths("нетакогообъекта"), []);
});
