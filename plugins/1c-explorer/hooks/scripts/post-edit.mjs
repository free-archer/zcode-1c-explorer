#!/usr/bin/env node
// PostToolUse: после успешной правки сдвигает разрешённые строки, чтобы
// следующие изменения в той же задаче проверялись по актуальной нумерации.

import fs from "node:fs";
import { readPending, clearPending, readActiveScopes, scopeCwd, writeState } from "../../lib/scope-store.mjs";
import { isInside } from "../../lib/paths.mjs";
import { shiftScope } from "../../lib/range-guard.mjs";

function main() {
  const input = readInput();
  const cwd = scopeCwd(input.cwd ?? process.cwd());
  const sessionId = input.session_id ?? "unknown";
  const pending = readPending(cwd);
  clearPending(cwd);
  if (!pending) return;

  const failed = input.tool_response && typeof input.tool_response === "object"
    && (input.tool_response.is_error === true || input.tool_response.isError === true);
  if (failed) return;

  const scopes = readActiveScopes(cwd);
  if (scopes.length === 0) return;

  const updated = scopes.map((scope) => {
    if (!sameFile(scope.file, pending.file)) return scope;
    return shiftScope(scope, pending.editStart, pending.editEnd, pending.delta);
  });

  writeState(cwd, updated, { sessionId, source: "post-edit" });
}

function sameFile(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  return isInside(left, right) && isInside(right, left);
}

function readInput() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`1c-explorer post-edit: ${error?.message ?? error}\n`);
}
process.exit(0);
