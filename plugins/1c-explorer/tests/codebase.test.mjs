import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findDefinition, findMethods, listDirectory, readDocument, resolveFile, rootsFor,
  searchCodebase, searchObjects, writeDocument,
} from "../lib/codebase.mjs";

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-codebase-"));
const src = path.join(workspace, "src");
const common = path.join(src, "CommonModules", "ОбщегоНазначения");
const manager = path.join(src, "Catalogs", "Товары");
const form = path.join(src, "Documents", "Заказ", "Forms", "Форма");
for (const dir of [common, manager, form]) fs.mkdirSync(dir, { recursive: true });

fs.writeFileSync(path.join(common, "Module.bsl"), [
  "Процедура ЗначениеЗаполнено(Значение) Экспорт",
  "\tВозврат;",
  "КонецПроцедуры",
  "",
  "Функция Сумма(А, Б) Экспорт",
  "\tВозврат А + Б;",
  "КонецФункции",
  "",
].join("\n"), "utf8");

fs.writeFileSync(path.join(manager, "ManagerModule.bsl"), [
  "Процедура НайтиТовар(Код)",
  "\t// менеджер",
  "КонецПроцедуры",
  "",
].join("\r\n"), "utf8");

fs.writeFileSync(path.join(manager, "Товары.mdo"),
  "<mdclass:Catalog><name>Товары</name><synonym><key>ru</key><value>Номенклатура</value></synonym></mdclass:Catalog>", "utf8");

fs.writeFileSync(path.join(form, "Module.bsl"), [
  "&НаКлиенте",
  "Процедура ПриОткрытии(Отказ)",
  "\tСообщить(\"Заказ покупателя\");",
  "КонецПроцедуры",
  "",
].join("\n"), "utf8");

test("rootsFor: config roots, затем workspace/src и workspace", () => {
  const roots = rootsFor(workspace, { roots: [] });
  assert.deepEqual(roots.map((root) => fs.realpathSync(root)), [fs.realpathSync(src), fs.realpathSync(workspace)]);
});

test("resolveFile: относительный и абсолютный путь", () => {
  const rel = resolveFile([src], "CommonModules/ОбщегоНазначения/Module.bsl");
  assert.equal(rel.path, "CommonModules/ОбщегоНазначения/Module.bsl");
  const abs = resolveFile([src], path.join(common, "Module.bsl"));
  assert.equal(abs.path, "CommonModules/ОбщегоНазначения/Module.bsl");
  assert.throws(() => resolveFile([src], "../outside.bsl"), /не найден|вне/);
});

test("readDocument/writeDocument сохраняют BOM и EOL", () => {
  const file = resolveFile([src], "Catalogs/Товары/ManagerModule.bsl");
  const doc = readDocument(file);
  assert.ok(doc.text.includes("Процедура НайтиТовар"));
  assert.equal(doc.eol, "\r\n");
  const written = writeDocument(file, doc.text.replace("менеджер", "менеджер 2"), doc);
  assert.ok(written.hash);
  const again = readDocument(file);
  assert.match(again.text, /менеджер 2/);
  assert.equal(again.eol, "\r\n");
  // Сохранение из панели приходит с LF, а hash должен совпасть с чтением:
  // иначе следующий поллинг выдаст ложное «файл изменился».
  assert.equal(again.hash, written.hash);
});

test("listDirectory: каталоги и модули, без служебных папок", () => {
  const listing = listDirectory(src, "");
  assert.ok(listing.entries.some((entry) => entry.name === "CommonModules" && entry.type === "dir"));
  assert.equal(listing.entries.some((entry) => entry.name.endsWith(".bsl")), false);
  const nested = listDirectory(src, "Documents/Заказ/Forms");
  assert.ok(nested.entries.some((entry) => entry.name === "Форма" && entry.type === "dir"));
});

test("searchCodebase: подстрока и регулярка", () => {
  const simple = searchCodebase([src], { query: "ЗначениеЗаполнено" });
  assert.ok(simple.hits.some((hit) => hit.path.endsWith("CommonModules/ОбщегоНазначения/Module.bsl")));
  const regexp = searchCodebase([src], { query: "Процедура\\s+Найти", regexp: true });
  assert.ok(regexp.hits.length >= 1);
  assert.throws(() => searchCodebase([src], { query: "(", regexp: true }), /регулярное/);
});

test("findMethods: имя метода и границы", () => {
  const hits = findMethods([src], "сумма");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "Сумма");
  assert.equal(hits[0].exported, true);
});

test("searchObjects: синоним, имя, тип и опечатка", () => {
  const bySynonym = searchObjects([src], { query: "номенклатура" });
  assert.ok(bySynonym.objects.some((object) => object.name === "Товары" && object.synonym === "Номенклатура"));
  const byType = searchObjects([src], { query: "справочник" });
  assert.ok(byType.objects.some((object) => object.name === "Товары"));
  const byTypo = searchObjects([src], { query: "номенклатур" });
  assert.ok(byTypo.objects.some((object) => object.name === "Товары"));
  assert.ok(bySynonym.objects[0].modules.some((module) => module.endsWith("ManagerModule.bsl")));
});

test("findDefinition: общий модуль и объект", () => {
  const commonHit = findDefinition([src], "ОбщегоНазначения.ЗначениеЗаполнено");
  assert.equal(commonHit.found, true);
  assert.equal(commonHit.path, "CommonModules/ОбщегоНазначения/Module.bsl");
  assert.equal(commonHit.line, 1);
  const objectHit = findDefinition([src], "Справочники.Товары.НайтиТовар");
  assert.equal(objectHit.found, true);
  assert.equal(objectHit.path, "Catalogs/Товары/ManagerModule.bsl");
  const missing = findDefinition([src], "Справочники.Товары.НетМетода");
  assert.equal(missing.found, false);
  assert.equal(missing.reason, "method-not-found");
});

test.after(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});
