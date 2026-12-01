#!/usr/bin/env node
// MCP-сервер плагина 1c-explorer (ZCode).
//
// Две группы инструментов:
//   - bsl_* для модели: оглавление, чтение, поиск и guarded-правка;
//   - app_* для панели: bootstrap, дерево, файл, сохранение, поиск по базе,
//     объекты, git, настройки, состояние вида и область правки.
//
// Всё привилегированное — здесь: пути проходят paths.mjs, запись — через
// codebase.writeDocument, границы правки — через guarded-edit.mjs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  MAX_DOCUMENT_BYTES, MAX_UI_BYTES, findDefinition, findMethods, hashOf, listDirectory, listModules,
  numberedSlice, readDocument, resolveFile, resolveInRoot, rootDescriptors, rootsFor, searchCodebase,
  searchObjects, writeDocument,
} from "../lib/codebase.mjs";
import { ENFORCEMENT, fingerprint, isEnforcement } from "../lib/bsl-context.mjs";
import { findMethod, methodAtLine, parseOutline, sliceLines } from "../lib/bsl-outline.mjs";
import { EditGuardError, applyGuardedEdit } from "../lib/guarded-edit.mjs";
import { loadConfig, normalizeConfig, saveConfig } from "../lib/config.mjs";
import { gitChanges, gitFileDiff } from "../lib/git.mjs";
import { PathPolicyError, isInside, normalizeRoot, rootLabel, selectRoot } from "../lib/paths.mjs";
import { readViewState, writeViewState } from "../lib/view-state.mjs";
import {
  SCOPE_TTL_MS, clearScopes, readActiveScopes, scopeCwd, writeState,
} from "../lib/scope-store.mjs";
import { shiftScope } from "../lib/range-guard.mjs";
import { searchModules } from "../lib/search.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.resolve(HERE, "../ui");
const PANEL_URI = "ui://1c-explorer/panel.html";
const MIME_HTML = "text/html;profile=mcp-app";
const VERSION = "0.4.9";

function workspacePath() {
  const raw = process.env.ZCODE_WORKSPACE_ROOT || process.env.ZCODE_PROJECT_DIR || process.cwd();
  try {
    return fs.realpathSync(raw);
  } catch {
    return path.resolve(raw);
  }
}

const WORKSPACE = workspacePath();
const SCOPE_CWD = scopeCwd(WORKSPACE);

const view = {
  root: "", path: "", startLine: null, endLine: null, text: "", cursor: null, at: null,
};
const pendingTargets = [];

const server = new McpServer(
  { name: "1c-explorer", version: VERSION },
  { capabilities: { tools: {}, resources: {} } },
);

// --- общие помощники ---

function ok(summary, structured) {
  return { content: [{ type: "text", text: summary }], structuredContent: structured };
}

function fail(error, extra = {}) {
  const code = typeof error?.code === "string" ? error.code : "ERROR";
  const message = error?.message ?? String(error);
  return {
    isError: true,
    content: [{ type: "text", text: `${code}: ${message}` }],
    structuredContent: { error: { code, message, ...extra } },
  };
}

function wrap(handler) {
  return async (args) => {
    try {
      return await handler(args ?? {});
    } catch (error) {
      return fail(error);
    }
  };
}

function configNow() {
  return loadConfig();
}

function rootsNow() {
  return rootsFor(WORKSPACE, configNow());
}

function rootOf(selector) {
  return selectRoot(rootsNow(), selector);
}

function rootsPayload() {
  return rootDescriptors(rootsNow());
}

// Панель и инструменты работают с модулями BSL/OS. Чтение постороннего
// текста не запрещено политикой путей, но правка и «оглавление» имеют смысл
// только для модуля — иначе bsl_edit стал бы универсальным редактором.
function assertModule(file) {
  if (!/\.(bsl|os)$/i.test(file.absolute)) {
    throw new PathPolicyError("PATH_INVALID", `поддерживаются только модули .bsl/.os: ${file.path}`);
  }
  return file;
}

function sameFile(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  return isInside(left, right) && isInside(right, left);
}

function scopeSnapshot() {
  return { ttlMinutes: Math.round(SCOPE_TTL_MS / 60000), scopes: readActiveScopes(SCOPE_CWD) };
}

// --- ресурсы панели ---

server.registerResource(
  "1c-explorer-panel",
  PANEL_URI,
  { title: "1C Explorer", description: "Панель кодовой базы 1С: дерево, редактор, оглавление, diff", mimeType: MIME_HTML },
  async (uri) => ({ contents: [{ uri: uri.href, mimeType: MIME_HTML, text: readUi("panel.html") }] }),
);

server.registerResource(
  "1c-explorer-vendor",
  "ui://1c-explorer/vendor/app-with-deps.js",
  { title: "MCP Apps SDK", mimeType: "text/javascript" },
  async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/javascript", text: readUi("vendor/app-with-deps.js") }] }),
);

// ============================ инструменты модели ============================

server.registerTool(
  "bsl_outline",
  {
    title: "Оглавление модуля 1С",
    description: "Методы (имя, вид, директивы, Экспорт, диапазон строк) и области #Область файла .bsl/.os. "
      + "Используй перед правкой, чтобы понять структуру и получить точные границы.",
    inputSchema: {
      path: z.string().describe("Путь модуля относительно корня кодовой базы или абсолютный"),
      root: z.string().optional().describe("Корень кодовой базы (путь или индекс), если корней несколько"),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path: input, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    return ok(`${doc.path}: ${doc.lines} стр., методов ${doc.outline.methods.length}, областей ${doc.outline.regions.length}`, {
      path: doc.path,
      root: doc.root,
      lines: doc.lines,
      methods: doc.outline.methods.map((method) => ({
        name: method.name,
        kind: method.kind,
        directives: method.directives,
        exported: method.exported,
        startLine: method.startLine,
        signatureLine: method.signatureLine,
        endLine: method.endLine,
        closed: method.closed,
        region: method.region,
      })),
      regions: doc.outline.regions.map((region) => ({
        name: region.name,
        startLine: region.startLine,
        endLine: region.endLine,
        closed: region.closed,
      })),
    });
  }),
);

server.registerTool(
  "bsl_read",
  {
    title: "Прочитать модуль 1С",
    description: "Фрагмент модуля с номерами строк: method целиком либо startLine/endLine. "
      + "Возвращает точный текст и версию фрагмента — её можно передать в bsl_edit как expect_version.",
    inputSchema: {
      path: z.string().describe("Путь модуля"),
      method: z.string().optional().describe("Имя метода: читается целиком, с директивами и КонецПроцедуры"),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
      maxLines: z.number().int().min(1).max(400).optional(),
      root: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path: input, method, startLine, endLine, maxLines, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    let from = startLine;
    let to = endLine;
    let methodInfo = null;
    if (typeof method === "string" && method.trim() !== "") {
      const found = findMethod(doc.outline, method);
      if (found === undefined) throw new EditGuardError("METHOD_NOT_FOUND", `метод «${method}» не найден в ${doc.path}`);
      from = found.startLine;
      to = found.endLine;
      methodInfo = { name: found.name, kind: found.kind, closed: found.closed, directives: found.directives, exported: found.exported };
    }
    if (from === undefined) from = 1;
    if (to === undefined) to = doc.lines;
    if (to < from) throw new EditGuardError("TARGET_INVALID", `диапазон ${from}–${to} пуст`);
    const limit = Math.min(400, Math.max(1, Number(maxLines ?? 200)));
    const truncated = to - from + 1 > limit;
    const boundedTo = truncated ? from + limit - 1 : to;
    const text = numberedSlice(doc.text, from, boundedTo);
    const version = fingerprint(sliceLines(doc.text, from, boundedTo));
    return ok(`${doc.path} L${from}–L${boundedTo} из ${doc.lines} (версия ${version}${truncated ? ", обрезано" : ""})`, {
      path: doc.path,
      root: doc.root,
      startLine: from,
      endLine: boundedTo,
      totalLines: doc.lines,
      truncated,
      version,
      method: methodInfo,
      text,
    });
  }),
);

server.registerTool(
  "bsl_find",
  {
    title: "Найти метод или текст",
    description: "Найти объявления методов по имени (подстрока, без регистра) или текст по строкам модулей. "
      + "Нужно, чтобы прочитать смежный код перед правкой.",
    inputSchema: {
      name: z.string().optional().describe("Имя метода или часть имени"),
      text: z.string().optional().describe("Вместо имени: произвольный текст для поиска по строкам"),
      limit: z.number().int().min(1).max(100).optional(),
      root: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ name, text, limit, root }) => {
    const roots = root === undefined ? rootsNow() : [rootOf(root)];
    const max = Math.min(100, Math.max(1, Number(limit ?? 20)));
    if (typeof text === "string" && text !== "") {
      const result = searchCodebase(roots, { query: text, limit: max });
      return ok(`${result.hits.length} строк в ${result.files} файлах${result.truncated ? " (обрезано)" : ""}`, {
        methods: [],
        lines: result.hits.map((hit) => ({ path: hit.path, root: hit.root, line: hit.line, text: hit.text })),
        truncated: result.truncated,
      });
    }
    if (typeof name !== "string" || name.trim() === "") {
      throw new EditGuardError("ARGUMENT_REQUIRED", "укажи name (имя метода) или text (текст для поиска)");
    }
    const hits = findMethods(roots, name, max);
    return ok(`${hits.length} методов${hits.length >= max ? " (лимит)" : ""}`, {
      methods: hits.map((hit) => ({
        path: hit.path, root: hit.root, name: hit.name, kind: hit.kind,
        startLine: hit.startLine, endLine: hit.endLine, exported: hit.exported,
      })),
      lines: [],
      truncated: hits.length >= max,
    });
  }),
);

server.registerTool(
  "bsl_edit",
  {
    title: "Правка модуля внутри цели",
    description: "Правка BSL строго внутри целевого фрагмента. old_string обязан встретиться ровно один раз внутри цели "
      + "(method или startLine/endLine), замена не выходит за цель, структура модуля (методы, области, КонецПроцедуры) "
      + "проверяется до записи, BOM и EOL сохраняются. При активной области панели в режиме strict цель не может быть шире неё; "
      + "в режиме soft инструмент недоступен, в free область не ограничивает цель. Область снимается кнопкой "
      + "«Снять ограничение» в панели 1C Explorer (или приложенным заново фрагментом). "
      + "expect_version — версия из bsl_read: если фрагмент изменился, правка отклоняется.",
    inputSchema: {
      path: z.string().describe("Путь модуля"),
      method: z.string().optional().describe("Имя метода — цель ограничивается методом целиком"),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
      old_string: z.string().describe("Заменяемый текст; ровно одно вхождение внутри цели"),
      new_string: z.string().describe("Новый текст"),
      expect_version: z.string().optional(),
      root: z.string().optional(),
    },
  },
  wrap(async (args) => {
    const file = assertModule(resolveFile(args.root === undefined ? rootsNow() : [rootOf(args.root)], args.path));
    const doc = readDocument(file);
    let startLine = args.startLine;
    let endLine = args.endLine;
    let methodName = null;
    if (typeof args.method === "string" && args.method.trim() !== "") {
      const found = findMethod(doc.outline, args.method);
      if (found === undefined) throw new EditGuardError("METHOD_NOT_FOUND", `метод «${args.method}» не найден в ${doc.path}`);
      if (!found.closed) {
        throw new EditGuardError("STRUCTURE_BROKEN", `метод «${found.name}» не закрыт — правка внутри незакрытого метода запрещена`);
      }
      startLine = found.startLine;
      endLine = found.endLine;
      methodName = found.name;
    }
    if (startLine === undefined || endLine === undefined) {
      throw new EditGuardError("TARGET_REQUIRED", "укажи method или startLine/endLine — правка без цели запрещена");
    }

    // Активная область панели помнит режим, выбранный в диалоге запроса:
    // в strict она — верхняя граница цели, в soft инструмент запрещён,
    // в free границ нет (область нужна только для адресации реплик).
    const activeScopes = readActiveScopes(SCOPE_CWD);
    const fileScope = activeScopes.find((scope) => sameFile(scope.file, file.absolute));
    const enforcement = fileScope?.enforcement ?? configNow().enforcement;
    if (enforcement === ENFORCEMENT.soft) {
      throw new EditGuardError("ENFORCEMENT_SOFT", "режим soft: bsl_edit недоступен, правки — штатным Edit в границах протокола");
    }
    const scopes = enforcement === ENFORCEMENT.free ? [] : activeScopes;
    if (scopes.length > 0) {
      const fileScopes = scopes.filter((scope) => sameFile(scope.file, file.absolute));
      if (fileScopes.length === 0) {
        throw new EditGuardError(
          "TARGET_OUTSIDE_SCOPE",
          `активная область относится к ${scopes.map((scope) => scope.display).join(", ")}, а правится ${doc.path}. `
            + "Если файл нужен для задачи, попросите пользователя нажать «Снять ограничение» в панели 1C Explorer или приложить нужный фрагмент.",
        );
      }
      if (!fileScopes.some((scope) => startLine >= scope.startLine && endLine <= scope.endLine)) {
        const allowed = fileScopes.map((scope) => `L${scope.startLine}–L${scope.endLine}`).join(", ");
        throw new EditGuardError(
          "TARGET_OUTSIDE_SCOPE",
          `цель L${startLine}–L${endLine} шире активной области ${allowed}; выбери method/range внутри неё. `
            + "Если задача требует шире, попросите пользователя нажать «Снять ограничение» в панели 1C Explorer или приложить нужный фрагмент.",
        );
      }
      // Область запомнила редакцию файла: если файл успел измениться (правка
      // пользователя, git, другой агент), номера строк могли съехать. Лучше
      // отказ, чем правка «примерно туда».
      const stale = fileScopes.find((scope) => typeof scope.revision === "string" && scope.revision !== "" && scope.revision !== doc.hash);
      if (stale !== undefined) {
        throw new EditGuardError(
          "TARGET_CHANGED",
          `файл изменился с момента выбора области (редакция ${stale.revision}, сейчас ${doc.hash}) — перечитай фрагмент bsl_read и уточни область`,
        );
      }
    }

    const result = applyGuardedEdit({
      text: doc.text,
      startLine,
      endLine,
      method: methodName,
      oldString: args.old_string,
      newString: args.new_string,
      expectVersion: typeof args.expect_version === "string" && args.expect_version !== "" ? args.expect_version : null,
    });
    const written = writeDocument(file, result.text, doc);

    // MCP-вызов не проходит через PostToolUse, поэтому сдвиг области делаем здесь.
    if (activeScopes.length > 0) {
      const updated = activeScopes.map((scope) => {
        if (!sameFile(scope.file, file.absolute)) return scope;
        const shifted = shiftScope(scope, startLine, endLine, result.lineDelta);
        return { ...shifted, revision: written.hash };
      });
      writeState(SCOPE_CWD, updated, { source: "bsl_edit" });
    }

    return ok(
      `правка применена: ${doc.path} L${result.startLine}–L${result.endLine} (${result.lineDelta >= 0 ? "+" : ""}${result.lineDelta} стр., версия ${result.version})`,
      {
        path: doc.path,
        root: doc.root,
        startLine: result.startLine,
        endLine: result.endLine,
        lineDelta: result.lineDelta,
        version: result.version,
        removed: result.diff.removed,
        added: result.diff.added,
      },
    );
  }),
);

// ===================== инструменты панели (не модели) =====================

server.registerTool(
  "app_bootstrap",
  {
    title: "Состояние панели",
    description: "Внутренний инструмент панели: рабочая область, корни, конфиг, версия.",
    inputSchema: {},
  },
  wrap(async () => {
    const roots = rootsNow();
    const config = configNow();
    return ok(`Корней: ${roots.length}`, {
      workspace: WORKSPACE,
      version: VERSION,
      roots: rootDescriptors(roots),
      config,
      scope: scopeSnapshot(),
    });
  }),
);

server.registerTool(
  "app_roots",
  {
    title: "Корни кодовой базы",
    description: "Внутренний инструмент панели: актуальный список корней.",
    inputSchema: {},
  },
  wrap(async () => ok(`Корней: ${rootsNow().length}`, { roots: rootDescriptors(rootsNow()) })),
);

server.registerTool(
  "app_tree",
  {
    title: "Каталог дерева",
    description: "Внутренний инструмент панели: содержимое одного каталога (ленивая подгрузка).",
    inputSchema: {
      root: z.string().describe("Корень кодовой базы"),
      path: z.string().optional().describe("Путь каталога от корня"),
    },
  },
  wrap(async ({ root, path: rel }) => {
    const base = rootOf(root);
    const listing = listDirectory(base, rel ?? "");
    return ok(`${listing.path || "."}: ${listing.entries.length} записей`, { ...listing, root: base });
  }),
);

server.registerTool(
  "app_file",
  {
    title: "Файл модуля",
    description: "Внутренний инструмент панели: текст модуля, редакция, BOM/EOL, оглавление.",
    inputSchema: {
      root: z.string().describe("Корень кодовой базы"),
      path: z.string().describe("Путь от корня"),
    },
  },
  wrap(async ({ root, path: rel }) => {
    const base = rootOf(root);
    const file = assertModule(resolveInRoot(base, rel));
    const doc = readDocument(file, { maxBytes: MAX_UI_BYTES });
    return ok(`${doc.path}: ${doc.lines} стр., редакция ${doc.hash}`, {
      root: doc.root,
      path: doc.path,
      text: doc.text,
      hash: doc.hash,
      revision: doc.hash,
      mtime: doc.mtime,
      size: doc.size,
      bom: doc.bom,
      eol: doc.eol,
      lines: doc.lines,
      outline: doc.outline,
    });
  }),
);

server.registerTool(
  "app_file_meta",
  {
    title: "Метаданные файла",
    description: "Внутренний инструмент панели: hash/mtime/размер без полного чтения (поллинг изменений).",
    inputSchema: {
      root: z.string().describe("Корень кодовой базы"),
      path: z.string().describe("Путь от корня"),
    },
  },
  wrap(async ({ root, path: rel }) => {
    const base = rootOf(root);
    let file;
    try {
      file = assertModule(resolveInRoot(base, rel));
    } catch (error) {
      if (error instanceof PathPolicyError && (error.code === "FILE_NOT_FOUND" || error.code === "PATH_ESCAPE")) {
        return ok("файл отсутствует", { exists: false, path: rel });
      }
      throw error;
    }
    const info = fs.statSync(file.absolute);
    if (info.size > MAX_UI_BYTES) {
      return ok(`${file.path}: файл больше лимита панели`, {
        exists: true, root: file.root, path: file.path, hash: null, revision: null, mtime: info.mtimeMs, size: info.size, tooLarge: true,
      });
    }
    const doc = readDocument(file, { maxBytes: MAX_UI_BYTES });
    return ok(`${doc.path}: ${doc.hash}`, {
      exists: true,
      root: doc.root,
      path: doc.path,
      hash: doc.hash,
      revision: doc.hash,
      mtime: doc.mtime,
      size: doc.size,
    });
  }),
);

server.registerTool(
  "app_save",
  {
    title: "Сохранить модуль",
    description: "Внутренний инструмент панели: запись правки пользователя с сохранением BOM/EOL и проверкой expectHash.",
    inputSchema: {
      root: z.string().describe("Корень кодовой базы"),
      path: z.string().describe("Путь от корня"),
      text: z.string().describe("Новый текст (переводы строк \\n)"),
      expectHash: z.string().describe("Hash открытой версии"),
      force: z.boolean().optional().describe("Сохранить поверх чужого изменения (осознанное действие)"),
    },
  },
  wrap(async ({ root, path: rel, text, expectHash, force }) => {
    if (Buffer.byteLength(String(text), "utf8") > MAX_DOCUMENT_BYTES) {
      throw new PathPolicyError("FILE_TOO_LARGE", `текст больше ${Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024)} МБ`);
    }
    if (String(expectHash ?? "") === "" && force !== true) {
      throw new PathPolicyError("EXPECT_HASH_REQUIRED", "expectHash обязателен: без него нельзя отличить свою версию от чужой");
    }
    const base = rootOf(root);
    const file = assertModule(resolveInRoot(base, rel));
    const doc = readDocument(file);
    if (force !== true && expectHash !== doc.hash) {
      return fail(new PathPolicyError("FILE_CHANGED", "файл изменился на диске с момента открытия"), {
        currentHash: doc.hash,
        mtime: doc.mtime,
        size: doc.size,
      });
    }
    const written = writeDocument(file, text, doc);
    return ok(`сохранено: ${doc.path} (${written.hash})`, {
      root: base,
      path: doc.path,
      hash: written.hash,
      revision: written.hash,
      mtime: written.mtime,
      size: written.size,
      lines: String(text).split(/\r\n|\n/).length,
    });
  }),
);

server.registerTool(
  "app_search",
  {
    title: "Поиск по кодовой базе",
    description: "Внутренний инструмент панели: подстрока или регулярка по модулям корня/всех корней.",
    inputSchema: {
      root: z.string().optional(),
      query: z.string().min(1),
      regexp: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
  },
  wrap(async ({ root, query, regexp, limit }) => {
    const roots = root === undefined ? rootsNow() : [rootOf(root)];
    const result = searchCodebase(roots, {
      query,
      regexp: regexp === true,
      limit: Math.min(500, Math.max(1, Number(limit ?? 100))),
    });
    return ok(`${result.hits.length} совпадений в ${result.files} файлах${result.truncated ? " (обрезано)" : ""}`, result);
  }),
);

server.registerTool(
  "app_objects",
  {
    title: "Объекты 1С",
    description: "Внутренний инструмент панели: поиск объектов по синониму, имени и типу.",
    inputSchema: {
      root: z.string().optional(),
      query: z.string().min(1),
      limit: z.number().int().min(1).max(300).optional(),
    },
  },
  wrap(async ({ root, query, limit }) => {
    const roots = root === undefined ? rootsNow() : [rootOf(root)];
    const result = searchObjects(roots, { query, limit: Math.min(300, Math.max(1, Number(limit ?? 100))) });
    return ok(`${result.objects.length} объектов из ${result.scanned} просмотренных${result.truncated ? " (обрезано)" : ""}`, result);
  }),
);

server.registerTool(
  "app_definition",
  {
    title: "Определение вызова",
    description: "Внутренний инструмент панели: где объявлена цепочка ОбщийМодуль.Метод или Справочники.Объект.Метод.",
    inputSchema: {
      root: z.string().optional(),
      chain: z.string().describe("Точечная цепочка как в коде"),
    },
  },
  wrap(async ({ root, chain }) => {
    const roots = root === undefined ? rootsNow() : [rootOf(root)];
    const result = findDefinition(roots, chain);
    const summary = result.found
      ? `определение: ${result.path}:${result.line}`
      : `не найдено: ${result.reason}`;
    return ok(summary, result);
  }),
);

server.registerTool(
  "app_git_status",
  {
    title: "Изменения git",
    description: "Внутренний инструмент панели: изменённые файлы корня (только чтение).",
    inputSchema: {
      root: z.string().optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    },
  },
  wrap(async ({ root, limit }) => {
    const base = rootOf(root);
    const result = await gitChanges(base, { limit: Math.min(1000, Math.max(1, Number(limit ?? 400))) });
    const summary = result.available
      ? `${result.files.length} изменённых файлов${result.truncated ? " (обрезано)" : ""}`
      : `git: ${result.reason}`;
    return ok(summary, result);
  }),
);

server.registerTool(
  "app_git_diff",
  {
    title: "Сравнение с HEAD",
    description: "Внутренний инструмент панели: версия файла в HEAD и рабочая копия.",
    inputSchema: {
      root: z.string().optional(),
      path: z.string(),
      basePath: z.string().optional(),
    },
  },
  wrap(async ({ root, path: rel, basePath }) => {
    const base = rootOf(root);
    const result = await gitFileDiff(base, rel, { basePath: basePath ?? null });
    return ok(result.available ? `HEAD ${result.head ?? "?"}: ${rel}` : `git: ${result.reason}`, result);
  }),
);

server.registerTool(
  "app_config_get",
  {
    title: "Конфиг плагина",
    description: "Внутренний инструмент панели: текущий конфиг.",
    inputSchema: {},
  },
  wrap(async () => ok("конфиг", { config: configNow(), roots: rootDescriptors(rootsNow()) })),
);

server.registerTool(
  "app_config_set",
  {
    title: "Изменить конфиг",
    description: "Внутренний инструмент панели: корни, режим строгий/мягкий/без границ, палитра. Неизвестное значение — ошибка.",
    inputSchema: {
      config: z.object({
        roots: z.array(z.string()).optional(),
        enforcement: z.string().optional(),
        palette: z.string().optional(),
      }),
    },
  },
  wrap(async ({ config }) => {
    const previous = configNow();
    const normalized = normalizeConfig(config);
    const absoluteRoots = [];
    for (const root of normalized.roots) {
      const candidate = path.isAbsolute(root) ? root : path.resolve(WORKSPACE, root);
      let info;
      try {
        info = fs.statSync(candidate);
      } catch {
        throw new PathPolicyError("ROOT_INVALID", `корень не найден: ${candidate}`);
      }
      if (!info.isDirectory()) throw new PathPolicyError("ROOT_INVALID", `это не каталог: ${candidate}`);
      absoluteRoots.push(normalizeRoot(candidate));
    }
    const saved = saveConfig({ ...normalized, roots: absoluteRoots });
    // Область помнит режим, выбранный при её создании, и он приоритетнее
    // конфига. Без сброса переключение «Режим правок» не действовало бы на
    // уже приложенный фрагмент — именно так ограничение и «залипало».
    const cleared = saved.enforcement !== previous.enforcement ? clearScopes(SCOPE_CWD) : [];
    return ok(
      cleared.length > 0
        ? `конфиг сохранён, текущая область снята (${cleared.length})`
        : "конфиг сохранён",
      { config: saved, roots: rootDescriptors(rootsNow()), clearedScopes: cleared, scope: scopeSnapshot() },
    );
  }),
);

server.registerTool(
  "app_set_scope",
  {
    title: "Задать область правки",
    description: "Внутренний инструмент панели: фиксирует снимок области, которую пользователь приложил к запросу.",
    inputSchema: {
      root: z.string(),
      path: z.string(),
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
      mode: z.enum(["selection", "method", "file"]).optional(),
      method: z.string().optional(),
      directives: z.array(z.string()).optional(),
      exported: z.boolean().optional(),
      selectedText: z.string().optional(),
      comment: z.string().optional(),
      fingerprint: z.string().optional(),
      enforcement: z.string().optional().describe("Режим этого запроса: strict, soft или free"),
    },
  },
  wrap(async (args) => {
    const base = rootOf(args.root);
    const file = assertModule(resolveInRoot(base, args.path));
    const doc = readDocument(file);
    const enforcement = args.enforcement === undefined ? configNow().enforcement : args.enforcement;
    if (!isEnforcement(enforcement)) {
      throw new EditGuardError("ARGUMENT_INVALID", `неизвестный режим «${enforcement}»: ожидается strict, soft или free`);
    }
    let from = Math.min(args.startLine, args.endLine);
    let to = Math.max(args.startLine, args.endLine);
    let mode = args.mode ?? "selection";
    let method = args.method ?? null;
    let directives = Array.isArray(args.directives) ? args.directives.slice(0, 20) : [];
    let exported = args.exported === true;

    if (mode === "method") {
      const found = method !== null
        ? findMethod(doc.outline, method)
        : methodAtLine(doc.outline, from);
      if (found === undefined) throw new EditGuardError("METHOD_NOT_FOUND", `метод для строки ${from} не найден`);
      if (!found.closed) throw new EditGuardError("METHOD_UNCLOSED", `метод «${found.name}» не закрыт — область неоднозначна`);
      from = found.startLine;
      to = found.endLine;
      method = found.name;
      directives = found.directives;
      exported = found.exported;
    }

    if (from < 1 || from > doc.lines || to > doc.lines) {
      throw new EditGuardError("TARGET_INVALID", `диапазон ${from}–${to} вне файла (${doc.lines} строк)`);
    }
    if (to - from + 1 > 2000) {
      throw new EditGuardError("TARGET_TOO_LARGE", "выделено больше 2000 строк — приложите меньший фрагмент");
    }

    const targetText = sliceLines(doc.text, from, to);
    const scope = {
      file: file.absolute,
      path: doc.path,
      display: doc.path,
      root: base,
      startLine: from,
      endLine: to,
      mode,
      method,
      directives,
      exported,
      comment: String(args.comment ?? "").slice(0, 4000),
      selectedText: String(args.selectedText ?? targetText).slice(0, 100000),
      revision: doc.hash,
      fingerprint: typeof args.fingerprint === "string" && args.fingerprint !== "" ? args.fingerprint : fingerprint(targetText),
      enforcement,
      exists: true,
    };
    writeState(SCOPE_CWD, [scope], { source: "panel" });
    return ok(`область: ${doc.path} L${from}–L${to}${method ? `, метод ${method}` : ""}`, {
      ...scope,
      rootLabel: rootLabel(base),
      targetText,
      ttlMinutes: Math.round(SCOPE_TTL_MS / 60000),
    });
  }),
);

server.registerTool(
  "app_report_view",
  {
    title: "Состояние просмотра",
    description: "Внутренний инструмент панели: запоминает открытый файл и выделение для get_view.",
    inputSchema: {
      root: z.string().optional(),
      path: z.string(),
      startLine: z.number().int().min(1).nullable().optional(),
      endLine: z.number().int().min(1).nullable().optional(),
      text: z.string().optional(),
      cursor: z.object({ line: z.number().int().min(1), ch: z.number().int().min(0) }).nullable().optional(),
    },
  },
  wrap(async ({ root, path: rel, startLine, endLine, text, cursor }) => {
    view.root = root ?? "";
    view.path = rel;
    view.startLine = startLine ?? null;
    view.endLine = endLine ?? null;
    view.text = String(text ?? "").slice(0, 2000);
    view.cursor = cursor ?? null;
    view.at = new Date().toISOString();
    return ok(`вид: ${rel}`, { ok: true });
  }),
);

server.registerTool(
  "app_method_range",
  {
    title: "Границы метода",
    description: "Внутренний инструмент панели: границы метода, содержащего строку.",
    inputSchema: { root: z.string(), path: z.string(), line: z.number().int().min(1) },
  },
  wrap(async ({ root, path: rel, line }) => {
    const base = rootOf(root);
    const file = assertModule(resolveInRoot(base, rel));
    const doc = readDocument(file);
    const found = methodAtLine(doc.outline, line);
    if (found === undefined) return ok("метод не найден", { method: null });
    return ok(`метод ${found.name}: L${found.startLine}–L${found.endLine}`, {
      method: found.name,
      startLine: found.startLine,
      endLine: found.endLine,
      closed: found.closed,
      directives: found.directives,
      exported: found.exported,
    });
  }),
);

server.registerTool(
  "app_state_get",
  {
    title: "Память вида",
    description: "Внутренний инструмент панели: последний вид по корню (модуль, папки, курсор, буфер).",
    inputSchema: { root: z.string() },
  },
  wrap(async ({ root }) => {
    const base = rootOf(root);
    let state = readViewState(base);
    if (state === null) return ok("память вида пуста", { state: null });
    if (state.openPath !== null) {
      try {
        resolveInRoot(base, state.openPath);
      } catch {
        // Путь больше не разрешён — не воскрешаем его.
        state = { ...state, openPath: null, dirty: null, cursor: null };
      }
    }
    if (state.dirty !== null && state.dirty.path !== state.openPath) state = { ...state, dirty: null };
    return ok(`вид: ${state.openPath ?? "нет файла"}`, { state });
  }),
);

server.registerTool(
  "app_state_set",
  {
    title: "Запомнить вид",
    description: "Внутренний инструмент панели: сохранить вид по корню (эфемерно, вне проекта).",
    inputSchema: {
      root: z.string(),
      state: z.object({
        openPath: z.string().nullable().optional(),
        expanded: z.array(z.string()).optional(),
        cursor: z.object({ line: z.number().int().min(1), ch: z.number().int().min(0) }).nullable().optional(),
        scrollTop: z.number().optional(),
        outlineVisible: z.boolean().optional(),
        outlineShare: z.number().optional(),
        dirty: z.object({
          path: z.string(),
          text: z.string(),
          baseHash: z.string().optional(),
        }).nullable().optional(),
      }),
    },
  },
  wrap(async ({ root, state }) => {
    const base = rootOf(root);
    const saved = writeViewState(base, state ?? {});
    return ok("вид сохранён", { state: saved });
  }),
);

server.registerTool(
  "app_close_scope",
  {
    title: "Снять область",
    description: "Внутренний инструмент панели: снимает активную область правки и отключает ограничения правок до следующего приложенного фрагмента. Вызывается кнопкой панели и при её закрытии.",
    inputSchema: {},
  },
  wrap(async () => {
    const cleared = clearScopes(SCOPE_CWD);
    return ok(
      cleared.length === 0 ? "активной области нет" : "область снята: ограничения правок отключены",
      { scopes: [], cleared, scope: scopeSnapshot() },
    );
  }),
);

server.registerTool(
  "app_take_targets",
  {
    title: "Цели подсветки",
    description: "Внутренний инструмент панели: цели, переданные через show_in_viewer.",
    inputSchema: {},
  },
  wrap(async () => {
    const targets = pendingTargets.splice(0, pendingTargets.length);
    return ok(targets.length ? `${targets.length} набор(ов) целей` : "целей нет", { items: targets });
  }),
);

// ===================== совместимость с 0.3.3 =====================

server.registerTool(
  "list_modules",
  {
    title: "Список модулей BSL",
    description: "Перечисляет файлы .bsl/.os рабочей области. Для модели есть bsl_find; этот инструмент — для совместимости.",
    inputSchema: { query: z.string().optional(), root: z.string().optional() },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ query, root }) => {
    const roots = root === undefined ? rootsNow() : [rootOf(root)];
    const all = listModules(roots, 20000);
    const found = query && query.trim() ? searchModules(all, query, 300) : all.slice(0, 3000);
    return ok(`${found.length} модулей`, {
      modules: found.map((item) => ({ path: item.path, root: item.root, title: item.path, size: item.size })),
    });
  }),
);

server.registerTool(
  "open_document",
  {
    title: "Открыть модуль",
    description: "Открывает модуль в панели 1C Explorer. Возвращает путь и редакцию; текст — через bsl_read.",
    inputSchema: { path: z.string(), root: z.string().optional() },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: PANEL_URI } },
  },
  wrap(async ({ path: input, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    return ok(`Открыт ${doc.path}: ${doc.lines} стр., редакция ${doc.hash}`, {
      path: doc.path, root: doc.root, revision: doc.hash, hash: doc.hash, lines: doc.lines,
    });
  }),
);

server.registerTool(
  "read_document",
  {
    title: "Прочитать модуль",
    description: "Совместимость 0.3.3: текст файла .bsl с номерами строк. Для правки используйте bsl_read.",
    inputSchema: {
      path: z.string(),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
      root: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path: input, startLine, endLine, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    const from = Math.max(1, startLine ?? 1);
    const to = Math.min(doc.lines, endLine ?? doc.lines);
    return ok(`${doc.path} (${doc.hash}), строки ${from}-${to} из ${doc.lines}`, {
      path: doc.path,
      root: doc.root,
      revision: doc.hash,
      startLine: from,
      endLine: to,
      totalLines: doc.lines,
      text: numberedSlice(doc.text, from, to),
    });
  }),
);

server.registerTool(
  "search_document",
  {
    title: "Поиск по модулю",
    description: "Совместимость 0.3.3: подстрока в файле .bsl.",
    inputSchema: { path: z.string(), query: z.string().min(1), limit: z.number().int().min(1).max(200).optional(), root: z.string().optional() },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path: input, query, limit, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    const lines = doc.text.split(/\r\n|\n/);
    const found = [];
    const needle = query.toLowerCase();
    for (let index = 0; index < lines.length && found.length < (limit ?? 50); index += 1) {
      if (lines[index].toLowerCase().includes(needle)) {
        found.push({ line: index + 1, text: lines[index].trim().slice(0, 240) });
      }
    }
    return ok(`${found.length} совпадений в ${doc.path}`, { path: doc.path, root: doc.root, matches: found });
  }),
);

server.registerTool(
  "get_view",
  {
    title: "Что видит пользователь",
    description: "Возвращает открытый в панели файл и текущее выделение. Вызывайте, когда пользователь говорит «здесь».",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => {
    if (!view.path) return ok("Панель 1C Explorer не открыта или файл не выбран.", { ...view });
    return ok(`Открыт ${view.path}${view.startLine ? `, выделение ${view.startLine}-${view.endLine}` : ""}`, { ...view });
  }),
);

server.registerTool(
  "show_in_viewer",
  {
    title: "Показать в панели",
    description: "Открывает файл в панели и подсвечивает указанные диапазоны строк.",
    inputSchema: {
      path: z.string(),
      targets: z.array(z.object({
        startLine: z.number().int().min(1),
        endLine: z.number().int().min(1).optional(),
        quote: z.string().optional(),
      })).min(1).max(20),
      note: z.string().optional(),
      root: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: PANEL_URI } },
  },
  wrap(async ({ path: input, targets, note, root }) => {
    const file = assertModule(resolveFile(root === undefined ? rootsNow() : [rootOf(root)], input));
    const doc = readDocument(file);
    pendingTargets.length = 0;
    pendingTargets.push({ root: doc.root, path: doc.path, targets, note: note ?? "" });
    return ok(`Панель показывает ${doc.path}: ${targets.length} диапазон(ов)`, {
      root: doc.root, path: doc.path, revision: doc.hash, targets, note: note ?? "",
    });
  }),
);

// --- служебное ---

function readUi(relative) {
  return fs.readFileSync(path.join(UI_DIR, relative), "utf8");
}

const transport = new StdioServerTransport();
await server.connect(transport);

process.on("uncaughtException", (error) => {
  process.stderr.write(`1c-explorer server: ${error?.stack ?? error}\n`);
});

export { WORKSPACE, parseOutline, rootsNow };
