// Конфиг плагина: корни кодовой базы, режим правок и палитра подсветки.
// Свой JSON (не settings-сервис ZCode), читается на каждом вызове, поэтому
// переключатель в панели действует без перезапуска.
//
// Путь: каталог данных плагина ZCODE_PLUGIN_DATA, если он есть, иначе
// $TMPDIR/zcode-1c-explorer. В проект ничего не пишем.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ENFORCEMENT, isEnforcement } from "./bsl-context.mjs";

export const PALETTES = ["zcode", "contrast", "vscode-dark", "edt-dark", "edt-light", "light"];

export const DEFAULT_CONFIG = {
  roots: [],
  enforcement: ENFORCEMENT.strict,
  palette: "zcode",
};

export function configDir(env = process.env) {
  if (typeof env.ZCODE_PLUGIN_DATA === "string" && env.ZCODE_PLUGIN_DATA.trim() !== "") {
    return path.resolve(env.ZCODE_PLUGIN_DATA);
  }
  const base = env.TMPDIR || os.tmpdir();
  return path.join(base, "zcode-1c-explorer");
}

export function configPath(env = process.env) {
  return path.join(configDir(env), "config.json");
}

export function normalizeConfig(raw, { allowUnknown = false } = {}) {
  const value = raw !== null && typeof raw === "object" ? raw : {};
  const roots = [];
  if (value.roots !== undefined) {
    if (!Array.isArray(value.roots) || value.roots.some((root) => typeof root !== "string" || root.trim() === "")) {
      throw new Error("1c-explorer: config.roots должен быть массивом непустых строк");
    }
    for (const root of value.roots) {
      const normalized = root.replace(/[/\\]+$/, "") || "/";
      if (!roots.includes(normalized)) roots.push(normalized);
    }
  }
  const enforcement = value.enforcement === undefined ? DEFAULT_CONFIG.enforcement : value.enforcement;
  if (!isEnforcement(enforcement)) {
    if (!allowUnknown) throw new Error(`1c-explorer: config.enforcement должен быть "${ENFORCEMENT.strict}", "${ENFORCEMENT.soft}" или "${ENFORCEMENT.free}"`);
  }
  const palette = value.palette === undefined ? DEFAULT_CONFIG.palette : value.palette;
  if (!PALETTES.includes(palette) && !allowUnknown) {
    throw new Error(`1c-explorer: config.palette должен быть одним из: ${PALETTES.join(", ")}`);
  }
  return { roots, enforcement, palette };
}

export function loadConfig(file = configPath()) {
  try {
    return normalizeConfig(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { ...DEFAULT_CONFIG, roots: [] };
  }
}

export function saveConfig(config, file = configPath()) {
  const normalized = normalizeConfig(config);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}
