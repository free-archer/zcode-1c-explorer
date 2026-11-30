#!/usr/bin/env node
// Собирает самодостаточный ui/panel.html: скрипт панели вместе с MCP Apps SDK
// и CodeMirror встраивается прямо в HTML. Песочница ZCode загружает текст
// ресурса, поэтому относительные import/src не работают.
//
// Зависимости панели лежат в server/node_modules (devDependencies): один
// npm install на весь плагин, бандл коммитится.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(UI, "..");
const SERVER = path.join(PLUGIN, "server");
const TEMPLATE = path.join(UI, "panel.template.html");
const ENTRY = path.join(UI, "panel.js");
const OUTPUT = path.join(UI, "panel.html");
const PLACEHOLDER = "<!--PANEL_SCRIPT-->";

const requireFromServer = createRequire(path.join(SERVER, "package.json"));
let esbuild;
try {
  esbuild = requireFromServer("esbuild");
} catch {
  console.error("Нет esbuild. Установите dev-зависимости: cd server && npm install");
  process.exit(1);
}

const tmp = path.join(os.tmpdir(), `1c-explorer-panel-${process.pid}.js`);
await esbuild.build({
  entryPoints: [ENTRY],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  logLevel: "warning",
  outfile: tmp,
  nodePaths: [path.join(SERVER, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});

const bundle = fs.readFileSync(tmp, "utf8").replace(/<\/script/gi, "<\\/script");
fs.rmSync(tmp, { force: true });

const template = fs.readFileSync(TEMPLATE, "utf8");
if (!template.includes(PLACEHOLDER)) {
  console.error(`В шаблоне нет ${PLACEHOLDER}`);
  process.exit(1);
}

// Функция-заменитель обязательна: в бандле встречаются $& и $', которые
// String.replace иначе трактует как подстановки.
const html = template.replace(PLACEHOLDER, () => `<script>\n${bundle}</script>`);
if (/<script[^>]+src=/.test(html) || /import\s+.*from\s+["']\.\//.test(html)) {
  console.error("В собранной панели остались внешние ссылки — песочница их не загрузит.");
  process.exit(1);
}

fs.writeFileSync(OUTPUT, html, "utf8");
console.log(`panel.html: ${(html.length / 1024).toFixed(0)} КБ`);
