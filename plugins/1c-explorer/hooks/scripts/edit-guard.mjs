#!/usr/bin/env node
// PreToolUse: не даёт изменить файл вне области, которую пользователь
// приложил к запросу. Проверяются Edit, Write, ApplyPatch и очевидные
// записи через Bash. Полноценно перехватить любые способы записи через
// оболочку нельзя — это ограничение записано в README и спецификации.

import fs from "node:fs";
import path from "node:path";
import {
  changedRegion,
  countLines,
  findOccurrences,
  isInside,
  splitLines,
} from "../../lib/range-guard.mjs";
import { hunkRange, parseHunks, patchDelta, patchTextOf } from "../../lib/patch.mjs";
import { readActiveScopes, scopeCwd, writePending } from "../../lib/scope-store.mjs";
import { isInside as isPathInside } from "../../lib/paths.mjs";
import { loadConfig } from "../../lib/config.mjs";

const BASH_WRITE = /(>>?|\btee\b|\bsed\s+-i\b|\bperl\s+-i\b|\btruncate\b|\bmv\b|\bcp\b|\brm\b|\bdd\b|\bpython[0-9.]*\b|\bnode\b)/;

function main() {
  const input = readInput();
  const sessionId = input.session_id ?? "unknown";
  const cwd = scopeCwd(input.cwd ?? process.cwd());
  const tool = input.tool_name ?? input.toolName ?? "";
  const toolInput = input.tool_input ?? input.toolInput ?? {};

  // В мягком и свободном режимах границы держатся протоколом в промпте:
  // штатные инструменты должны работать, иначе режим не отличается от strict.
  // Режим запроса хранит область (переключатель в диалоге панели), конфиг —
  // значение по умолчанию для новых областей.
  const scopes = readActiveScopes(cwd);
  if (scopes.length === 0) return;
  const enforcement = scopes[0].enforcement ?? loadConfig().enforcement;
  if (enforcement !== "strict") return;

  if (tool === "Bash") {
    guardBash(scopes, toolInput, cwd);
    return;
  }

  const target = toolInput.file_path ?? toolInput.path ?? toolInput.filePath;
  if (typeof target !== "string" || target.length === 0) {
    // Инструмент правки без распознанного пути нельзя проверить — при активной
    // области отказываем, а не пропускаем вслепую.
    deny(`1c-explorer: не удалось определить файл правки в вызове ${tool || "инструмента"}. При активной области ${scopeList(scopes)} изменение не проверено и отклонено.`);
    return;
  }
  const file = path.isAbsolute(target) ? path.normalize(target) : path.resolve(cwd, target);
  // Область защищает только модули BSL/OS: markdown и конфиги рядом с кодом
  // не должны упираться в чужую цель.
  if (!/\.(bsl|os)$/i.test(file)) return;
  const fileScopes = scopes.filter((scope) => sameFile(scope.file, file));
  if (fileScopes.length === 0) {
    deny(`1c-explorer: правка вне разрешённой области. Запрос привязан к ${scopeList(scopes)}, а изменяется ${target}. Если нужен этот файл, попросите пользователя приложить к запросу нужный фрагмент или нажать «Снять ограничение» в панели 1C Explorer.`);
    return;
  }

  if (tool === "ApplyPatch") {
    guardPatch(fileScopes, file, toolInput, cwd);
    return;
  }

  if (tool === "Edit") {
    guardEdit(fileScopes, file, toolInput, cwd);
    return;
  }

  if (tool === "Write") {
    guardWrite(fileScopes, file, toolInput, cwd);
  }
}

function guardEdit(fileScopes, file, toolInput, cwd) {
  const oldString = toolInput.old_string ?? toolInput.oldString ?? toolInput.oldText;
  const newString = toolInput.new_string ?? toolInput.newString ?? toolInput.newText ?? "";
  if (typeof oldString !== "string" || oldString.length === 0) {
    deny("1c-explorer: не удалось определить заменяемый фрагмент Edit, поэтому область правки не проверена. Используйте Edit с old_string.");
    return;
  }

  const content = readFile(file);
  if (content === null) {
    deny("1c-explorer: файл области не читается, проверить границы правки невозможно.");
    return;
  }

  const occurrences = findOccurrences(content, oldString);
  if (occurrences.length === 0) return; // Edit сам сообщит, что строка не найдена.

  const inside = occurrences.filter((item) => fileScopes.some((scope) => isInside(scope, item.startLine, item.endLine)));
  const replaceAll = toolInput.replace_all === true || toolInput.replaceAll === true;

  if (inside.length === 0) {
    const lines = occurrences.map((item) => (item.startLine === item.endLine ? item.startLine : `${item.startLine}-${item.endLine}`)).join(", ");
    deny(`1c-explorer: заменяемый фрагмент находится в строках ${lines}, а разрешены ${scopeList(fileScopes)}. Правка вне области отклонена. Если нужно шире, попросите пользователя приложить новый фрагмент или нажать «Снять ограничение» в панели 1C Explorer.`);
    return;
  }

  if (replaceAll && inside.length !== occurrences.length) {
    deny(`1c-explorer: replace_all затронул бы ${occurrences.length - inside.length} вхождений вне разрешённой области (${scopeList(fileScopes)}). Уточните заменяемый фрагмент.`);
    return;
  }

  const chosen = inside[0];
  const delta = countLines(newString) - countLines(oldString);
  writePending(cwd, {
    file,
    editStart: chosen.startLine,
    editEnd: chosen.endLine,
    delta,
    at: new Date().toISOString(),
  });
}

function guardPatch(fileScopes, file, toolInput, cwd) {
  const text = patchTextOf(toolInput);
  if (!text) {
    deny("1c-explorer: патч не содержит строк @@, проверить область нельзя. Используйте Edit или Write.");
    return;
  }
  const hunks = parseHunks(text);
  if (hunks.length === 0) {
    deny("1c-explorer: в патче не найдено ни одного участка @@, проверить область нельзя. Используйте Edit или Write.");
    return;
  }

  const outside = [];
  for (const hunk of hunks) {
    const range = hunkRange(hunk);
    if (!fileScopes.some((scope) => isInside(scope, range.startLine, range.endLine))) outside.push(range);
  }
  if (outside.length > 0) {
    const shown = outside.map((range) => (range.startLine === range.endLine ? range.startLine : `${range.startLine}-${range.endLine}`)).join(", ");
    deny(`1c-explorer: патч затрагивает строки ${shown} вне разрешённой области ${scopeList(fileScopes)}. Применяйте изменения только внутри области или попросите пользователя снять ограничение в панели 1C Explorer.`);
    return;
  }

  const first = hunkRange(hunks[0]);
  writePending(cwd, {
    file,
    editStart: first.startLine,
    editEnd: first.endLine,
    delta: patchDelta(hunks),
    at: new Date().toISOString(),
  });
}

function guardWrite(fileScopes, file, toolInput, cwd) {
  const next = toolInput.content;
  if (typeof next !== "string") {
    deny("1c-explorer: не удалось прочитать новое содержимое Write, область правки не проверена.");
    return;
  }
  const previous = readFile(file);
  if (previous === null) {
    deny("1c-explorer: файл области не существует или не читается; создание нового файла вне области запрещено.");
    return;
  }

  const region = changedRegion(previous, next);
  if (!fileScopes.some((scope) => isInside(scope, region.startLine, region.endLine))) {
    deny(`1c-explorer: перезапись затрагивает строки ${region.startLine}-${region.endLine}, а разрешены ${scopeList(fileScopes)}. Правка вне области отклонена. Если нужно шире, попросите пользователя снять ограничение в панели 1C Explorer.`);
    return;
  }

  writePending(cwd, {
    file,
    editStart: region.startLine,
    editEnd: region.endLine,
    delta: countLines(next) - splitLines(previous).length,
    at: new Date().toISOString(),
  });
}

function guardBash(scopes, toolInput, cwd) {
  const command = toolInput.command ?? toolInput.cmd;
  if (typeof command !== "string" || !BASH_WRITE.test(command)) return;
  const mentioned = scopes.filter((scope) => {
    const base = path.basename(scope.file);
    return command.includes(scope.file) || command.includes(scope.display) || command.includes(base);
  });
  if (mentioned.length === 0) return;
  deny(`1c-explorer: изменение ${mentioned[0].display} через оболочку нельзя проверить по строкам. Используйте Edit и разрешённую область ${scopeList(mentioned)} или попросите пользователя снять ограничение в панели 1C Explorer.`);
}

function scopeList(scopes) {
  return scopes
    .map((scope) => {
      const lines = scope.startLine === scope.endLine ? scope.startLine : `${scope.startLine}-${scope.endLine}`;
      return `${scope.display}:${lines}`;
    })
    .join(", ");
}

function sameFile(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  return isPathInside(left, right) && isPathInside(right, left);
}

function readFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function deny(message) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: message,
    },
  }));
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
  process.stderr.write(`1c-explorer edit-guard: ${error?.message ?? error}\n`);
}
process.exit(0);
