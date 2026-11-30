// Безопасный доступ к рабочей области: только файлы .bsl внутри корня.
// Чтение ограничено по размеру, чтобы панель не зависла на огромном модуле.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_RENDER_BYTES = 2 * 1024 * 1024;
const IGNORED_DIRS = new Set([".git", "node_modules", ".zcode", ".idea", ".vscode", "build", "dist", "oscript"]);

export function workspaceRoot() {
  const root = process.env.ZCODE_WORKSPACE_ROOT || process.env.ZCODE_PROJECT_DIR || process.cwd();
  return fs.realpathSync(root);
}

export function safeResolve(input, root = workspaceRoot()) {
  if (typeof input !== "string" || input.trim() === "") throw new Error("Путь не указан.");
  const resolved = path.isAbsolute(input) ? path.normalize(input) : path.resolve(root, input);
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw new Error(`Файл не найден: ${input}`);
  }
  if (real !== root && !real.startsWith(root + path.sep)) {
    throw new Error(`Путь вне рабочей области: ${input}`);
  }
  if (path.extname(real).toLowerCase() !== ".bsl") {
    throw new Error(`Поддерживаются только файлы .bsl: ${input}`);
  }
  return real;
}

export function relativePath(file, root = workspaceRoot()) {
  return path.relative(root, file).split(path.sep).join("/");
}

export function listModules(root = workspaceRoot(), limit = 3000) {
  const found = [];
  const stack = [root];
  while (stack.length > 0 && found.length < limit) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (found.length >= limit) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        stack.push(full);
        continue;
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".bsl")) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          size = 0;
        }
        found.push({ path: relativePath(full, root), size });
      }
    }
  }
  found.sort((a, b) => a.path.localeCompare(b.path, "ru"));
  return found;
}

export function readModule(input, root = workspaceRoot()) {
  const file = safeResolve(input, root);
  const stat = fs.statSync(file);
  if (stat.size > MAX_RENDER_BYTES) {
    throw new Error(`Файл больше ${Math.round(MAX_RENDER_BYTES / 1024 / 1024)} МБ, панель его не откроет.`);
  }
  const content = fs.readFileSync(file, "utf8");
  return {
    file,
    display: relativePath(file, root),
    content,
    revision: crypto.createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16),
    size: stat.size,
  };
}

export function moduleTitle(display) {
  return display.split("/").slice(-2).join("/");
}
