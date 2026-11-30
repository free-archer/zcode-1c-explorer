import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTarget, fingerprint, renderFocusSection, renderPromptMessage, renderTargetBrief,
} from "../lib/bsl-context.mjs";

const text = ["строка 1", "строка 2", "строка 3"].join("\r\n");
const method = { name: "ПриОткрытии", directives: ["&НаКлиенте"], exported: true };

test("fingerprint стабилен и различает текст", () => {
  assert.equal(fingerprint("abc"), fingerprint("abc"));
  assert.notEqual(fingerprint("abc"), fingerprint("abd"));
  assert.match(fingerprint("abc"), /^[0-9a-f]{16}$/);
});

test("buildTarget: диапазон, код, версия, метод", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 2, endLine: 3, method, kind: "method" });
  assert.equal(target.startLine, 2);
  assert.equal(target.endLine, 3);
  assert.equal(target.code, "строка 2\r\nстрока 3");
  assert.equal(target.method, "ПриОткрытии");
  assert.deepEqual(target.directives, ["&НаКлиенте"]);
  assert.equal(target.exported, true);
  assert.equal(target.totalLines, 3);
});

test("buildTarget ограничивает строки файлом", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 0, endLine: 99 });
  assert.equal(target.startLine, 1);
  assert.equal(target.endLine, 3);
});

test("renderPromptMessage: маркер, файл, диапазон, версия, код и правила", () => {
  const target = buildTarget({ path: "src/Module.bsl", text, startLine: 2, endLine: 3, method, kind: "method" });
  const message = renderPromptMessage(target, { task: "добавь проверку", enforcement: "strict", rootLabel: "src" });
  assert.match(message, /\[1c-explorer\] цель правки/);
  assert.match(message, /файл: src\/Module\.bsl \(корень: src\)/);
  assert.match(message, /метод: ПриОткрытии \(&НаКлиенте\), Экспорт/);
  assert.match(message, /диапазон: L2–L3 \(2 стр\./);
  assert.match(message, /версия цели: [0-9a-f]{16}/);
  assert.match(message, /```bsl\nстрока 2\r\nстрока 3\n```/);
  assert.match(message, /Задача: добавь проверку/);
  assert.match(message, /bsl_edit/);
});

test("soft-режим не обещает bsl_edit", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 1, endLine: 1 });
  const message = renderPromptMessage(target, { task: "x", enforcement: "soft" });
  assert.match(message, /bsl_edit в этом режиме недоступен/);
  assert.doesNotMatch(message, /через bsl_edit\./);
});

test("free-режим: только адрес, код и задача — без правил правки", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 1, endLine: 2, method, kind: "method" });
  const message = renderPromptMessage(target, { task: "что тут происходит", enforcement: "free" });
  assert.match(message, /\[1c-explorer\] фрагмент кода/);
  assert.match(message, /файл: Module\.bsl/);
  assert.match(message, /диапазон: L1–L2/);
  assert.match(message, /```bsl\nстрока 1\r\nстрока 2\n```/);
  assert.match(message, /Задача: что тут происходит/);
  assert.doesNotMatch(message, /Правила работы|ТОЛЬКО ЭТОТ УЧАСТОК|bsl_edit|версия цели/);
});

test("free-режим: краткая привязка не ограничивает правки", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 2, endLine: 2, method, kind: "method" });
  const brief = renderTargetBrief(target, { enforcement: "free" });
  assert.match(brief, /режим free/);
  assert.match(brief, /Ограничений на правки нет/);
  assert.doesNotMatch(brief, /только в этом диапазоне/);
  const section = renderFocusSection(target, { enforcement: "free" });
  assert.match(section, /Режим: без границ \(free\)/);
});

test("секция промпта и краткая строка", () => {
  const target = buildTarget({ path: "Module.bsl", text, startLine: 2, endLine: 2, method, kind: "method" });
  const section = renderFocusSection(target, { enforcement: "strict", updatedAt: "12:31:04" });
  assert.match(section, /Текущая цель 1C Explorer/);
  assert.match(section, /Активный метод: ПриОткрытии/);
  assert.match(section, /Обновлено: 12:31:04/);
  const brief = renderTargetBrief(target, { enforcement: "strict" });
  assert.match(brief, /\[1c-explorer\] Сейчас привязано к: Module\.bsl, метод ПриОткрытии/);
});
