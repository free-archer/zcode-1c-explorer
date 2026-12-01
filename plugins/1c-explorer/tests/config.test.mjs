import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG, configDir, configPath, loadConfig, normalizeConfig, saveConfig } from "../lib/config.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "1c-explorer-config-"));

test("по умолчанию strict, zcode, без явных корней", () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);
});

test("неизвестный режим и палитра — ошибка", () => {
  assert.throws(() => normalizeConfig({ enforcement: "hard" }), /enforcement/);
  assert.throws(() => normalizeConfig({ palette: "solarized" }), /palette/);
});

test("free — допустимый режим", () => {
  assert.equal(normalizeConfig({ enforcement: "free" }).enforcement, "free");
});

test("edt-dark — допустимая палитра", () => {
  assert.equal(normalizeConfig({ palette: "edt-dark" }).palette, "edt-dark");
});

test("edt-light — допустимая палитра", () => {
  assert.equal(normalizeConfig({ palette: "edt-light" }).palette, "edt-light");
});

test("корни нормализуются и не дублируются", () => {
  const config = normalizeConfig({ roots: ["/a/b/", "/a/b", "/c"] });
  assert.deepEqual(config.roots, ["/a/b", "/c"]);
});

test("save/load читают один и тот же JSON", () => {
  const file = path.join(dir, "config.json");
  saveConfig({ roots: ["/x"], enforcement: "soft", palette: "contrast" }, file);
  assert.deepEqual(loadConfig(file), { roots: ["/x"], enforcement: "soft", palette: "contrast" });
});

test("битый файл даёт значения по умолчанию", () => {
  const file = path.join(dir, "broken.json");
  fs.writeFileSync(file, "{не json", "utf8");
  assert.deepEqual(loadConfig(file), { ...DEFAULT_CONFIG, roots: [] });
});

test("configPath учитывает ZCODE_PLUGIN_DATA", () => {
  const env = { ZCODE_PLUGIN_DATA: dir };
  assert.equal(configDir(env), path.resolve(dir));
  assert.equal(configPath(env), path.join(path.resolve(dir), "config.json"));
});

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
