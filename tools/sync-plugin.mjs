#!/usr/bin/env node
// Синхронизирует локальную сборку плагина с установленной копией ZCode:
// копирует плагин в кэш, обновляет installed_plugins.json и кэш каталога.
// Нужен потому, что каталог локального маркетплейса кэшируется и кнопка
// обновления не всегда видна.
//
// Использование:
//   node tools/sync-plugin.mjs            # показать план
//   node tools/sync-plugin.mjs --apply    # выполнить
//   node tools/sync-plugin.mjs --apply --prune   # и удалить старые версии

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_DIR = path.join(REPO, "plugins", "1c-explorer");
const CATALOG = path.join(REPO, "marketplace.json");
const ZCODE = process.env.ZCODE_HOME || path.join(process.env.HOME || "", ".zcode", "cli", "plugins");
const INSTALLED = path.join(ZCODE, "installed_plugins.json");
const CACHE = path.join(ZCODE, "cache");

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const prune = args.has("--prune");

const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, ".zcode-plugin", "plugin.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
const entry = catalog.plugins.find((item) => item.name === manifest.name);
if (!entry) fail(`В marketplace.json нет плагина ${manifest.name}`);
if (entry.version !== manifest.version) {
  fail(`Версии расходятся: манифест ${manifest.version}, каталог ${entry.version}. Поднимите обе.`);
}

const marketName = catalog.name;
const target = path.join(CACHE, marketName, manifest.name, manifest.version);
const catalogCache = path.join(ZCODE, "marketplaces", marketName, "marketplace.json");

if (!fs.existsSync(INSTALLED)) fail(`Не найден ${INSTALLED}. Плагин ещё не установлен через ZCode.`);
const state = JSON.parse(fs.readFileSync(INSTALLED, "utf8"));
const installed = (state.plugins ?? []).find((item) => item.id === `${manifest.name}@${marketName}`);
if (!installed) fail(`Плагин ${manifest.name}@${marketName} не установлен. Сначала установите его в ZCode.`);

console.log(`Репозиторий: ${PLUGIN_DIR}`);
console.log(`Версия:      ${manifest.version}`);
console.log(`Установлено: ${installed.version} (${installed.installPath})`);
console.log(`Цель кэша:   ${target}`);
console.log(`Каталог:     ${catalogCache}`);

if (installed.version === manifest.version && fs.existsSync(target) && !args.has("--force")) {
  console.log("\nВерсия уже установлена. Для перезаписи добавьте --force.");
  process.exit(0);
}

if (!apply) {
  console.log("\nЭто план. Для выполнения: node tools/sync-plugin.mjs --apply");
  process.exit(0);
}

copyTree(PLUGIN_DIR, target);

if (fs.existsSync(catalogCache)) {
  fs.copyFileSync(CATALOG, catalogCache);
} else {
  fs.mkdirSync(path.dirname(catalogCache), { recursive: true });
  fs.copyFileSync(CATALOG, catalogCache);
}

installed.version = manifest.version;
installed.installPath = target;
installed.updatedAt = new Date().toISOString();
installed.cacheTransactionId = crypto.randomUUID();
fs.writeFileSync(INSTALLED, JSON.stringify(state, null, 1) + "\n", "utf8");

if (prune) {
  const versionsRoot = path.dirname(target);
  for (const name of fs.readdirSync(versionsRoot)) {
    const full = path.join(versionsRoot, name);
    if (full === target) continue;
    if (!/^\d+\.\d+\.\d+/.test(name)) continue;
    fs.rmSync(full, { recursive: true, force: true });
    console.log(`удалена старая версия ${name}`);
  }
}

console.log(`\nГотово: ${manifest.name} ${manifest.version} → ${target}`);
console.log("Полностью закройте и откройте ZCode, затем начните новый сеанс.");

function copyTree(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(from, src).split(path.sep).join("/");
      return rel !== "server/node_modules" && !rel.startsWith("server/node_modules/");
    },
  });
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
