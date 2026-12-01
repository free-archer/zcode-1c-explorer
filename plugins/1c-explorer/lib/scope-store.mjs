// Состояние области правки на рабочую область (проект).
// Ключ — корень проекта, а не сеанс: панель MCP-сервера не знает session_id,
// а хуки и сервер должны видеть одну и ту же область.
// Каталог вне проекта: данные не попадают в репозиторий.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

// Область живёт ограниченное время: без ограничения она мешала бы следующей,
// уже не связанной задаче, а мгновенный сброс от любого сообщения снимал бы
// защиту на втором шаге работы с тем же фрагментом. 60 минут — как в DSH:
// сессия правки одного метода редко длиннее, а протухшая область опасна.
export const SCOPE_TTL_MS = 60 * 60 * 1000;

export function stateDir() {
  if (typeof process.env.ZCODE_PLUGIN_DATA === "string" && process.env.ZCODE_PLUGIN_DATA.trim() !== "") {
    return path.resolve(process.env.ZCODE_PLUGIN_DATA, "scope");
  }
  const base = process.env.TMPDIR || os.tmpdir();
  return path.join(base, "zcode-1c-explorer");
}

// Ключ области — рабочая область, одна для сервера и хуков. Хук получает cwd,
// но если окружение знает ZCODE_WORKSPACE_ROOT, он главнее: сервер MCP живёт
// именно в рабочей области, и разойдись ключи — защита перестала бы видеть цель.
export function scopeCwd(cwd) {
  const fromEnv = process.env.ZCODE_WORKSPACE_ROOT;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return path.resolve(fromEnv);
  return path.resolve(cwd || process.cwd());
}

export function workspaceKey(cwd) {
  const root = path.resolve(cwd || process.cwd());
  return crypto.createHash("sha256").update(root, "utf8").digest("hex").slice(0, 16);
}

export function statePath(cwd) {
  return path.join(stateDir(), `${workspaceKey(cwd)}.json`);
}

export function pendingPath(cwd) {
  return path.join(stateDir(), `${workspaceKey(cwd)}.pending.json`);
}

export function readState(cwd) {
  return readJson(statePath(cwd), { workspace: path.resolve(cwd || process.cwd()), scopes: [], updatedAt: null });
}

export function writeState(cwd, scopes, meta = {}) {
  writeJson(statePath(cwd), {
    workspace: path.resolve(cwd || process.cwd()),
    sessionId: meta.sessionId,
    source: meta.source,
    updatedAt: new Date().toISOString(),
    scopes,
  });
}

export function readActiveScopes(cwd) {
  const state = readState(cwd);
  const scopes = Array.isArray(state.scopes) ? state.scopes : [];
  if (scopes.length === 0) return [];
  const updatedAt = Date.parse(state.updatedAt ?? "");
  if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > SCOPE_TTL_MS) return [];
  return scopes;
}

// Явное снятие области: следующая правка не проверяется, пока пользователь
// не приложит новый фрагмент. Возвращает снятые области, чтобы UI показал,
// что именно перестало действовать (и не снимал «пустоту» молча).
export function clearScopes(cwd) {
  const state = readState(cwd);
  const scopes = Array.isArray(state.scopes) ? state.scopes : [];
  writeState(cwd, [], { source: "clear" });
  clearPending(cwd);
  return scopes;
}

export function readPending(cwd) {
  return readJson(pendingPath(cwd), null);
}

export function writePending(cwd, value) {
  writeJson(pendingPath(cwd), value);
}

export function clearPending(cwd) {
  try {
    fs.unlinkSync(pendingPath(cwd));
  } catch {
    // Файла нет — очищать нечего.
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}
