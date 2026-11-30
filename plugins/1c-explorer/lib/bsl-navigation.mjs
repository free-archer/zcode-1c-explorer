// Навигация по исходникам 1С: символ под указателем и смысл точечной цепочки
// вида Справочники.Товары.НайтиТовар. Один разбор для панели и сервера, чтобы
// подчёркивание, клик и поиск файла не расходились.
//
// Разрешение намеренно неглубокое: локальный метод, общий модуль, модуль
// менеджера объекта. Всё остальное (Запрос.Выполнить, Метаданные.Справочники)
// в выгрузке определения не имеет — честнее сказать это, чем угадывать.

const IDENT_START = /[\p{L}_]/u;
const IDENT_CHAR = /[\p{L}\p{N}_]/u;

export const MAX_CHAIN_SEGMENTS = 6;

const SELF_QUALIFIERS = new Set(["этотобъект", "thisobject"]);

// Коллекции 1С → каталог выгрузки. Русское и английское написание.
export const COLLECTION_DIRS = Object.freeze({
  справочники: "Catalogs",
  catalogs: "Catalogs",
  документы: "Documents",
  documents: "Documents",
  журналыдокументов: "DocumentJournals",
  documentjournals: "DocumentJournals",
  обработки: "DataProcessors",
  dataprocessors: "DataProcessors",
  отчеты: "Reports",
  отчёты: "Reports",
  reports: "Reports",
  регистрысведений: "InformationRegisters",
  informationregisters: "InformationRegisters",
  регистрынакопления: "AccumulationRegisters",
  accumulationregisters: "AccumulationRegisters",
  регистрыбухгалтерии: "AccountingRegisters",
  accountingregisters: "AccountingRegisters",
  регистрырасчета: "CalculationRegisters",
  calculationregisters: "CalculationRegisters",
  планыобмена: "ExchangePlans",
  exchangeplans: "ExchangePlans",
  планысчетов: "ChartsOfAccounts",
  chartsofaccounts: "ChartsOfAccounts",
  планывидовхарактеристик: "ChartsOfCharacteristicTypes",
  chartsofcharacteristictypes: "ChartsOfCharacteristicTypes",
  планывидоврасчета: "ChartsOfCalculationTypes",
  chartsofcalculationtypes: "ChartsOfCalculationTypes",
  бизнеспроцессы: "BusinessProcesses",
  businessprocesses: "BusinessProcesses",
  задачи: "Tasks",
  tasks: "Tasks",
  перечисления: "Enums",
  enums: "Enums",
  константы: "Constants",
  constants: "Constants",
  последовательности: "Sequences",
  sequences: "Sequences",
});

function isIdentChar(char) {
  return typeof char === "string" && char !== "" && IDENT_CHAR.test(char);
}

function isIdentStart(char) {
  return typeof char === "string" && char !== "" && IDENT_START.test(char);
}

export function isIdentifier(word) {
  if (typeof word !== "string" || word === "") return false;
  if (!isIdentStart(word[0])) return false;
  for (let index = 1; index < word.length; index += 1) {
    if (!isIdentChar(word[index])) return false;
  }
  return true;
}

// Идентификатор по смещению, расширенный до целого слова. Смещение сразу за
// словом принадлежит этому слову — так клик попадает на край символа.
export function wordAt(text, offset) {
  if (typeof text !== "string" || text === "") return null;
  const bounded = Math.max(0, Math.min(Number.isFinite(offset) ? offset : 0, text.length - 1));
  let index = bounded;
  if (!isIdentChar(text[index])) {
    if (index === 0 || !isIdentChar(text[index - 1])) return null;
    index -= 1;
  }
  let start = index;
  while (start > 0 && isIdentChar(text[start - 1])) start -= 1;
  let end = index + 1;
  while (end < text.length && isIdentChar(text[end])) end += 1;
  if (!isIdentStart(text[start])) return null;
  return { word: text.slice(start, end), start, end };
}

// Точечная цепочка вокруг смещения в одной строке.
export function chainAt(text, offset) {
  const word = wordAt(text, offset);
  if (word === null) return null;
  const segments = [word];
  let start = word.start;
  while (segments.length < MAX_CHAIN_SEGMENTS && start > 1 && text[start - 1] === ".") {
    const before = wordAt(text, start - 2);
    if (before === null || before.end !== start - 1) break;
    segments.unshift(before);
    start = before.start;
  }
  let end = segments[segments.length - 1].end;
  while (segments.length < MAX_CHAIN_SEGMENTS && end + 1 < text.length && text[end] === ".") {
    const next = wordAt(text, end + 1);
    if (next === null || next.start !== end + 1) break;
    segments.push(next);
    end = next.end;
  }
  return {
    text: segments.map((segment) => segment.word).join("."),
    start: segments[0].start,
    end,
    segments,
  };
}

// Классификация цепочки: local | module | object | null.
export function parseCallee(chain) {
  const text = typeof chain === "string" ? chain.trim() : "";
  if (text === "") return null;
  const parts = text.split(".");
  if (parts.length === 0 || parts.length > MAX_CHAIN_SEGMENTS) return null;
  if (!parts.every((part) => isIdentifier(part))) return null;
  if (parts.length === 1) return { kind: "local", name: parts[0] };
  if (parts.length === 2) {
    const [qualifier, name] = parts;
    if (SELF_QUALIFIERS.has(qualifier.toLowerCase())) return { kind: "local", name };
    return { kind: "module", module: qualifier, name };
  }
  if (parts.length !== 3) return null;
  const [collectionName, object, name] = parts;
  const collection = COLLECTION_DIRS[collectionName.toLowerCase()];
  if (collection === undefined) return null;
  return { kind: "object", collection, collectionName, object, name };
}

// Человеческое объяснение ненайденного определения.
export function describeDefinitionMiss(result) {
  if (!result || result.found === true) return "";
  if (result.reason === "not-a-call") return "это не вызов метода — переходить некуда";
  if (result.reason === "local") return "локальное имя ищется в открытом модуле";
  if (result.reason === "module-not-found") return `модуль ${result.module ?? "?"} не найден в выгрузке`;
  if (result.reason === "method-not-found") {
    return `в модуле ${result.module ?? "?"} нет метода ${result.method ?? "?"}`;
  }
  return "определение не найдено";
}
