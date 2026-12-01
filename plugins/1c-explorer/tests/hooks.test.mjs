import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { SCOPE_TTL_MS, readState } from "../lib/scope-store.mjs";

const plugin = path.resolve(import.meta.dirname, "..");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-hooks-"));
const data = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-hookdata-"));
fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
const moduleFile = path.join(workspace, "src", "Module.bsl");
fs.writeFileSync(moduleFile, [
  "Процедура Первая()",
  "\tА;",
  "КонецПроцедуры",
  "",
  "Процедура Вторая()",
  "\tБ;",
  "КонецПроцедуры",
  "",
].join("\n"), "utf8");

fs.writeFileSync(path.join(workspace, "src", "Annotated.bsl"), [
  "&НаСервере",
  "Процедура Аннотированная()",
  "КонецПроцедуры",
  "",
].join("\n"), "utf8");

const env = {
  ...process.env,
  ZCODE_PLUGIN_DATA: data,
  ZCODE_WORKSPACE_ROOT: workspace,
};
process.env.ZCODE_PLUGIN_DATA = data;
process.env.ZCODE_WORKSPACE_ROOT = workspace;

function run(script, input) {
  const result = spawnSync(process.execPath, [path.join(plugin, "hooks", "scripts", script)], {
    input: JSON.stringify(input),
    env,
    encoding: "utf8",
  });
  return { status: result.status, output: result.stdout.trim(), error: result.stderr.trim() };
}

function setEnforcement(value) {
  fs.writeFileSync(path.join(data, "config.json"), JSON.stringify({ enforcement: value, roots: [], palette: "zcode" }), "utf8");
}

setEnforcement("strict");

const commentPrompt = [
  "# Code comments:",
  "",
  "## Comment 1",
  "File: src/Module.bsl",
  "Side: R",
  "Lines: 1-3",
  "Selected text:",
  "```",
  "Процедура Первая()",
  "\tА;",
  "КонецПроцедуры",
  "```",
  "Comment:",
  "Добавь проверку",
].join("\n");

test("TTL области — 60 минут", () => {
  assert.equal(SCOPE_TTL_MS, 60 * 60 * 1000);
});

test("UserPromptSubmit: блок # Code comments задаёт область и инструкцию", () => {
  const result = run("prompt-scope.mjs", {
    session_id: "s1",
    cwd: workspace,
    prompt: commentPrompt,
  });
  assert.equal(result.status, 0, result.error);
  const payload = JSON.parse(result.output);
  assert.equal(payload.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(payload.hookSpecificOutput.additionalContext, /\[1c-explorer\]/);
  assert.match(payload.hookSpecificOutput.additionalContext, /строки 1-3/);
  assert.match(payload.hookSpecificOutput.additionalContext, /60 минут/);
  const state = readState(workspace);
  assert.equal(state.scopes.length, 1);
  assert.equal(state.scopes[0].file, moduleFile);
});

test("комментарий на строке объявления расширяется до метода с директивами", () => {
  const prompt = [
    "# Code comments:",
    "",
    "## Comment 1",
    "File: src/Annotated.bsl",
    "Side: R",
    "Lines: 2-2",
    "Selected text:",
    "```",
    "Процедура Аннотированная()",
    "```",
    "Comment:",
    "x",
  ].join("\n");
  const result = run("prompt-scope.mjs", { session_id: "s1", cwd: workspace, prompt });
  const payload = JSON.parse(result.output);
  assert.match(payload.hookSpecificOutput.additionalContext, /строки 1-3/);
  const state = readState(workspace);
  assert.equal(state.scopes[0].startLine, 1);
  assert.equal(state.scopes[0].endLine, 3);
  assert.equal(state.scopes[0].mode, "method");
  // Возвращаем область к основному модулю для следующих проверок.
  run("prompt-scope.mjs", { session_id: "s1", cwd: workspace, prompt: commentPrompt });
});

test("короткая реплика получает краткую привязку к цели", () => {
  const result = run("prompt-scope.mjs", {
    session_id: "s1",
    cwd: workspace,
    prompt: "добавь проверку здесь",
  });
  const payload = JSON.parse(result.output);
  assert.match(payload.hookSpecificOutput.additionalContext, /Сейчас привязано к:/);
  assert.match(payload.hookSpecificOutput.additionalContext, /Module\.bsl/);
});

test("strict: Edit вне области отклоняется", () => {
  const result = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: {
      file_path: moduleFile,
      old_string: "\tБ;",
      new_string: "\tВ;",
    },
  });
  assert.equal(result.status, 0, result.error);
  const payload = JSON.parse(result.output);
  assert.equal(payload.hookSpecificOutput.permissionDecision, "deny");
  assert.match(payload.hookSpecificOutput.permissionDecisionReason, /вне области/);
});

test("strict: Edit внутри области проходит", () => {
  const result = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: {
      file_path: moduleFile,
      old_string: "\tА;",
      new_string: "\tА;\n\tБ;",
    },
  });
  assert.equal(result.status, 0, result.error);
  assert.equal(result.output, "");
});

test("PostToolUse сдвигает область после правки", () => {
  const before = readState(workspace).scopes[0];
  const result = run("post-edit.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_response: { is_error: false },
  });
  assert.equal(result.status, 0, result.error);
  const after = readState(workspace).scopes[0];
  assert.equal(after.endLine, before.endLine + 1);
});

test("soft: тот же Edit разрешён, инструкция не обещает bsl_edit", () => {
  setEnforcement("soft");
  // Режим области фиксируется при приложении фрагмента: после смены
  // настройки прикладываем заново, как это сделает панель.
  const prompt = run("prompt-scope.mjs", {
    session_id: "s1",
    cwd: workspace,
    prompt: commentPrompt,
  });
  const payload = JSON.parse(prompt.output);
  assert.match(payload.hookSpecificOutput.additionalContext, /bsl_edit в мягком режиме недоступен/);
  const guard = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { file_path: moduleFile, old_string: "\tБ;", new_string: "\tВ;" },
  });
  assert.equal(guard.output, "");
  setEnforcement("strict");
});

test("free: Edit вне области разрешён, инструкция без границ", () => {
  setEnforcement("free");
  const prompt = run("prompt-scope.mjs", {
    session_id: "s1",
    cwd: workspace,
    prompt: commentPrompt,
  });
  const payload = JSON.parse(prompt.output);
  assert.match(payload.hookSpecificOutput.additionalContext, /Ограничений на правки нет/);
  assert.doesNotMatch(payload.hookSpecificOutput.additionalContext, /Изменять можно только/);
  assert.equal(readState(workspace).scopes[0].enforcement, "free");
  const guard = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { file_path: moduleFile, old_string: "\tБ;", new_string: "\tВ;" },
  });
  assert.equal(guard.output, "");
  const brief = run("prompt-scope.mjs", {
    session_id: "s1",
    cwd: workspace,
    prompt: "добавь проверку здесь",
  });
  assert.match(JSON.parse(brief.output).hookSpecificOutput.additionalContext, /Ограничений на правки нет/);
  setEnforcement("strict");
});

test("режим области сильнее конфига: free из диалога работает при strict", () => {
  // Область записана в free предыдущим тестом, конфиг уже strict.
  const guard = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { file_path: moduleFile, old_string: "\tБ;", new_string: "\tВ;" },
  });
  assert.equal(guard.output, "");
  // Новый фрагмент в strict снова включает технические границы.
  run("prompt-scope.mjs", { session_id: "s1", cwd: workspace, prompt: commentPrompt });
  const denied = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { file_path: moduleFile, old_string: "\tБ;", new_string: "\tВ;" },
  });
  assert.equal(JSON.parse(denied.output).hookSpecificOutput.permissionDecision, "deny");
});

test("нераспознанный путь при активной области — fail closed", () => {
  run("prompt-scope.mjs", { session_id: "s1", cwd: workspace, prompt: commentPrompt });
  const result = run("edit-guard.mjs", {
    session_id: "s1",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { old_string: "x", new_string: "y" },
  });
  const payload = JSON.parse(result.output);
  assert.equal(payload.hookSpecificOutput.permissionDecision, "deny");
  assert.match(payload.hookSpecificOutput.permissionDecisionReason, /не удалось определить файл/);
});

test("SessionStart нового чата снимает область", () => {
  run("prompt-scope.mjs", { session_id: "s1", cwd: workspace, prompt: commentPrompt });
  assert.equal(readState(workspace).scopes.length, 1);
  const reset = run("session-reset.mjs", { session_id: "s2", cwd: workspace, source: "startup" });
  assert.equal(reset.status, 0, reset.error);
  assert.equal(reset.output, "");
  assert.equal(readState(workspace).scopes.length, 0);
  // После снятия правка вне прежней области больше не отклоняется.
  const guard = run("edit-guard.mjs", {
    session_id: "s2",
    cwd: workspace,
    tool_name: "Edit",
    tool_input: { file_path: moduleFile, old_string: "\tБ;", new_string: "\tВ;" },
  });
  assert.equal(guard.status, 0, guard.error);
  assert.equal(guard.output, "");
});

test.after(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});
