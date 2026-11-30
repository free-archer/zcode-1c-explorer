// Лексер 1С/BSL — единый источник классификации для панели, сервера и тестов.
// Чистые функции без зависимостей: браузер строит по ним подсветку CodeMirror,
// сервер ищет методы и проверяет структуру модуля.
//
// Правила: ключевые слова (рус/англ), комментарии //, строки с "" и
// многострочным продолжением, даты '20240101', числа, #Область/#Если,
// аннотации &НаКлиенте. Внутри строки, начинающейся с ВЫБРАТЬ/SELECT, повторно
// размечаются ключевые слова языка запросов.

export const KEYWORDS = new Set([
  // определения
  "процедура", "функция", "конецпроцедуры", "конецфункции", "перем", "знач", "экспорт",
  "асинх", "новый", "неопределено", "истина", "ложь", "null", "undefined",
  "procedure", "function", "endprocedure", "endfunction", "var", "val", "export",
  "async", "new", "true", "false",
  // управление
  "если", "тогда", "иначе", "иначеесли", "конецесли", "для", "каждого", "из", "по",
  "цикл", "конеццикла", "пока", "продолжить", "прервать", "возврат",
  "попытка", "исключение", "конецпопытки", "вызватьисключение", "перейти", "выполнить",
  "ждать", "добавитьобработчик",
  "if", "then", "else", "elsif", "endif", "for", "each", "in", "to", "do", "enddo",
  "while", "continue", "break", "return", "try", "except", "endtry", "raise", "goto",
  "execute", "await",
]);

// Эти ключевые слова читаются как операторы (НЕ, И, ИЛИ).
export const OPERATOR_KEYWORDS = new Set(["не", "и", "или", "not", "and", "or"]);

export const REGION_OPEN = new Set(["#область", "#region"]);
export const REGION_CLOSE = new Set(["#конецобласти", "#endregion"]);

export const PREPROCESSOR = new Set([
  "#если", "#тогда", "#иначе", "#конецесли", "#вставить", "#конецвставки",
  "#удаление", "#конецудаления", "#использовать", "#конециспользования",
  "#if", "#then", "#else", "#endif", "#insert", "#endinsert", "#delete", "#enddelete",
]);

export const QUERY_KEYWORDS = new Set([
  "выбрать", "из", "где", "сгруппировать", "упорядочить", "по", "имеющие",
  "объединить", "все", "различные", "первые", "как", "внутреннее", "левое",
  "правое", "полное", "соединение", "в", "не", "и", "или", "для", "изменения",
  "выбор", "когда", "тогда", "иначе", "конец", "добавить", "удалить",
  "истина", "ложь", "неопределено", "null",
  "select", "from", "where", "group", "order", "having", "union", "all", "distinct",
  "top", "as", "inner", "left", "right", "full", "join", "on", "in", "not", "and",
  "or", "for", "update", "case", "when", "then", "else", "end", "insert", "delete",
  "into", "values", "true", "false", "undefined",
]);

const QUERY_START = /^\s*(?:выбрать|select)(?![\p{L}\p{N}_])/iu;

// Знаки и операторы — две роли для подсветки. Знаки: "()", "[]", "{}", "<>".
// Операторы: "=", "<", ">", "<=", ">=", "+", "-", "*", "/". Запятые, точки и
// двоеточия остаются пунктуацией.
const SIGN_PUNCT = new Set(["(", ")", "[", "]", "{", "}"]);
const OPERATOR_PUNCT = new Set(["=", "<", ">", "+", "-", "*", "/"]);

// Имена процедур/функций объявляются сразу после этих ключевых слов.
const ROUTINE_DECLARATION = new Set(["процедура", "функция", "procedure", "function"]);
// После Новый идёт имя типа, даже если за ним стоит "(".
const NEW_KEYWORD = new Set(["новый", "new"]);

// Состояние переносится через границу строки: незакрытая строка и запрос.
export function createLexerState() {
  return { inString: false, inQuery: false };
}

function isLetter(ch) {
  if (ch === undefined) return false;
  return /[\p{L}_]/u.test(ch);
}

function isWordPart(ch) {
  if (ch === undefined) return false;
  return /[\p{L}\p{N}_]/u.test(ch);
}

// Роль идентификатора только для подсветки; разбор структуры модуля идёт по
// типам токенов и от ролей не зависит. Эвристики потоковые, по одной строке:
//   routine  — имя сразу после Процедура/Функция;
//   type     — после Новый или после ":" вне скобок (объявление переменной);
//   call     — перед "(" (вызов метода);
//   plain    — имя области сразу после #Область;
//   variable — всё остальное.
function roleOfIdentifier(tokens, line, end, parenDepth) {
  const prev = tokens[tokens.length - 1];
  if (prev?.type === "preprocessor") return "plain";
  if (prev?.type === "keyword" && ROUTINE_DECLARATION.has(line.slice(prev.start, prev.end).toLowerCase())) {
    return "routine";
  }
  if (prev?.type === "keyword" && NEW_KEYWORD.has(line.slice(prev.start, prev.end).toLowerCase())) {
    return "type";
  }
  if (prev?.type === "punct" && parenDepth === 0 && line.slice(prev.start, prev.end) === ":") {
    return "type";
  }
  let next = end;
  while (next < line.length && (line[next] === " " || line[next] === "\t")) next += 1;
  return line[next] === "(" ? "call" : "variable";
}

// Одна строка исходника → токены. Типы: comment, string, queryKeyword, date,
// number, keyword, operatorKeyword, annotation, preprocessor, punct, operator,
// sign, а также роли идентификаторов для подсветки: routine, type, call,
// plain, variable.
export function lexLine(text, state = createLexerState()) {
  const tokens = [];
  const line = text.endsWith("\r") ? text.slice(0, -1) : text;
  let pos = 0;
  // Скобки нужны ролям: ":" на верхнем уровне — объявление типа, ":" внутри
  // вызова — имя именованного аргумента.
  let parenDepth = 0;

  if (state.inString) {
    const scanned = scanStringBody(line, 0);
    pushStringTokens(tokens, line, 0, scanned.end, state.inQuery, scanned.contentStart, scanned.contentEnd);
    state.inString = !scanned.closed;
    if (scanned.closed) state.inQuery = false;
    pos = scanned.end;
  }

  while (pos < line.length) {
    const ch = line[pos];

    if (ch === " " || ch === "\t") {
      pos += 1;
      continue;
    }

    if (ch === "/" && line[pos + 1] === "/") {
      tokens.push({ type: "comment", start: pos, end: line.length });
      pos = line.length;
      continue;
    }

    if (ch === '"') {
      const scanned = scanStringBody(line, pos + 1);
      const isQuery = state.inQuery || QUERY_START.test(line.slice(pos + 1, scanned.contentEnd));
      pushStringTokens(tokens, line, pos, scanned.end, isQuery, scanned.contentStart, scanned.contentEnd);
      state.inString = !scanned.closed;
      state.inQuery = isQuery && !scanned.closed;
      pos = scanned.end;
      continue;
    }

    // Дата: '20240101'. Незакрытая кавычка датой не считается.
    if (ch === "'") {
      const match = /^'[^'\r\n]*'/.exec(line.slice(pos));
      if (match !== null) {
        tokens.push({ type: "date", start: pos, end: pos + match[0].length });
        pos += match[0].length;
        continue;
      }
    }

    if (ch === "#") {
      let end = pos + 1;
      while (end < line.length && isWordPart(line[end])) end += 1;
      if (end > pos + 1) {
        tokens.push({ type: "preprocessor", start: pos, end });
        pos = end;
        continue;
      }
    }

    if (ch === "&") {
      let end = pos + 1;
      while (end < line.length && isWordPart(line[end])) end += 1;
      if (end > pos + 1) {
        tokens.push({ type: "annotation", start: pos, end });
        pos = end;
        continue;
      }
    }

    if (/[0-9]/.test(ch)) {
      let end = pos;
      while (end < line.length && /[0-9]/.test(line[end])) end += 1;
      if (line[end] === "." && /[0-9]/.test(line[end + 1] ?? "")) {
        end += 1;
        while (end < line.length && /[0-9]/.test(line[end])) end += 1;
      }
      tokens.push({ type: "number", start: pos, end });
      pos = end;
      continue;
    }

    if (isLetter(ch)) {
      let end = pos;
      while (end < line.length && isWordPart(line[end])) end += 1;
      const word = line.slice(pos, end);
      const lower = word.toLowerCase();
      const type = KEYWORDS.has(lower)
        ? "keyword"
        : OPERATOR_KEYWORDS.has(lower)
          ? "operatorKeyword"
          : roleOfIdentifier(tokens, line, end, parenDepth);
      tokens.push({ type, start: pos, end });
      pos = end;
      continue;
    }

    const two = line.slice(pos, pos + 2);
    if (two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ type: two === "<>" ? "sign" : "operator", start: pos, end: pos + 2 });
      pos += 2;
      continue;
    }
    const punctType = SIGN_PUNCT.has(ch)
      ? "sign"
      : OPERATOR_PUNCT.has(ch)
        ? "operator"
        : "punct";
    tokens.push({ type: punctType, start: pos, end: pos + 1 });
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    pos += 1;
  }

  return { tokens, state };
}

function scanStringBody(line, from) {
  let pos = from;
  while (pos < line.length) {
    if (line[pos] === '"') {
      if (line[pos + 1] === '"') {
        pos += 2;
        continue;
      }
      return { end: pos + 1, closed: true, contentStart: from, contentEnd: pos };
    }
    pos += 1;
  }
  return { end: line.length, closed: false, contentStart: from, contentEnd: line.length };
}

function pushStringTokens(tokens, line, start, end, isQuery, contentStart, contentEnd) {
  if (!isQuery) {
    tokens.push({ type: "string", start, end });
    return;
  }
  const content = line.slice(contentStart, contentEnd);
  let cursor = start;
  const pattern = /[\p{L}_][\p{L}\p{N}_]*/gu;
  for (const match of content.matchAll(pattern)) {
    const wordStart = contentStart + match.index;
    if (!QUERY_KEYWORDS.has(match[0].toLowerCase())) continue;
    if (wordStart > cursor) tokens.push({ type: "string", start: cursor, end: wordStart });
    tokens.push({ type: "queryKeyword", start: wordStart, end: wordStart + match[0].length });
    cursor = wordStart + match[0].length;
  }
  if (cursor < end) tokens.push({ type: "string", start: cursor, end });
}

// Токены всего документа построчно, номера строк с 1.
export function lexDocument(text) {
  const state = createLexerState();
  const lines = String(text ?? "").split(/\r\n|\n/);
  return lines.map((line, index) => {
    const result = lexLine(line, state);
    return { line: index + 1, tokens: result.tokens, text: line };
  });
}

// Строка без комментариев и внешних пробелов — то, что разбирают структурные
// парсеры (оглавление, проверка структуры). Содержимое строк сохраняется.
export function significantText(lexed) {
  let out = "";
  let cursor = 0;
  for (const token of lexed.tokens) {
    if (token.type === "comment") {
      out += lexed.text.slice(cursor, token.start);
      cursor = token.end;
    }
  }
  out += lexed.text.slice(cursor);
  return out.trim();
}

// Значимый текст строки по её номеру (без комментариев).
export function significantLine(text, lineNumber) {
  const rows = lexDocument(text);
  const row = rows[Math.max(0, Math.min(rows.length - 1, lineNumber - 1))];
  return row === undefined ? "" : significantText(row);
}
