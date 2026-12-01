// Проверка MCP-сервера плагина без ZCode: поднимаем stdio-клиент, создаём
// временный корпус 1С и вызываем инструменты так, как это сделает панель или
// модель. Правки и сохранение проверяются на копии, а не на реальной базе.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const pluginRoot = new URL("../", import.meta.url).pathname;
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-smoke-"));
const workspace = path.join(fixtures, "src");
const dataDir = path.join(fixtures, "data");
fs.mkdirSync(path.join(workspace, "CommonModules", "Тест"), { recursive: true });
fs.mkdirSync(path.join(workspace, "Catalogs", "Товары"), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

const moduleText = [
  "#Область СлужебныеПроцедуры",
  "",
  "// Проверка границ: метод ниже правится только через bsl_edit.",
  "&НаСервере",
  "Процедура Приветствие(Имя) Экспорт",
  "\tСообщить(\"Привет, \" + Имя);",
  "КонецПроцедуры",
  "",
  "Функция Сумма(А, Б)",
  "\tВозврат А + Б;",
  "КонецФункции",
  "",
  "#КонецОбласти",
  "",
].join("\r\n");
fs.writeFileSync(path.join(workspace, "CommonModules", "Тест", "Module.bsl"), `\ufeff${moduleText}`, "utf8");
fs.writeFileSync(
  path.join(workspace, "Catalogs", "Товары", "Товары.mdo"),
  "<mdclass:Catalog><name>Товары</name><synonym><key>ru</key><value>Номенклатура</value></synonym></mdclass:Catalog>",
  "utf8",
);
fs.writeFileSync(path.join(workspace, "notes.txt"), "не модуль", "utf8");
fs.writeFileSync(
  path.join(workspace, "Catalogs", "Товары", "ManagerModule.bsl"),
  ["Процедура НайтиТовар(Код)", "\t// объявление для перехода по цепочке", "КонецПроцедуры", ""].join("\n"),
  "utf8",
);

const transport = new StdioClientTransport({
  command: "node",
  args: [`${pluginRoot}server/${process.env.ZCE_SERVER ?? "main.mjs"}`],
  env: {
    ...process.env,
    ZCODE_WORKSPACE_ROOT: workspace,
    ZCODE_PLUGIN_DATA: dataDir,
  },
  stderr: "pipe",
});

const client = new Client({ name: "probe", version: "1.0.0" }, { capabilities: {} });
await client.connect(transport);

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { result, data: result.structuredContent ?? {} };
}

function expectError(result, code) {
  assert.equal(result.isError, true, `ожидался отказ ${code}`);
  assert.equal(result.structuredContent?.error?.code, code, `код отказа: ${JSON.stringify(result.structuredContent)}`);
}

const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
console.log("tools:", tools.join(", "));
for (const required of [
  "bsl_outline", "bsl_read", "bsl_find", "bsl_edit",
  "app_bootstrap", "app_tree", "app_file", "app_file_meta", "app_save", "app_search",
  "app_objects", "app_definition", "app_git_status", "app_git_diff", "app_config_get",
  "app_config_set", "app_set_scope", "app_report_view", "app_state_get", "app_state_set",
  "app_take_targets", "list_modules", "open_document", "read_document", "get_view", "show_in_viewer",
]) {
  assert.ok(tools.includes(required), `нет инструмента ${required}`);
}

const bootstrap = await call("app_bootstrap");
const roots = bootstrap.data.roots ?? [];
assert.ok(roots.length >= 1, "нет корней кодовой базы");
const root = roots[0].path;
assert.equal(root, fs.realpathSync(workspace));
console.log("roots:", roots.map((item) => item.path).join(", "));

const tree = await call("app_tree", { root, path: "" });
assert.ok(tree.data.entries.some((entry) => entry.name === "CommonModules" && entry.type === "dir"));
assert.ok(tree.data.entries.some((entry) => entry.name === "Catalogs" && entry.type === "dir"));
console.log("tree ok");

const opened = await call("app_file", { root, path: "CommonModules/Тест/Module.bsl" });
assert.equal(opened.data.bom, true);
assert.equal(opened.data.eol, "\r\n");
assert.equal(opened.data.lines, 14);
assert.ok(opened.data.hash);
console.log("file ok:", opened.data.lines, "строк, BOM", opened.data.bom, "EOL", JSON.stringify(opened.data.eol));

const notModule = await call("app_file", { root, path: "notes.txt" });
expectError(notModule.result, "PATH_INVALID");
const notModuleEdit = await call("bsl_edit", {
  path: "notes.txt", startLine: 1, endLine: 1, old_string: "не", new_string: "да",
});
expectError(notModuleEdit.result, "PATH_INVALID");
console.log("non-module refused");

const outline = await call("bsl_outline", { path: "CommonModules/Тест/Module.bsl" });
assert.equal(outline.data.methods.length, 2);
assert.equal(outline.data.methods[0].name, "Приветствие");
assert.equal(outline.data.methods[0].exported, true);
assert.deepEqual(outline.data.methods[0].directives, ["&НаСервере"]);
assert.equal(outline.data.regions.length, 1);
console.log("outline ok:", outline.data.methods.map((method) => method.name).join(", "));

const read = await call("bsl_read", { path: "CommonModules/Тест/Module.bsl", method: "Приветствие" });
assert.match(read.data.text, /Сообщить/);
assert.ok(read.data.version);
console.log("read ok:", read.data.startLine, "-", read.data.endLine, read.data.version);

const scope = await call("app_set_scope", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  startLine: read.data.startLine,
  endLine: read.data.endLine,
  mode: "method",
  method: "Приветствие",
  comment: "smoke",
});
assert.equal(scope.data.mode, "method");
assert.equal(scope.data.method, "Приветствие");
assert.equal(scope.data.path, "CommonModules/Тест/Module.bsl");
console.log("scope ok:", scope.data.startLine, "-", scope.data.endLine);

// Правка внутри цели проходит; цель шире области — нет.
const wider = await call("bsl_edit", {
  path: "CommonModules/Тест/Module.bsl",
  startLine: 1,
  endLine: opened.data.lines,
  old_string: "\tСообщить(\"Привет, \" + Имя);",
  new_string: "\tСообщить(\"Здравствуйте, \" + Имя);",
});
expectError(wider.result, "TARGET_OUTSIDE_SCOPE");

const outside = await call("bsl_edit", {
  path: "CommonModules/Тест/Module.bsl",
  method: "Приветствие",
  old_string: "\tВозврат А + Б;",
  new_string: "\tВозврат Б + А;",
});
expectError(outside.result, "OLD_OUTSIDE_TARGET");

const edited = await call("bsl_edit", {
  path: "CommonModules/Тест/Module.bsl",
  method: "Приветствие",
  old_string: "\tСообщить(\"Привет, \" + Имя);",
  new_string: "\tСообщить(\"Здравствуйте, \" + Имя);",
  expect_version: read.data.version,
});
assert.equal(edited.result.isError, undefined);
assert.match(edited.data.added.join("\n"), /Здравствуйте/);
console.log("bsl_edit ok:", edited.data.startLine, "-", edited.data.endLine);

const after = await call("app_file", { root, path: "CommonModules/Тест/Module.bsl" });
assert.equal(after.data.bom, true);
assert.equal(after.data.eol, "\r\n");
assert.match(after.data.text, /Здравствуйте/);
assert.equal(after.data.lines, 14);

// Сохранение пользователя: expectHash обязателен, конфликт ловится.
const saved = await call("app_save", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  text: after.data.text.replace("Приветствие", "Приветствие"),
  expectHash: after.data.hash,
});
assert.ok(saved.data.hash);
const conflict = await call("app_save", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  text: "Процедура Другая()\nКонецПроцедуры\n",
  expectHash: opened.data.hash,
});
expectError(conflict.result, "FILE_CHANGED");
const forced = await call("app_save", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  text: after.data.text,
  expectHash: after.data.hash,
  force: true,
});
assert.ok(forced.data.hash);
// Панель присылает текст с LF, а файл на диске CRLF: hash ответа обязан
// совпасть со следующим чтением, иначе поллинг даст ложное «файл изменился».
const lfText = after.data.text.replace(/\r\n/g, "\n");
const savedLf = await call("app_save", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  text: lfText,
  expectHash: forced.data.hash,
});
const reread = await call("app_file", { root, path: "CommonModules/Тест/Module.bsl" });
assert.equal(reread.data.hash, savedLf.data.hash);
assert.equal(reread.data.eol, "\r\n");
assert.equal(reread.data.bom, true);
// После сохранения пользователя область осталась на старой редакции:
// bsl_edit обязан отказать, а не править по устаревшим номерам строк.
const external = await call("app_file", { root, path: "CommonModules/Тест/Module.bsl" });
assert.equal(
  (await call("app_save", {
    root,
    path: "CommonModules/Тест/Module.bsl",
    text: `${external.data.text}\n// внешняя правка\n`,
    expectHash: external.data.hash,
  })).result.isError,
  undefined,
);
const staleScope = await call("bsl_edit", {
  path: "CommonModules/Тест/Module.bsl",
  method: "Приветствие",
  old_string: "\tСообщить(\"Здравствуйте, \" + Имя);",
  new_string: "\tСообщить(\"Снова, \" + Имя);",
});
expectError(staleScope.result, "TARGET_CHANGED");
console.log("save/conflict/hash/stale-scope ok");

// Явное снятие области: ограничения исчезают до нового фрагмента.
const cleared = await call("app_close_scope");
assert.equal(cleared.data.scope.scopes.length, 0);
assert.equal(cleared.data.cleared.length, 1);

// Смена режима в конфиге тоже снимает область: иначе strict «залипал»,
// потому что область помнит свой режим и он приоритетнее конфига.
await call("app_set_scope", {
  root,
  path: "CommonModules/Тест/Module.bsl",
  startLine: 4,
  endLine: 7,
  mode: "method",
  method: "Приветствие",
});
const freeConfig = await call("app_config_set", {
  config: { roots: [root], enforcement: "free", palette: "zcode" },
});
assert.equal(freeConfig.data.scope.scopes.length, 0);
assert.equal(freeConfig.data.clearedScopes.length, 1);
await call("app_config_set", {
  config: { roots: [root], enforcement: "strict", palette: "zcode" },
});
console.log("clear-scope/config-clear ok");

const search = await call("app_search", { root, query: "Здравствуйте" });
assert.ok(search.data.hits.length >= 1);
const objects = await call("app_objects", { root, query: "номенклатура" });
assert.ok(objects.data.objects.some((object) => object.name === "Товары" && object.synonym === "Номенклатура"));
console.log("search/objects ok");

const definition = await call("app_definition", { root, chain: "Справочники.Товары.НайтиТовар" });
assert.equal(definition.data.found, true);
assert.match(definition.data.path, /Catalogs\/Товары\/ManagerModule\.bsl$/);
console.log("definition ok:", definition.data.path, definition.data.line);

const git = await call("app_git_status", { root });
assert.equal(git.data.available, false);
console.log("git optional ok:", git.data.reason);

const viewState = await call("app_state_set", {
  root,
  state: { openPath: "CommonModules/Тест/Module.bsl", expanded: ["CommonModules"], cursor: { line: 2, ch: 1 }, outlineShare: 0.5 },
});
assert.equal(viewState.data.state.cursor.line, 2);
const readState = await call("app_state_get", { root });
assert.equal(readState.data.state.openPath, "CommonModules/Тест/Module.bsl");
assert.equal(readState.data.state.outlineShare, 0.5);

const report = await call("app_report_view", { root, path: "CommonModules/Тест/Module.bsl", startLine: 1, endLine: 2, text: "x" });
assert.equal(report.data.ok, true);
const got = await call("get_view");
assert.equal(got.data.path, "CommonModules/Тест/Module.bsl");
console.log("view/state ok");

const shown = await call("show_in_viewer", {
  path: "CommonModules/Тест/Module.bsl",
  targets: [{ startLine: 2, endLine: 3 }],
  note: "тест",
});
assert.equal(shown.data.targets.length, 1);
const taken = await call("app_take_targets");
assert.equal(taken.data.items.length, 1);
console.log("show_in_viewer ok");

const resource = await client.readResource({ uri: "ui://1c-explorer/panel.html" });
assert.match(resource.contents[0].text, /1C Explorer/);
assert.match(resource.contents[0].text, /CodeMirror|cm-editor|1c-explorer/);
console.log("panel resource ok:", resource.contents[0].mimeType);

await client.close();
fs.rmSync(fixtures, { recursive: true, force: true });
console.log("ALL SERVER CHECKS PASSED");
