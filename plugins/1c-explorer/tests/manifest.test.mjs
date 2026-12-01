import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(PLUGIN, "..", "..");
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, ".zcode-plugin", "plugin.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(path.join(REPO, "marketplace.json"), "utf8"));

// Имена иконок, которые панель навигации ZCode умеет рисовать. Неизвестное
// имя молча заменяется на puzzle, поэтому опечатку в манифесте видно только
// по иконке — проверяем здесь.
const NAV_ICONS = new Set([
  "activity", "bell", "bot", "chart-bar", "chart-pie", "pie-chart", "clock",
  "cpu", "database", "eye", "file-text", "gauge", "git-branch", "git-merge",
  "git-pull-request", "globe", "info", "layers", "list", "log-in", "log-out",
  "message-square", "puzzle", "sparkles", "terminal", "timer", "zap",
]);

test("версия манифеста совпадает с каталогом маркетплейса", () => {
  const entry = catalog.plugins.find((item) => item.name === manifest.name);
  assert.ok(entry, `в marketplace.json нет плагина ${manifest.name}`);
  assert.equal(entry.version, manifest.version);
});

test("surface панели объявлен с self-contained resourceUri", () => {
  const surfaces = manifest.ui?.surfaces ?? [];
  assert.equal(surfaces.length, 1);
  assert.equal(surfaces[0].id, "1c-explorer");
  assert.equal(surfaces[0].resourceUri, "ui://1c-explorer/panel.html");
  assert.equal(surfaces[0].availability, "session");
});

test("кнопка nav.primary открывает surface панели", () => {
  const nav = manifest.slots?.["nav.primary"] ?? [];
  assert.equal(nav.length, 1, "nav.primary принимает ровно один элемент на плагин");
  const item = nav[0];
  assert.equal(item.id, "1c-explorer");
  assert.deepEqual(item.target, { surface: "1c-explorer" });
  assert.ok(NAV_ICONS.has(item.icon), `иконка ${item.icon} не из реестра ZCode`);
  assert.ok(Number.isInteger(item.order));
});

test("слоты требуют валидного extension.engines.zcode", () => {
  const engines = manifest.extension?.engines?.zcode ?? "";
  assert.match(engines, /^\^?\d+\.\d+\.\d+$/);
  assert.ok(manifest.extension?.main === undefined, "код расширения не нужен для surface-кнопки");
});
