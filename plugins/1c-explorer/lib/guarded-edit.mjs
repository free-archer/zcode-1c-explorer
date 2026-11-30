// Guarded-правка агента: граница цели — техническая, а не пожелание в промпте.
//
//   - замена выполняется ТОЛЬКО внутри целевого среза; байты снаружи
//     копируются как есть;
//   - old_string обязан встретиться ровно один раз внутри цели (иначе отказ с
//     отдельным кодом, если он есть в файле вне цели);
//   - структура модуля перепроверяется до записи: имя/вид/директивы метода не
//     меняются, методы не появляются и не исчезают, сдвиг только на delta;
//   - EOL и BOM файла сохраняются (запись — в codebase.writeDocument).
//
// Всё — чистые функции над текстом, поэтому правила проверяются тестами.

import { fingerprint } from "./bsl-context.mjs";
import { REGION_CLOSE, REGION_OPEN, lexDocument, significantText } from "./bsl-lexer.mjs";
import { parseOutline, sliceLines } from "./bsl-outline.mjs";

export class EditGuardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EditGuardError";
    this.code = code;
  }
}

function detectEol(text) {
  const crlf = (String(text).match(/\r\n/g) ?? []).length;
  const lf = (String(text).match(/[^\r]\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

// Счётчики структурных ключевых слов: закрывают дыру с объявлениями внутри
// тела метода, которые parseOutline намеренно не видит.
export function skeletonCounts(text) {
  const counts = { declarations: 0, terminators: 0, regionOpen: 0, regionClose: 0 };
  for (const row of lexDocument(text)) {
    const significant = significantText(row);
    if (significant === "") continue;
    const first = row.tokens.find((token) => token.type !== "comment");
    if (first !== undefined && first.start === 0 && (first.type === "string" || first.type === "queryKeyword")) {
      continue;
    }
    const word = first === undefined ? "" : significant.slice(0, first.end - first.start).toLowerCase();
    if (first?.type === "preprocessor" && REGION_OPEN.has(word)) {
      counts.regionOpen += 1;
      continue;
    }
    if (first?.type === "preprocessor" && REGION_CLOSE.has(word)) {
      counts.regionClose += 1;
      continue;
    }
    if (/^(?:(?:асинх|async)\s+)?(процедура|функция|procedure|function)(?![\p{L}\p{N}_])/iu.test(significant)) {
      counts.declarations += 1;
      continue;
    }
    if (/^(конецпроцедуры|конецфункции|endprocedure|endfunction)(?![\p{L}\p{N}_])/iu.test(significant)) {
      counts.terminators += 1;
    }
  }
  return counts;
}

export function skeletonProblem(before, after) {
  const labels = {
    declarations: "объявлений методов",
    terminators: "закрывающих КонецПроцедуры/КонецФункции",
    regionOpen: "открытий #Область",
    regionClose: "закрытий #КонецОбласти",
  };
  for (const key of Object.keys(labels)) {
    if (before[key] !== after[key]) {
      return `изменилось число ${labels[key]}: было ${before[key]}, стало ${after[key]}`;
    }
  }
  return null;
}

export function countOccurrences(haystack, needle) {
  if (needle === "") return 0;
  let count = 0;
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    count += 1;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return count;
}

export function diffSlices(before, after, eol = "\n") {
  const beforeLines = before.split(eol);
  const afterLines = after.split(eol);
  let prefix = 0;
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    removed: beforeLines.slice(prefix, beforeLines.length - suffix),
    added: afterLines.slice(prefix, afterLines.length - suffix),
    firstChangedLine: prefix,
  };
}

// Структурная проверка: сдвиг методов после цели на lineDelta разрешён,
// переименование/смена вида/появление/исчезновение — нет.
export function structuralProblem(before, after, methodName, lineDelta = 0, targetStart = Number.POSITIVE_INFINITY) {
  if (before.regions.length !== after.regions.length) {
    return `изменилось число областей: было ${before.regions.length}, стало ${after.regions.length}`;
  }
  if (before.methods.length !== after.methods.length) {
    return `изменилось число методов: было ${before.methods.length}, стало ${after.methods.length}`;
  }
  for (let index = 0; index < before.methods.length; index += 1) {
    const was = before.methods[index];
    const now = after.methods[index];
    if (was.name !== now.name) return `метод #${index + 1} переименован или исчез: «${was.name}» → «${now.name}»`;
    if (was.kind !== now.kind) return `метод «${was.name}» сменил вид: ${was.kind} → ${now.kind}`;
    const expectedStart = was.startLine > targetStart ? was.startLine + lineDelta : was.startLine;
    if (now.startLine !== expectedStart) {
      return `метод «${was.name}» сдвинулся с строки ${was.startLine} на ${now.startLine} (ожидалось ${expectedStart})`;
    }
  }
  if (methodName !== null) {
    const was = before.methods.find((method) => method.name === methodName);
    const now = after.methods.find((method) => method.name === methodName);
    if (was === undefined || now === undefined) return `метод «${methodName}» не найден после правки`;
    if (was.exported !== now.exported) return `у метода «${methodName}» изменился признак Экспорт`;
    if (was.directives.join(",") !== now.directives.join(",")) {
      return `у метода «${methodName}» изменились директивы: ${was.directives.join(",") || "—"} → ${now.directives.join(",") || "—"}`;
    }
  }
  return null;
}

// Применить одну правку внутри цели. Возвращает новый текст и новый диапазон.
export function applyGuardedEdit({ text, startLine, endLine, method = null, oldString, newString, expectVersion = null }) {
  const eol = detectEol(text);
  const lines = String(text).split(/\r\n|\n/);
  const from = Number(startLine);
  const to = Number(endLine);

  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || from > lines.length) {
    throw new EditGuardError("TARGET_INVALID", `некорректный диапазон цели: ${startLine}–${endLine} (в файле ${lines.length} строк)`);
  }
  if (typeof oldString !== "string" || oldString === "") {
    throw new EditGuardError("OLD_EMPTY", "old_string не может быть пустым");
  }
  if (typeof newString !== "string") {
    throw new EditGuardError("NEW_INVALID", "new_string должен быть строкой");
  }
  if (oldString === newString) {
    throw new EditGuardError("NO_CHANGE", "old_string и new_string совпадают — правка не нужна");
  }

  // Модель получает текст из bsl_read с \n, а файл может быть CRLF. Сверка и
  // замена идут в EOL файла, иначе правка на Windows не находит old_string.
  const oldNormalized = oldString.replace(/\r\n|\r/g, "\n").replace(/\n/g, eol);
  const newNormalized = newString.replace(/\r\n|\r/g, "\n").replace(/\n/g, eol);
  if (oldNormalized === newNormalized) {
    throw new EditGuardError("NO_CHANGE", "old_string и new_string совпадают — правка не нужна");
  }

  const boundedTo = Math.min(to, lines.length);
  const targetText = sliceLines(text, from, boundedTo);
  const version = fingerprint(targetText);

  if (expectVersion !== null && expectVersion !== undefined && expectVersion !== version) {
    throw new EditGuardError(
      "TARGET_CHANGED",
      `содержимое цели изменилось (ожидалась версия ${expectVersion}, сейчас ${version}) — перечитай фрагмент bsl_read и повтори правку`,
    );
  }

  const occurrences = countOccurrences(targetText, oldNormalized);
  if (occurrences === 0) {
    const outside = countOccurrences(text, oldNormalized);
    if (outside > 0) {
      throw new EditGuardError(
        "OLD_OUTSIDE_TARGET",
        `old_string встречается в файле ${outside} раз(а), но ни разу внутри цели L${from}–L${boundedTo} — правка вне цели запрещена`,
      );
    }
    // Модель могла прислать текст с другим EOL — проверяем и исходный вариант.
    const rawOccurrences = countOccurrences(targetText, oldString);
    if (rawOccurrences === 0) {
      throw new EditGuardError("OLD_NOT_FOUND", "old_string не найден внутри цели — сверь текст через bsl_read");
    }
  }
  if (occurrences > 1) {
    throw new EditGuardError(
      "OLD_AMBIGUOUS",
      `old_string встречается внутри цели ${occurrences} раза — добавь контекста, чтобы правка была однозначной`,
    );
  }

  const newTargetText = targetText.replace(oldNormalized, () => newNormalized);
  const newLines = newTargetText.split(/\r\n|\n/);
  const newText = [...lines.slice(0, from - 1), ...newLines, ...lines.slice(boundedTo)].join(eol);

  const lineDelta = newLines.length - (boundedTo - from + 1);
  const problem =
    skeletonProblem(skeletonCounts(text), skeletonCounts(newText))
    ?? structuralProblem(parseOutline(text), parseOutline(newText), method, lineDelta, from);
  if (problem !== null) {
    throw new EditGuardError("STRUCTURE_BROKEN", `правка ломает структуру модуля: ${problem}`);
  }

  return {
    text: newText,
    startLine: from,
    endLine: boundedTo + lineDelta,
    lineDelta,
    version: fingerprint(newTargetText),
    diff: diffSlices(targetText, newTargetText, eol),
  };
}
