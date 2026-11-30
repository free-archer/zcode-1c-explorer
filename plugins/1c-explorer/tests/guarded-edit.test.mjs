import test from "node:test";
import assert from "node:assert/strict";
import { EditGuardError, applyGuardedEdit, skeletonCounts } from "../lib/guarded-edit.mjs";
import { fingerprint } from "../lib/bsl-context.mjs";

const text = [
  "Процедура Первая(А)",
  "\tСообщить(А);",
  "КонецПроцедуры",
  "",
  "Процедура Вторая(Б)",
  "\tСообщить(Б);",
  "КонецПроцедуры",
].join("\r\n");

function guardError(code, action) {
  try {
    action();
  } catch (error) {
    assert.equal(error instanceof EditGuardError, true);
    assert.equal(error.code, code);
    return;
  }
  assert.fail(`ожидался отказ ${code}`);
}

test("правка внутри цели проходит, EOL сохраняется", () => {
  const result = applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    method: "Первая",
    oldString: "\tСообщить(А);",
    newString: '\tСообщить("А");',
  });
  assert.match(result.text, /Сообщить\("А"\);/);
  assert.ok(result.text.includes("\r\n"));
  assert.equal(result.lineDelta, 0);
  assert.deepEqual(result.diff.removed, ["\tСообщить(А);"]);
});

test("old_string с \\n находится в CRLF-файле", () => {
  const result = applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "Процедура Первая(А)\n\tСообщить(А);",
    newString: "Процедура Первая(А)\n\tСообщить(А);\n\tВозврат;",
  });
  assert.match(result.text, /Возврат;\r\nКонецПроцедуры/);
  assert.equal(result.lineDelta, 1);
});

test("OLD_OUTSIDE_TARGET: фрагмент есть, но вне цели", () => {
  guardError("OLD_OUTSIDE_TARGET", () => applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "\tСообщить(Б);",
    newString: "\tСообщить(1);",
  }));
});

test("OLD_AMBIGUOUS: два вхождения внутри цели", () => {
  const repeated = "Процедура Тест()\n\tА;\n\tА;\nКонецПроцедуры\n";
  guardError("OLD_AMBIGUOUS", () => applyGuardedEdit({
    text: repeated,
    startLine: 1,
    endLine: 4,
    oldString: "\tА;",
    newString: "\tБ;",
  }));
});

test("TARGET_CHANGED: expect_version не совпал", () => {
  guardError("TARGET_CHANGED", () => applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "\tСообщить(А);",
    newString: "\tСообщить(Б);",
    expectVersion: "0000000000000000",
  }));
});

test("expect_version с версией из bsl_read проходит", () => {
  const target = text.split("\r\n").slice(0, 3).join("\r\n");
  applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "\tСообщить(А);",
    newString: "\tСообщить(Б);",
    expectVersion: fingerprint(target),
  });
});

test("STRUCTURE_BROKEN: переименование метода запрещено", () => {
  guardError("STRUCTURE_BROKEN", () => applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    method: "Первая",
    oldString: "Процедура Первая(А)",
    newString: "Процедура Другая(А)",
  }));
});

test("STRUCTURE_BROKEN: лишний КонецПроцедуры запрещён", () => {
  guardError("STRUCTURE_BROKEN", () => applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "\tСообщить(А);",
    newString: "\tСообщить(А);\nКонецПроцедуры",
  }));
});

test("вставка строк сдвигает методы после цели", () => {
  const result = applyGuardedEdit({
    text,
    startLine: 1,
    endLine: 3,
    oldString: "\tСообщить(А);",
    newString: "\tСообщить(А);\n\tСообщить(А);",
  });
  assert.equal(result.lineDelta, 1);
  assert.match(result.text, /КонецПроцедуры\r\n\r\nПроцедура Вторая/);
});

test("skeletonCounts считает объявления и области", () => {
  const counts = skeletonCounts("Процедура А()\nКонецПроцедуры\n#Область X\n#КонецОбласти");
  assert.deepEqual(counts, { declarations: 1, terminators: 1, regionOpen: 1, regionClose: 1 });
});
