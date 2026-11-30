// Кодовая база 1С: корни, разрешение путей, чтение/запись модулей, дерево,
// потоковый поиск, объекты метаданных и поиск определения вызова.
// Привилегированная часть плагина: все пути проходят paths.mjs.

import {
  chmodSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";

import { findMethod, parseOutline, sliceLines } from "./bsl-outline.mjs";
import { parseCallee } from "./bsl-navigation.mjs";
import { PathPolicyError, displayPath, isInside, normalizeRoot, resolveUnderRoot, rootLabel } from "./paths.mjs";
import { editDistance, normalize, translit } from "./search.mjs";

export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_UI_BYTES = 2 * 1024 * 1024;
export const MAX_TREE_FILES = 20000;
export const MAX_DEPTH = 12;

const IGNORED_DIRS = new Set([".git", "node_modules", ".zcode", ".idea", ".vscode", "build", "dist", "oscript", ".svn"]);

function isModuleFile(name) {
  return /\.(bsl|os)$/i.test(name);
}

// Корни: явные из конфига, затем <workspace>/src, затем workspace.
export function rootsFor(workspace, config) {
  const roots = [];
  const add = (candidate) => {
    if (typeof candidate !== "string" || candidate.trim() === "") return;
    let normalized = candidate.trim();
    if (!isAbsolute(normalized) && typeof workspace === "string" && workspace !== "") {
      normalized = join(workspace, normalized);
    }
    normalized = normalizeRoot(normalized);
    if (roots.some((root) => root === normalized)) return;
    try {
      if (!statSync(normalized).isDirectory()) return;
    } catch {
      return;
    }
    roots.push(normalized);
  };
  for (const root of config?.roots ?? []) add(root);
  if (typeof workspace === "string" && workspace !== "") {
    add(join(workspace, "src"));
    add(workspace);
  } else {
    add(join(process.cwd(), "src"));
    add(process.cwd());
  }
  return roots;
}

export function rootDescriptors(roots) {
  return roots.map((root, index) => ({ index, path: root, label: rootLabel(root) }));
}

// Разрешить путь: абсолютный — принадлежит одному из корней; относительный —
// первому корню, где файл существует.
export function resolveFile(roots, input) {
  if (typeof input !== "string" || input.trim() === "") {
    throw new PathPolicyError("PATH_REQUIRED", "не указан путь файла");
  }
  const candidate = input.trim();
  const attempts = [];
  if (isAbsolute(candidate)) {
    for (const root of roots) {
      const normalized = normalizeRoot(root);
      if (isInside(normalized, candidate)) {
        const rel = displayPath(normalized, candidate);
        attempts.push({ root: normalized, rel });
      }
    }
    if (attempts.length === 0) {
      throw new PathPolicyError("PATH_OUTSIDE_ROOTS", `файл вне разрешённых корней: ${candidate}`);
    }
  } else {
    const rel = candidate.replace(/\\/g, "/");
    for (const root of roots) attempts.push({ root: normalizeRoot(root), rel });
  }

  for (const attempt of attempts) {
    let absolute;
    try {
      absolute = resolveUnderRoot(attempt.root, attempt.rel);
    } catch (error) {
      if (error instanceof PathPolicyError && error.code === "PATH_ESCAPE") continue;
      throw error;
    }
    if (!existsSync(absolute)) continue;
    let info;
    try {
      info = statSync(absolute);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    const rel = displayPath(attempt.root, absolute);
    return { root: attempt.root, path: rel, absolute };
  }
  throw new PathPolicyError("FILE_NOT_FOUND", `файл не найден в кодовой базе: ${candidate}`);
}

// Разрешить путь строго в одном корне (панель пинит запросы к выбранному корню).
export function resolveInRoot(root, rel) {
  const absolute = resolveUnderRoot(root, rel);
  let info;
  try {
    info = statSync(absolute);
  } catch {
    throw new PathPolicyError("FILE_NOT_FOUND", `файл не найден: ${rel}`);
  }
  if (!info.isFile()) throw new PathPolicyError("FILE_NOT_FOUND", `это не файл: ${rel}`);
  return { root: normalizeRoot(root), path: displayPath(root, absolute), absolute };
}

export function hashOf(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex").slice(0, 16);
}

function detectEol(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/[^\r]\n/g) ?? []).length;
  return crlf >= lf ? "\r\n" : "\n";
}

// Прочитать модуль: текст без BOM, факты кодировки и оглавление.
export function readDocument(file, { maxBytes = MAX_DOCUMENT_BYTES } = {}) {
  const info = statSync(file.absolute);
  if (info.size > maxBytes) {
    throw new PathPolicyError("FILE_TOO_LARGE", `файл больше ${Math.round(maxBytes / 1024 / 1024)} МБ`);
  }
  const bytes = readFileSync(file.absolute);
  if (bytes.subarray(0, Math.min(bytes.length, 8000)).includes(0)) {
    throw new PathPolicyError("FILE_BINARY", "файл выглядит бинарным");
  }
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = (bom ? bytes.subarray(3) : bytes).toString("utf8");
  return {
    root: file.root,
    path: file.path,
    text,
    bom,
    eol: detectEol(text),
    lines: text === "" ? 1 : text.split(/\r\n|\n/).length,
    size: info.size,
    mtime: info.mtimeMs,
    hash: hashOf(text),
    outline: parseOutline(text),
  };
}

// Атомарная запись с сохранением BOM и EOL файла. Текст приходит с `\n`.
export function writeDocument(file, text, meta) {
  const eol = meta?.eol === "\r\n" ? "\r\n" : "\n";
  const normalized = String(text).replace(/\r\n|\r|\n/g, "\n").replace(/\n/g, eol);
  const payload = meta?.bom ? `\ufeff${normalized}` : normalized;
  const tmp = `${file.absolute}.tmp-${process.pid}-${Date.now()}`;
  let mode;
  try {
    mode = statSync(file.absolute).mode;
  } catch {
    mode = undefined;
  }
  try {
    writeFileSync(tmp, payload, "utf8");
    // temp+rename не должен менять права файла: иначе после сохранения
    // исполняемый или групповой бит исходника тихо теряется.
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, file.absolute);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Временного файла нет — чистить нечего.
    }
    throw error;
  }
  const info = statSync(file.absolute);
  // Hash считается по той же форме, которую вернёт readDocument: без BOM,
  // но с EOL файла. Иначе сохранение CRLF-модуля из панели (там всегда LF)
  // давало бы «файл изменился» на следующем же поллинге.
  return { hash: hashOf(normalized), mtime: info.mtimeMs, size: info.size };
}

// Нумерованный фрагмент для модели: `   12 | …`.
export function numberedSlice(text, startLine, endLine) {
  const body = sliceLines(text, startLine, endLine);
  if (body === "") return "";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return body
    .split(eol)
    .map((line, index) => `${String(startLine + index).padStart(5, " ")} | ${line}`)
    .join("\n");
}

// Один каталог дерева (ленивая подгрузка). Глубина ограничена MAX_DEPTH.
export function listDirectory(root, rel, { limit = 2000 } = {}) {
  const clean = String(rel ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const depth = clean === "" ? 0 : clean.split("/").length;
  if (depth > MAX_DEPTH) {
    throw new PathPolicyError("DEPTH_LIMIT", `глубже ${MAX_DEPTH} уровней дерево не раскрывается`);
  }
  const absolute = resolveUnderRoot(root, clean);
  let entries;
  try {
    entries = readdirSync(absolute, { withFileTypes: true });
  } catch {
    throw new PathPolicyError("DIR_NOT_FOUND", `каталог не найден: ${clean || "."}`);
  }
  const dirs = [];
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const childRel = clean === "" ? entry.name : `${clean}/${entry.name}`;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      dirs.push({ name: entry.name, type: "dir", path: childRel });
      continue;
    }
    if (entry.isFile() && isModuleFile(entry.name)) {
      let size = 0;
      try {
        size = statSync(join(absolute, entry.name)).size;
      } catch {
        size = 0;
      }
      files.push({ name: entry.name, type: "file", path: childRel, size });
    }
    if (dirs.length + files.length >= limit) break;
  }
  const collator = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
  dirs.sort((a, b) => collator.compare(a.name, b.name));
  files.sort((a, b) => collator.compare(a.name, b.name));
  return { path: clean, entries: [...dirs, ...files], truncated: dirs.length + files.length >= limit };
}

// Обход модулей с ограничением глубины и числа файлов. Останавливается по budget.
function walkModules(roots, visit) {
  const seenFiles = new Set();
  const seenDirs = new Set();
  let files = 0;
  let truncated = false;
  const walk = (root, rel, depth) => {
    if (truncated || depth > MAX_DEPTH) return;
    let real;
    try {
      real = realpathSync(resolveUnderRoot(root, rel));
    } catch {
      return;
    }
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(root, childRel, depth + 1);
        continue;
      }
      if (!entry.isFile() || !isModuleFile(entry.name)) continue;
      const absolute = join(root, childRel);
      if (seenFiles.has(absolute)) continue;
      seenFiles.add(absolute);
      files += 1;
      if (files > MAX_TREE_FILES) {
        truncated = true;
        return;
      }
      if (visit({ root, path: childRel, absolute }) === false) return;
    }
  };
  for (const root of roots) walk(normalizeRoot(root), "", 0);
  return { files, truncated };
}

// Список модулей всех корней (для инструмента list_modules и панели).
export function listModules(roots, limit = 5000) {
  const modules = [];
  walkModules(roots, (file) => {
    let size = 0;
    try {
      size = statSync(file.absolute).size;
    } catch {
      size = 0;
    }
    modules.push({ root: file.root, path: file.path, size });
    return modules.length < limit;
  });
  modules.sort((a, b) => a.path.localeCompare(b.path, "ru"));
  return modules;
}

// Найти объявления методов по имени (подстрока, без регистра) во всех корнях.
export function findMethods(roots, name, limit = 20) {
  const wanted = String(name ?? "").trim().toLowerCase();
  const hits = [];
  if (wanted === "") return hits;
  walkModules(roots, (file) => {
    let text;
    try {
      if (statSync(file.absolute).size > MAX_DOCUMENT_BYTES) return true;
      text = readFileSync(file.absolute, "utf8");
    } catch {
      return true;
    }
    if (!text.toLowerCase().includes(wanted)) return true;
    const outline = parseOutline(text);
    for (const method of outline.methods) {
      if (!method.name.toLowerCase().includes(wanted)) continue;
      hits.push({
        root: file.root,
        path: file.path,
        name: method.name,
        kind: method.kind,
        startLine: method.startLine,
        endLine: method.endLine,
        exported: method.exported,
      });
      if (hits.length >= limit) return false;
    }
    return true;
  });
  return hits;
}

// Потоковый поиск по коду: подстрока или регулярное выражение.
export function searchCodebase(roots, { query, regexp = false, limit = 100, maxFiles = 4000 } = {}) {
  const needle = typeof query === "string" ? query : "";
  if (needle === "") return { hits: [], truncated: false, files: 0 };
  let matcher = null;
  if (regexp) {
    try {
      matcher = new RegExp(needle, "iu");
    } catch (error) {
      throw new PathPolicyError("REGEX_INVALID", `некорректное регулярное выражение: ${error.message}`);
    }
  }
  const lowerNeedle = regexp ? "" : needle.toLowerCase();
  const hits = [];
  let truncated = false;
  const walked = walkModules(roots, (file) => {
    let text;
    try {
      if (statSync(file.absolute).size > MAX_DOCUMENT_BYTES) return true;
      text = readFileSync(file.absolute, "utf8");
    } catch {
      return true;
    }
    const lines = text.split(/\r\n|\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const matched = matcher === null ? line.toLowerCase().includes(lowerNeedle) : matcher.test(line);
      if (!matched) continue;
      hits.push({ root: file.root, path: file.path, line: index + 1, text: line.slice(0, 400) });
      if (hits.length >= limit) {
        truncated = true;
        return false;
      }
    }
    return true;
  });
  return { hits, truncated: truncated || walked.truncated, files: walked.files };
}

// Коллекции конфигурации → русский тип объекта.
export const OBJECT_COLLECTIONS = {
  Catalogs: "Справочник",
  Documents: "Документ",
  DocumentJournals: "Журнал документов",
  DataProcessors: "Обработка",
  Reports: "Отчёт",
  CommonModules: "Общий модуль",
  CommonForms: "Общая форма",
  CommonCommands: "Общая команда",
  CommonTemplates: "Общий макет",
  CommonPictures: "Общая картинка",
  CommonAttributes: "Общий реквизит",
  Enums: "Перечисление",
  Constants: "Константа",
  InformationRegisters: "Регистр сведений",
  AccumulationRegisters: "Регистр накопления",
  AccountingRegisters: "Регистр бухгалтерии",
  CalculationRegisters: "Регистр расчёта",
  ExchangePlans: "План обмена",
  ChartsOfAccounts: "План счетов",
  ChartsOfCharacteristicTypes: "План видов характеристик",
  ChartsOfCalculationTypes: "План видов расчёта",
  Subsystems: "Подсистема",
  Roles: "Роль",
  SessionParameters: "Параметр сеанса",
  Styles: "Стиль",
  StyleItems: "Элемент стиля",
  FunctionalOptions: "Функциональная опция",
  ScheduledJobs: "Регламентное задание",
  EventSubscriptions: "Подписка на событие",
  Tasks: "Задача",
  BusinessProcesses: "Бизнес-процесс",
  WebServices: "Web-сервис",
  HTTPServices: "HTTP-сервис",
  Sequences: "Последовательность",
  FilterCriteria: "Критерий отбора",
  SettingsStorages: "Хранилище настроек",
};

const OBJECT_META_MAX_BYTES = 512 * 1024;
const OBJECT_MODULES_MAX = 12;
const OBJECT_WALK_MAX = 400;

function objectMetadata(file) {
  let text;
  try {
    if (statSync(file).size > OBJECT_META_MAX_BYTES) return { name: null, synonym: null };
    text = readFileSync(file, "utf8");
  } catch {
    return { name: null, synonym: null };
  }
  const name = /<name>([^<]{1,200})<\/name>/i.exec(text)?.[1]?.trim() ?? null;
  const block = /<synonym>([\s\S]{0,400}?)<\/synonym>/i.exec(text)?.[1] ?? "";
  const synonym = block === ""
    ? null
    : /<(?:value|v8:content)>([^<]{1,200})<\/(?:value|v8:content)>/i.exec(block)?.[1]?.trim() ?? null;
  return { name, synonym };
}

function moduleFilesUnder(root, relative) {
  const found = [];
  let budget = OBJECT_WALK_MAX;
  const walk = (dirRelative) => {
    if (found.length >= OBJECT_MODULES_MAX || budget <= 0) return;
    budget -= 1;
    let entries;
    try {
      entries = readdirSync(resolveUnderRoot(root, dirRelative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= OBJECT_MODULES_MAX) return;
      if (entry.name.startsWith(".")) continue;
      const childRelative = `${dirRelative}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(childRelative);
        continue;
      }
      if (entry.isFile() && isModuleFile(entry.name)) found.push(childRelative);
    }
  };
  walk(relative);
  return found;
}

function rankModuleFiles(files, order) {
  const rank = (filePath) => {
    const base = filePath.slice(filePath.lastIndexOf("/") + 1).toLowerCase();
    const index = order.indexOf(base);
    return index < 0 ? order.length : index;
  };
  return [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "ru"));
}

function objectModules(root, relative) {
  return rankModuleFiles(moduleFilesUnder(root, relative), ["objectmodule.bsl", "managermodule.bsl", "module.bsl"]);
}

// Сравнение запроса с ключами объекта: регистр, ё, транслит, одна опечатка.
function fuzzyMatches(needle, keys) {
  const tokens = normalize(needle).split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((token) => {
    const latin = translit(token);
    return keys.some((key) => {
      if (key.includes(token) || (latin !== token && key.includes(latin))) return true;
      if (token.length < 4) return false;
      const tolerance = token.length >= 7 ? 2 : 1;
      return key.split(" ").some((word) => Math.abs(word.length - token.length) <= tolerance && editDistance(word, token) <= tolerance);
    });
  });
}

// Поиск объектов 1С по имени, синониму и типу.
export function searchObjects(roots, { query, limit = 100, maxObjects = 4000 } = {}) {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (needle === "") return { objects: [], truncated: false, scanned: 0 };
  const objects = [];
  const seen = new Set();
  let scanned = 0;
  let truncated = false;

  const visitCollection = (root, collection) => {
    let entries;
    try {
      entries = readdirSync(join(root, collection), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith(".") || entry.name === "Ext") continue;
      let name = entry.name;
      let metaFile = null;
      let objectDir = null;
      if (entry.isDirectory()) {
        objectDir = `${collection}/${entry.name}`;
        let inner = [];
        try {
          inner = readdirSync(join(root, objectDir));
        } catch {
          inner = [];
        }
        const descriptor = inner.find((file) => file.toLowerCase() === `${entry.name.toLowerCase()}.mdo`)
          ?? inner.find((file) => /\.mdo$/i.test(file));
        if (descriptor !== undefined) metaFile = `${objectDir}/${descriptor}`;
      } else if (entry.isFile() && /\.(mdo|xml)$/i.test(entry.name)) {
        name = entry.name.replace(/\.(mdo|xml)$/i, "");
        metaFile = `${collection}/${entry.name}`;
        try {
          if (statSync(join(root, collection, name)).isDirectory()) objectDir = `${collection}/${name}`;
        } catch {
          objectDir = null;
        }
      } else {
        continue;
      }
      scanned += 1;
      if (scanned > maxObjects) {
        truncated = true;
        return;
      }
      const meta = metaFile === null ? { name: null, synonym: null } : objectMetadata(join(root, metaFile));
      const shownName = meta.name ?? name;
      const synonym = meta.synonym;
      const type = OBJECT_COLLECTIONS[collection];
      const keys = [name, shownName, synonym ?? "", type, `${type}.${shownName}`].map((value) => normalize(value));
      if (!fuzzyMatches(needle, keys)) continue;
      const key = `${root}::${collection}::${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      objects.push({
        root,
        collection,
        type,
        name: shownName,
        synonym,
        path: objectDir ?? `${collection}/${name}`,
        kind: entry.isDirectory() ? "dir" : "file",
        modules: objectDir === null ? [] : objectModules(root, objectDir),
      });
      if (objects.length >= limit) {
        truncated = true;
        return;
      }
    }
  };

  for (const root of roots) {
    for (const collection of Object.keys(OBJECT_COLLECTIONS)) {
      if (truncated) break;
      visitCollection(normalizeRoot(root), collection);
    }
  }
  return { objects, truncated, scanned };
}

function findObjectDirectory(root, collection, name) {
  let entries;
  try {
    entries = readdirSync(resolveUnderRoot(root, collection), { withFileTypes: true });
  } catch {
    return null;
  }
  const wanted = name.toLowerCase();
  const match = entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === wanted);
  return match === undefined ? null : `${collection}/${match.name}`;
}

const MANAGER_MODULE_ORDER = ["managermodule.bsl", "objectmodule.bsl", "module.bsl"];
const COMMON_MODULE_ORDER = ["module.bsl"];

// Где объявлена точечная цепочка: общий модуль или модуль менеджера объекта.
export function findDefinition(roots, chain) {
  const callee = parseCallee(chain);
  if (callee === null) return { found: false, reason: "not-a-call" };
  if (callee.kind === "local") return { found: false, reason: "local" };
  const target = callee.kind === "module"
    ? {
      kind: "common",
      directory: "CommonModules",
      object: callee.module,
      label: callee.module,
      order: COMMON_MODULE_ORDER,
    }
    : {
      kind: "object",
      directory: callee.collection,
      object: callee.object,
      label: `${callee.collectionName}.${callee.object}`,
      order: MANAGER_MODULE_ORDER,
    };
  let missing = null;
  for (const root of roots) {
    const objectDir = findObjectDirectory(root, target.directory, target.object);
    if (objectDir === null) continue;
    const modules = rankModuleFiles(moduleFilesUnder(root, objectDir), target.order);
    if (modules.length === 0) continue;
    for (const relative of modules) {
      let document;
      try {
        document = readDocument(resolveFile([root], relative));
      } catch {
        continue;
      }
      const method = findMethod(document.outline, callee.name);
      if (method === undefined) continue;
      return {
        found: true,
        kind: target.kind,
        module: target.label,
        root,
        path: document.path,
        line: method.signatureLine,
        startLine: method.startLine,
        endLine: method.endLine,
        method: method.name,
        name: callee.name,
      };
    }
    missing ??= { root, path: modules[0] };
  }
  if (missing !== null) {
    return { found: false, reason: "method-not-found", module: target.label, root: missing.root, path: missing.path, method: callee.name };
  }
  return { found: false, reason: "module-not-found", module: target.label, method: callee.name };
}
