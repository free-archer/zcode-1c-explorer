// Память вида панели по корню кодовой базы, а не по сессии.
// Открытый модуль, раскрытые папки, курсор и несохранённый буфер переживают
// переключение сеансов и размонтирование панели. Хранение эфемерное: файл в
// $TMPDIR (или каталоге данных плагина), ключ — hash корня; в проект не пишем.
//
// Путь, который сервер больше не разрешает, не воскресает: bootstrap
// проверяет его через политику путей и отдаёт наружу только живой вид.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";

const MAX_BUFFER_BYTES = 1024 * 1024;
const MAX_EXPANDED = 2000;

function stateDir() {
  if (typeof process.env.ZCODE_PLUGIN_DATA === "string" && process.env.ZCODE_PLUGIN_DATA.trim() !== "") {
    return path.resolve(process.env.ZCODE_PLUGIN_DATA, "view");
  }
  return path.join(process.env.TMPDIR || os.tmpdir(), "zcode-1c-explorer", "view");
}

function keyOf(root) {
  return crypto.createHash("sha256").update(String(root), "utf8").digest("hex").slice(0, 16);
}

function fileOf(root) {
  return path.join(stateDir(), `${keyOf(root)}.json`);
}

export function viewStatePath(root) {
  return fileOf(root);
}

// Нормализовать присланное панелью состояние в безопасный вид.
export function sanitizeViewState(raw, root) {
  const value = raw !== null && typeof raw === "object" ? raw : {};
  const expanded = Array.isArray(value.expanded)
    ? [...new Set(value.expanded.filter((item) => typeof item === "string" && item !== "" && !item.includes("..")))]
      .slice(0, MAX_EXPANDED)
    : [];
  const cursor = value.cursor !== null && typeof value.cursor === "object"
    ? { line: Math.max(1, Number(value.cursor.line) || 1), ch: Math.max(0, Number(value.cursor.ch) || 0) }
    : null;
  let dirty = null;
  if (value.dirty !== null && typeof value.dirty === "object" && typeof value.dirty.path === "string" && typeof value.dirty.text === "string") {
    const text = value.dirty.text.length > MAX_BUFFER_BYTES ? value.dirty.text.slice(0, MAX_BUFFER_BYTES) : value.dirty.text;
    dirty = {
      path: value.dirty.path,
      text,
      baseHash: typeof value.dirty.baseHash === "string" ? value.dirty.baseHash : "",
    };
  }
  return {
    root: String(root),
    openPath: typeof value.openPath === "string" && value.openPath !== "" ? value.openPath : null,
    expanded,
    cursor,
    scrollTop: Math.max(0, Number(value.scrollTop) || 0),
    outlineVisible: value.outlineVisible !== false,
    outlineShare: Math.min(0.7, Math.max(0.22, Number(value.outlineShare) || 0.44)),
    dirty,
    updatedAt: new Date().toISOString(),
  };
}

export function readViewState(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(fileOf(root), "utf8"));
    return sanitizeViewState(parsed, root);
  } catch {
    return null;
  }
}

export function writeViewState(root, state) {
  const normalized = sanitizeViewState(state, root);
  const file = fileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(normalized), "utf8");
  return normalized;
}

export function clearViewState(root) {
  try {
    fs.unlinkSync(fileOf(root));
  } catch {
    // Файла нет — очищать нечего.
  }
}
