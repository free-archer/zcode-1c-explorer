#!/usr/bin/env node
// SessionStart (startup|resume|clear|fork): новый или другой чат не наследует
// область правки из прошлого чата. Иначе защита «залипала»: состояние области
// живёт на рабочую область, и UserPromptSubmit намеренно не сбрасывал её
// короткой репликой, а панель могла оставаться открытой и не получать teardown.
// compact не сбрасывает: это тот же разговор после сжатия контекста.

import fs from "node:fs";
import { clearScopes, readActiveScopes, scopeCwd } from "../../lib/scope-store.mjs";

function main() {
  const input = readInput();
  const cwd = scopeCwd(input.cwd ?? process.cwd());
  if (readActiveScopes(cwd).length === 0) return;
  clearScopes(cwd);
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
  process.stderr.write(`1c-explorer session-reset: ${error?.message ?? error}\n`);
}
process.exit(0);
