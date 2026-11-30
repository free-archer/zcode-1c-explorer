import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PathPolicyError, displayPath, isInside, normalizeRoot, resolveUnderRoot, selectRoot } from "../lib/paths.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-paths-"));
fs.mkdirSync(path.join(root, "src"), { recursive: true });
fs.writeFileSync(path.join(root, "src", "Module.bsl"), "Процедура А()\nКонецПроцедуры\n");

test("resolveUnderRoot: обычный путь", () => {
  const file = resolveUnderRoot(path.join(root, "src"), "Module.bsl");
  assert.equal(file, path.join(root, "src", "Module.bsl"));
});

test("resolveUnderRoot: .. запрещён", () => {
  assert.throws(
    () => resolveUnderRoot(path.join(root, "src"), "../secret"),
    (error) => error instanceof PathPolicyError && error.code === "PATH_ESCAPE",
  );
});

test("resolveUnderRoot: выход за корень запрещён", () => {
  assert.throws(
    () => resolveUnderRoot(path.join(root, "src"), "sub/../../x"),
    (error) => error instanceof PathPolicyError && error.code === "PATH_ESCAPE",
  );
});

test("isInside учитывает границу каталога", () => {
  assert.equal(isInside("/a/b", "/a/b/c"), true);
  assert.equal(isInside("/a/b", "/a/bc"), false);
  assert.equal(isInside("/a/b", "/a/b"), true);
});

test("selectRoot: индекс, путь, ошибка", () => {
  const roots = ["/a", "/b"];
  assert.equal(selectRoot(roots, 1), "/b");
  assert.equal(selectRoot(roots, "0"), "/a");
  assert.equal(selectRoot(roots, "/b"), "/b");
  assert.throws(
    () => selectRoot(roots, "/c"),
    (error) => error instanceof PathPolicyError && error.code === "ROOT_UNKNOWN",
  );
});

test("displayPath и normalizeRoot", () => {
  assert.equal(displayPath("/a/b/", "/a/b/c/d"), "c/d");
  assert.equal(normalizeRoot("/a/b/"), "/a/b");
  assert.equal(normalizeRoot("/"), "/");
});

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
