import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { clearGitCache, gitChanges, gitFileDiff, parsePorcelain } from "../lib/git.mjs";

let gitAvailable = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  gitAvailable = false;
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-git-"));
const src = path.join(workspace, "src");
fs.mkdirSync(src, { recursive: true });
fs.writeFileSync(path.join(src, "Module.bsl"), "Процедура А()\nКонецПроцедуры\n", "utf8");
fs.writeFileSync(path.join(src, "Old.bsl"), "Процедура Б()\nКонецПроцедуры\n", "utf8");

if (gitAvailable) {
  git(workspace, ["init", "-q"]);
  git(workspace, ["add", "."]);
  git(workspace, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);
  fs.writeFileSync(path.join(src, "Module.bsl"), "Процедура А()\n\tСообщить(1);\nКонецПроцедуры\n", "utf8");
  fs.writeFileSync(path.join(src, "New.bsl"), "Процедура В()\nКонецПроцедуры\n", "utf8");
  clearGitCache();
}

test("parsePorcelain: статусы и rename", () => {
  const entries = parsePorcelain(" M src/A.bsl\0?? src/B.bsl\0R  src/C.bsl\0src/Old.bsl\0");
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, "modified");
  assert.equal(entries[0].staged, false);
  assert.equal(entries[1].kind, "untracked");
  assert.equal(entries[2].kind, "renamed");
  assert.equal(entries[2].origPath, "src/Old.bsl");
});

test("gitChanges: корень — подкаталог репозитория", { skip: !gitAvailable }, async () => {
  const result = await gitChanges(src);
  assert.equal(result.available, true);
  assert.ok(result.repoRoot.endsWith(path.basename(workspace)));
  const modified = result.files.find((file) => file.path === "Module.bsl");
  assert.equal(modified.kind, "modified");
  const untracked = result.files.find((file) => file.path === "New.bsl");
  assert.equal(untracked.kind, "untracked");
  assert.equal(result.files.some((file) => file.path.startsWith("src/")), false);
});

test("gitFileDiff: версия HEAD и рабочая копия", { skip: !gitAvailable }, async () => {
  const result = await gitFileDiff(src, "Module.bsl");
  assert.equal(result.available, true);
  assert.match(result.base.text, /Процедура А/);
  assert.doesNotMatch(result.base.text, /Сообщить/);
  assert.match(result.current.text, /Сообщить/);
  assert.ok(result.head);
});

test("gitChanges: каталог без репозитория — штатное состояние", async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-nogit-"));
  clearGitCache();
  const result = await gitChanges(outside);
  assert.equal(result.available, false);
  assert.match(result.reason, /не входит в git/);
  fs.rmSync(outside, { recursive: true, force: true });
});

test.after(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});
