// Поиск границ метода BSL по номеру строки.
// Используется только для одного случая: пользователь оставил комментарий
// на строке объявления Процедура/Функция — тогда область правки расширяется
// до всего метода. Во всех остальных случаях область остаётся ровно той,
// которую передал просмотрщик: отличить клик по строке от выделения этой же
// строки по данным просмотрщика нельзя.

// \b в JavaScript работает только для латиницы, поэтому после кириллических
// ключевых слов граница проверяется явным классом символов.
const DECLARATION = /^\s*(?:(?:Асинх|Асинхронно|Async)\s+)?(Процедура|Функция|Procedure|Function)(?![0-9A-Za-zА-Яа-яЁё_])([^(]*)/i;
const END_MARKER = /^\s*(КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?![0-9A-Za-zА-Яа-яЁё_])/i;

export function isDeclarationLine(line) {
  return DECLARATION.test(stripStringsAndComments(String(line ?? "")));
}

export function findMethodAtLine(content, lineNumber) {
  if (typeof content !== "string" || !Number.isInteger(lineNumber) || lineNumber < 1) return null;
  const lines = content.split(/\r?\n/);
  if (lineNumber > lines.length) return null;

  const declLine = lines[lineNumber - 1];
  const decl = DECLARATION.exec(declLine);
  if (!decl) return null;

  const kind = /^(Процедура|Procedure)/i.test(decl[1]) ? "procedure" : "function";
  const name = methodName(decl[2]);
  if (!name) return null;

  const endLine = findEndLine(lines, lineNumber - 1, kind);
  if (!endLine) return null;

  return {
    startLine: lineNumber,
    endLine,
    name,
    kind,
  };
}

function findEndLine(lines, declarationIndex, kind) {
  const endRe = kind === "procedure"
    ? /^\s*(КонецПроцедуры|EndProcedure)(?![0-9A-Za-zА-Яа-яЁё_])/i
    : /^\s*(КонецФункции|EndFunction)(?![0-9A-Za-zА-Яа-яЁё_])/i;
  let depth = 0;
  for (let i = declarationIndex; i < lines.length; i += 1) {
    const line = stripStringsAndComments(lines[i]);
    if (DECLARATION.test(line)) depth += 1;
    if (endRe.test(line)) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return null;
}

function methodName(tail) {
  const withoutParams = tail.replace(/\(.*$/, "").trim();
  return withoutParams.split(/\s+/)[0] ?? "";
}

// Грубо убирает содержимое строковых литералов и комментариев, чтобы
// ключевые слова внутри них не считались объявлением или концом метода.
export function stripStringsAndComments(line) {
  let result = "";
  let inString = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inString) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          i += 1;
          continue;
        }
        inString = false;
      }
      result += " ";
      continue;
    }
    if (ch === '"') {
      inString = true;
      result += " ";
      continue;
    }
    if (ch === "/" && line[i + 1] === "/") break;
    result += ch;
  }
  return result;
}

// Метод, внутри которого находится строка (для явного действия
// «Выделить весь метод» по правой кнопке).
export function findEnclosingMethod(content, lineNumber) {
  if (typeof content !== "string" || !Number.isInteger(lineNumber) || lineNumber < 1) return null;
  const lines = content.split(/\r?\n/);
  if (lineNumber > lines.length) return null;
  for (let index = lineNumber - 1; index >= 0; index -= 1) {
    if (!isDeclarationLine(lines[index])) continue;
    const found = findMethodAtLine(content, index + 1);
    if (found && lineNumber >= found.startLine && lineNumber <= found.endLine) return found;
  }
  return null;
}
