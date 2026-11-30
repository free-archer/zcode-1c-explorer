// Граница файлового доступа плагина: корни кодовой базы, запрет `..`, выхода
// за корень и симлинков наружу. Любой путь из панели или инструмента
// разрешается здесь — никакого fs по сырому пути из запроса.
//
// Windows: realpath отдаёт C:\..., сравнение префиксов с / ломает всё,
// поэтому сравнение нормализует разделители и (только на Windows) регистр.

import { realpathSync } from "node:fs";
import { join } from "node:path";

export class PathPolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PathPolicyError";
    this.code = code;
  }
}

export function normalizeRoot(root) {
  if (typeof root !== "string" || root.trim() === "") {
    throw new PathPolicyError("ROOT_INVALID", "корень кодовой базы должен быть строкой");
  }
  return root.replace(/[/\\]+$/, "") || "/";
}

function comparablePath(value) {
  const posix = String(value).replace(/\\/g, "/");
  return process.platform === "win32" ? posix.toLowerCase() : posix;
}

// child равен parent или лежит под ним; разделители и (на Windows) регистр не важны.
export function isInside(parent, child) {
  const base = comparablePath(parent);
  const target = comparablePath(child);
  if (target === base) return true;
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return target.startsWith(prefix);
}

// Разрешить относительный путь под корнем. `..` отвергается явно, результат
// остаётся внутри корня, существующий путь проверяется через realpath (симлинк).
export function resolveUnderRoot(root, rel) {
  const base = normalizeRoot(root);
  const raw = typeof rel === "string" ? rel : "";
  const segments = raw.split(/[/\\]/).filter((segment) => segment !== "" && segment !== ".");
  for (const segment of segments) {
    if (segment === "..") {
      throw new PathPolicyError("PATH_ESCAPE", "переход вверх по дереву (..) запрещён");
    }
    if (segment.includes("\0")) {
      throw new PathPolicyError("PATH_INVALID", "недопустимые символы в пути");
    }
  }
  const absolute = segments.length === 0 ? base : join(base, ...segments);
  if (!isInside(base, absolute)) {
    throw new PathPolicyError("PATH_ESCAPE", "путь выходит за пределы корня кодовой базы");
  }
  let real;
  try {
    real = realpathSync(absolute);
  } catch {
    return absolute; // цели ещё нет: лексическая проверка выше достаточна
  }
  let realBase;
  try {
    realBase = realpathSync(base);
  } catch {
    return absolute;
  }
  if (!isInside(realBase, real)) {
    throw new PathPolicyError("PATH_ESCAPE", "символическая ссылка выводит за пределы корня");
  }
  return absolute;
}

// Выбрать корень по индексу или точному пути (панель возвращает то, что дал bootstrap).
export function selectRoot(roots, selector) {
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new PathPolicyError("ROOT_UNKNOWN", "не настроен ни один корень кодовой базы");
  }
  if (selector === undefined || selector === null || selector === "") return roots[0];
  const asIndex = typeof selector === "number" ? selector : /^\d+$/.test(String(selector)) ? Number(selector) : NaN;
  if (!Number.isNaN(asIndex)) {
    if (asIndex < 0 || asIndex >= roots.length) {
      throw new PathPolicyError("ROOT_UNKNOWN", `корень #${asIndex} не существует`);
    }
    return roots[asIndex];
  }
  const wanted = normalizeRoot(String(selector));
  const found = roots.find((root) => normalizeRoot(root) === wanted);
  if (found === undefined) {
    throw new PathPolicyError("ROOT_UNKNOWN", `корень ${wanted} не входит в список разрешённых`);
  }
  return found;
}

// Путь от корня в POSIX-виде — то, что видит панель.
export function displayPath(root, absolute) {
  const base = comparablePath(root);
  const target = comparablePath(absolute);
  if (target === base) return "";
  const prefix = base.endsWith("/") ? base : `${base}/`;
  if (!target.startsWith(prefix)) return String(absolute).replace(/\\/g, "/");
  return String(absolute).replace(/\\/g, "/").slice(prefix.length);
}

// Короткая метка корня для шапки: имя каталога (или полный путь для корня диска).
export function rootLabel(root) {
  const normalized = normalizeRoot(root).replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.length === 0 ? normalized : parts[parts.length - 1];
}
