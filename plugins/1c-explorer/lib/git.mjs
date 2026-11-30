// Git-обзор только на чтение: какие файлы изменены и что было в HEAD.
// Git опционален: выгрузка 1С часто просто каталог, поэтому все функции
// отвечают «недоступно», а не бросают. Команды: status/show/rev-parse, без
// shell, с таймаутом и лимитом вывода. Корень может быть подкаталогом
// репозитория — пути переводятся repo↔root.

import { execFile } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { relative } from "node:path";

import { PathPolicyError, normalizeRoot, resolveUnderRoot } from "./paths.mjs";

const GIT_TIMEOUT_MS = 15000;
const GIT_MAX_BUFFER = 32 * 1024 * 1024;
export const MAX_GIT_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_STATUS_FILES = 400;
const NEGATIVE_CACHE_MS = 10000;

const repoCache = new Map();

// Текст результата дочернего процесса в любом виде, который отдал рантайм.
export function outputText(value) {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (value !== null && typeof value === "object" && typeof value.stdout === "string") return value.stdout;
  return null;
}

function git(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["-C", cwd, ...args],
        { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: "utf8", windowsHide: true },
        (error, stdout) => {
          if (error === null || error === undefined) {
            resolve(outputText(stdout));
            return;
          }
          const fromError = outputText(error.stdout);
          resolve(fromError !== null && fromError !== "" ? fromError : null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export async function repoRootOf(root) {
  const base = normalizeRoot(root);
  const cached = repoCache.get(base);
  const now = Date.now();
  if (cached !== undefined && (cached.repoRoot !== null || now - cached.at < NEGATIVE_CACHE_MS)) {
    return cached.repoRoot;
  }
  const stdout = await git(base, ["rev-parse", "--show-toplevel"]);
  const value = typeof stdout === "string" ? stdout.trim() : "";
  const resolved = value === "" ? null : normalizeRoot(canonicalPath(value));
  repoCache.set(base, { repoRoot: resolved, at: now });
  return resolved;
}

export function clearGitCache() {
  repoCache.clear();
}

function canonicalPath(value) {
  try {
    return realpathSync.native(value);
  } catch {
    return value;
  }
}

function relativePosix(base, target) {
  const rel = relative(canonicalPath(base), canonicalPath(target));
  return rel.split("\\").join("/");
}

function startsWithPath(value, prefix) {
  if (process.platform === "win32") return value.toLowerCase().startsWith(prefix.toLowerCase());
  return value.startsWith(prefix);
}

export function repoRelative(repoRoot, root, relPath) {
  const prefix = relativePosix(normalizeRoot(repoRoot), normalizeRoot(root));
  const clean = String(relPath).replace(/^\/+/, "");
  return prefix === "" ? clean : `${prefix}/${clean}`;
}

function rootRelative(repoRoot, root, repoPath) {
  const prefix = relativePosix(normalizeRoot(repoRoot), normalizeRoot(root));
  if (prefix === "") return repoPath;
  if (!startsWithPath(repoPath, `${prefix}/`)) return null;
  return repoPath.slice(prefix.length + 1);
}

function kindOf(index, worktree) {
  if (index === "?" || worktree === "?") return "untracked";
  if (index === "U" || worktree === "U" || (index === "A" && worktree === "A") || (index === "D" && worktree === "D")) {
    return "conflicted";
  }
  if (index === "R" || worktree === "R") return "renamed";
  if (index === "C" || worktree === "C") return "copied";
  if (index === "A" || worktree === "A") return "added";
  if (index === "D" || worktree === "D") return "deleted";
  return "modified";
}

export function parsePorcelain(stdout) {
  const entries = [];
  const parts = String(stdout).split("\0");
  let index = 0;
  while (index < parts.length) {
    const record = parts[index];
    index += 1;
    if (record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    const filePath = record.slice(3);
    let origPath = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      if (index < parts.length) {
        origPath = parts[index];
        index += 1;
      }
    }
    entries.push({
      path: filePath,
      origPath,
      index: x,
      worktree: y,
      kind: kindOf(x, y),
      staged: x !== " " && x !== "?",
      unstaged: y !== " " || x === "?",
    });
  }
  return entries;
}

// Изменённые файлы корня (root-relative).
export async function gitChanges(root, { limit = MAX_STATUS_FILES } = {}) {
  const base = normalizeRoot(root);
  const repoRoot = await repoRootOf(base);
  if (repoRoot === null) {
    return {
      available: false,
      root: base,
      repoRoot: null,
      files: [],
      truncated: false,
      reason: "этот корень не входит в git-репозиторий",
    };
  }
  const stdout = await git(base, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]);
  if (stdout === null) {
    return { available: false, root: base, repoRoot, files: [], truncated: false, reason: "git не отвечает" };
  }
  const parsed = parsePorcelain(stdout);
  const files = [];
  for (const entry of parsed) {
    const filePath = rootRelative(repoRoot, base, entry.path);
    if (filePath === null) continue;
    const origPath = entry.origPath === null ? null : rootRelative(repoRoot, base, entry.origPath);
    files.push({ ...entry, path: filePath, origPath });
    if (files.length >= limit) break;
  }
  files.sort((left, right) => left.path.localeCompare(right.path, "ru"));
  return {
    available: true,
    root: base,
    repoRoot,
    files,
    truncated: files.length >= limit && parsed.length > files.length,
    reason: null,
  };
}

function readText(absolute) {
  let info;
  try {
    info = statSync(absolute);
  } catch {
    return { exists: false, text: null, binary: false, tooLarge: false };
  }
  if (!info.isFile()) return { exists: false, text: null, binary: false, tooLarge: false };
  if (info.size > MAX_GIT_TEXT_BYTES) return { exists: true, text: null, binary: false, tooLarge: true };
  let bytes;
  try {
    bytes = readFileSync(absolute);
  } catch {
    return { exists: false, text: null, binary: false, tooLarge: false };
  }
  if (bytes.subarray(0, Math.min(bytes.length, 8000)).includes(0)) {
    return { exists: true, text: null, binary: true, tooLarge: false };
  }
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { exists: true, text: (bom ? bytes.subarray(3) : bytes).toString("utf8"), binary: false, tooLarge: false };
}

function checkedRepoPath(repoRoot, root, relPath) {
  if (typeof relPath !== "string" || relPath.trim() === "") {
    throw new PathPolicyError("PATH_REQUIRED", "не указан путь файла");
  }
  resolveUnderRoot(root, relPath.trim());
  return repoRelative(repoRoot, root, relPath.trim());
}

// Версия файла в HEAD и рабочая копия для сравнения и подсветки строк.
export async function gitFileDiff(root, relPath, { basePath = null } = {}) {
  const base = normalizeRoot(root);
  const repoRoot = await repoRootOf(base);
  if (repoRoot === null) {
    return { available: false, reason: "этот корень не входит в git-репозиторий", path: relPath, root: base };
  }
  const repoPath = checkedRepoPath(repoRoot, base, relPath);
  const headPath = basePath === null || basePath === "" ? repoPath : checkedRepoPath(repoRoot, base, basePath);

  const absolute = resolveUnderRoot(base, relPath);
  const current = readText(absolute);
  const head = await git(repoRoot, ["show", `HEAD:${headPath}`]);
  let baseText = null;
  let baseExists = false;
  let baseBinary = false;
  let baseTooLarge = false;
  if (head !== null) {
    baseExists = true;
    if (head.length > MAX_GIT_TEXT_BYTES) baseTooLarge = true;
    else if (head.includes("\u0000")) baseBinary = true;
    else baseText = head;
  }
  const headCommit = await git(repoRoot, ["rev-parse", "--short", "HEAD"]);
  return {
    available: true,
    root: base,
    path: relPath,
    repoRoot,
    head: headCommit === null ? null : headCommit.trim(),
    base: { exists: baseExists, text: baseText, binary: baseBinary, tooLarge: baseTooLarge },
    current: { exists: current.exists, text: current.text, binary: current.binary, tooLarge: current.tooLarge },
  };
}
