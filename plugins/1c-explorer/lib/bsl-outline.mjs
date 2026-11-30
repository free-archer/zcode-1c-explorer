// Оглавление модуля 1С: методы и области #Область с номерами строк (1-based).
//
// Правила намеренно строгие: метод открывает только строка, значимый текст
// которой начинается с Процедура/Функция; закрывает — первый КонецПроцедуры/
// КонецФункции. Незакрытый метод помечается closed: false — панель не выдаёт
// его за полноценную цель правки.

import { REGION_CLOSE, REGION_OPEN, lexDocument, significantText } from "./bsl-lexer.mjs";

export const METHOD_KINDS = { procedure: "Процедура", function: "Функция" };

const SIGNATURE = /^(?:(?:асинх|async)\s+)?(процедура|функция|procedure|function)\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(/iu;
const EXPORT_TAIL = /(?:^|\s)(экспорт|export)\s*$/iu;
const END_PROCEDURE = /^конецпроцедуры(?![\p{L}\p{N}_])/iu;
const END_FUNCTION = /^конецфункции(?![\p{L}\p{N}_])/iu;
const END_FUNCTION_ALIAS = /^end(?:procedure|function)(?![\p{L}\p{N}_])/iu;

// Разобрать весь модуль: методы, области, число строк.
export function parseOutline(text) {
  const rows = lexDocument(text);
  const methods = [];
  const regions = [];
  const openRegions = [];
  let current = null;
  let index = 0;

  while (index < rows.length) {
    const row = rows[index];
    const text1 = significantText(row);
    const lineNo = row.line;

    if (text1 === "") {
      index += 1;
      continue;
    }

    if (current !== null) {
      if (END_PROCEDURE.test(text1) || END_FUNCTION.test(text1) || END_FUNCTION_ALIAS.test(text1)) {
        current.endLine = lineNo;
        current.closed = true;
        current = null;
      }
      index += 1;
      continue;
    }

    const first = row.tokens.find((token) => token.type !== "comment");
    if (first !== undefined && first.start === 0 && (first.type === "string" || first.type === "queryKeyword")) {
      // Строка начинается внутри многострочной строки — это данные, не код.
      index += 1;
      continue;
    }
    const keyword = first === undefined ? "" : row.text.slice(first.start, first.end).toLowerCase();

    if (first?.type === "preprocessor" && REGION_OPEN.has(keyword)) {
      openRegions.push({
        name: text1.slice(first.end - first.start).trim(),
        startLine: lineNo,
        endLine: rows.length,
        depth: openRegions.length,
        closed: false,
      });
      regions.push(openRegions[openRegions.length - 1]);
      index += 1;
      continue;
    }
    if (first?.type === "preprocessor" && REGION_CLOSE.has(keyword)) {
      const closed = openRegions.pop();
      if (closed !== undefined) {
        closed.endLine = lineNo;
        closed.closed = true;
      }
      index += 1;
      continue;
    }

    const signature = SIGNATURE.exec(text1);
    if (signature !== null) {
      // Подпись может переноситься на несколько строк: копим до баланса скобок.
      let joined = text1;
      let cursor = index;
      while (countChar(joined, "(") > countChar(joined, ")") && cursor + 1 < rows.length) {
        cursor += 1;
        joined += ` ${significantText(rows[cursor])}`;
      }
      const parsed = parseSignature(joined, signature);
      if (parsed !== null) {
        const directives = collectDirectives(rows, index);
        current = {
          name: parsed.name,
          kind: parsed.kind,
          directives,
          exported: parsed.exported,
          params: parsed.params,
          startLine: directives.length > 0 ? index + 1 - directives.length : lineNo,
          signatureLine: lineNo,
          endLine: rows.length,
          closed: false,
          region: openRegions.map((region) => region.name),
        };
        methods.push(current);
      }
      index = cursor + 1;
      continue;
    }

    index += 1;
  }

  return { methods, regions, totalLines: rows.length };
}

function countChar(text, ch) {
  let count = 0;
  for (const current of text) if (current === ch) count += 1;
  return count;
}

function parseSignature(joined, signature) {
  const open = joined.indexOf("(", signature.index + signature[0].length - 1);
  let depth = 0;
  let close = -1;
  for (let pos = open; pos < joined.length; pos += 1) {
    if (joined[pos] === "(") depth += 1;
    else if (joined[pos] === ")") {
      depth -= 1;
      if (depth === 0) {
        close = pos;
        break;
      }
    }
  }
  if (close === -1) return null;
  const keyword = signature[1].toLowerCase();
  return {
    kind: keyword === "функция" || keyword === "function" ? "function" : "procedure",
    name: signature[2],
    params: joined.slice(open + 1, close).trim(),
    exported: EXPORT_TAIL.test(joined.slice(close + 1)),
  };
}

function collectDirectives(rows, signatureIndex) {
  const directives = [];
  for (let cursor = signatureIndex - 1; cursor >= 0; cursor -= 1) {
    const text = significantText(rows[cursor]);
    if (text === "") break;
    const first = rows[cursor].tokens.find((token) => token.type !== "comment");
    if (first?.type !== "annotation") break;
    directives.unshift(rows[cursor].text.slice(first.start, first.end));
  }
  return directives;
}

// Найти метод по имени (без учёта регистра, первый сверху).
export function findMethod(outline, name) {
  const wanted = String(name ?? "").trim().toLowerCase();
  if (wanted === "") return undefined;
  return outline.methods.find((method) => method.name.toLowerCase() === wanted);
}

// Метод, целиком содержащий строку (с учётом директив и закрытия).
export function methodAtLine(outline, lineNumber) {
  return outline.methods.find((method) => lineNumber >= method.startLine && lineNumber <= method.endLine);
}

// Вырезать диапазон строк (1-based, включительно) с EOL документа.
export function sliceLines(text, startLine, endLine) {
  const eol = String(text).includes("\r\n") ? "\r\n" : "\n";
  const lines = String(text).split(/\r\n|\n/);
  const from = Math.max(1, startLine);
  const to = Math.min(lines.length, endLine);
  if (to < from) return "";
  return lines.slice(from - 1, to).join(eol);
}

// Строка по смещению символа (1-based).
export function lineOfOffset(text, offset) {
  let line = 1;
  for (let pos = 0; pos < offset && pos < text.length; pos += 1) {
    if (text[pos] === "\n") line += 1;
  }
  return line;
}

// Диапазон свёртывания, начинающийся со строки: область важнее метода.
export function foldRangeFor(outline, lineNumber) {
  const region = outline.regions.find((entry) => entry.startLine === lineNumber);
  if (region !== undefined && region.endLine > lineNumber) {
    return { startLine: lineNumber, endLine: region.endLine };
  }
  const method = outline.methods.find(
    (entry) => entry.startLine === lineNumber || entry.signatureLine === lineNumber,
  );
  if (method !== undefined && method.endLine > lineNumber) {
    return { startLine: lineNumber, endLine: method.endLine };
  }
  return null;
}
