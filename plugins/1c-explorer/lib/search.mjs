// Поиск модулей по названиям объектов и папок, а не только по точной подстроке.
// Учитывает регистр, ё, опечатки, латиницу и русские названия служебных папок.

const COMMON_FOLDERS = {
  catalogs: ["справочник", "справочники"],
  documents: ["документ", "документы"],
  documentjournals: ["журнал", "журналы", "журналдокументов"],
  commonmodules: ["общиймодуль", "общиемодули", "общий"],
  commonforms: ["общаяформа", "общиеформы"],
  commoncommands: ["общаякоманда", "общиекоманды"],
  commonpictures: ["общаякартинка", "общиекртинки", "картинки"],
  commonattributes: ["общийреквизит", "общиереквизиты"],
  commonlayouts: ["общиймакет", "общиемакеты"],
  informationregisters: ["регистрсведений", "регистрысведений", "регистры"],
  accumulationregisters: ["регистрнакопления", "регистрынакопления"],
  accountingregisters: ["регистрбухгалтерии", "регистрыбухгалтерии"],
  calculationregisters: ["регистррасчета", "регистрырасчета"],
  dataprocessors: ["обработка", "обработки"],
  reports: ["отчет", "отчеты"],
  enums: ["перечисление", "перечисления"],
  subsystems: ["подсистема", "подсистемы"],
  roles: ["роль", "роли"],
  exchangeplans: ["планобмена", "планыобмена"],
  charts: ["планвидов", "планвидовхарактеристик", "график", "графики"],
  chartscharacteristics: ["планвидовхарактеристик"],
  chartsaccounts: ["плансчетов"],
  chartscalculationtypes: ["планвидоврасчета"],
  constants: ["константа", "константы"],
  tasks: ["задача", "задачи"],
  businessprocesses: ["бизнеспроцесс", "бизнеспроцессы"],
  sequences: ["последовательность", "последовательности"],
  filters: ["критерийотбора", "критерииотбора"],
  externalreports: ["внешнийотчет"],
  externaldataprocessors: ["внешняяобработка"],
  forms: ["форма", "формы"],
  commands: ["команда", "команды"],
  templates: ["макет", "макеты"],
  sessions: ["сеанс"],
};

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i",
  й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "",
  э: "e", ю: "yu", я: "ya",
};

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zа-я0-9]+/g, " ")
    .trim();
}

export function translit(text) {
  return normalize(text)
    .split("")
    .map((char) => (TRANSLIT[char] === undefined ? char : TRANSLIT[char]))
    .join("");
}

export function editDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function synonymMatches(token, synonym) {
  const value = normalize(synonym);
  if (value === token) return true;
  if (token.length >= 4 && value.includes(token)) return true;
  if (value.length >= 4 && token.includes(value)) return true;
  if (token.length >= 4 && value.length >= 4 && Math.abs(value.length - token.length) <= 1) {
    return editDistance(value, token) <= 1;
  }
  return false;
}

export function queryTokens(query) {
  const base = normalize(query).split(" ").filter(Boolean);
  const tokens = [];
  const joined = base.join("");
  for (const token of base) {
    const variants = new Set([token, translit(token)]);
    for (const [english, synonyms] of Object.entries(COMMON_FOLDERS)) {
      const hit = english === token
        || synonyms.some((synonym) => synonymMatches(token, synonym))
        || (joined.length >= 6 && synonyms.some((synonym) => normalize(synonym) === joined));
      if (!hit) continue;
      variants.add(english);
      for (const synonym of synonyms) variants.add(normalize(synonym));
    }
    tokens.push([...variants].filter((variant) => variant.length > 0));
  }
  return tokens;
}

function segmentsOf(path) {
  return normalize(path).split(" ").filter(Boolean);
}

function tokenScore(variants, pathText, pathTranslit, segments) {
  let best = 0;
  for (const variant of variants) {
    if (variant.length === 0) continue;
    const lastSegment = segments[segments.length - 2] ?? "";
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const isObject = index === segments.length - 2;
      if (segment === variant) best = Math.max(best, isObject ? 120 : 100);
      else if (segment.startsWith(variant)) best = Math.max(best, isObject ? 90 : 70);
      else if (segment.includes(variant)) best = Math.max(best, isObject ? 70 : 50);
    }
    if (pathText.includes(variant)) best = Math.max(best, 40);
    if (pathTranslit.includes(variant)) best = Math.max(best, 35);
    if (variant.length >= 5) {
      const tolerance = variant.length >= 7 ? 2 : 1;
      for (const segment of segments) {
        if (Math.abs(segment.length - variant.length) > tolerance) continue;
        if (editDistance(segment, variant) <= tolerance) {
          best = Math.max(best, segment === lastSegment ? 45 : 30);
        }
      }
      if (best === 0 && variant.length >= 7) {
        for (const segment of segments) {
          if (segment.length >= 4 && subsequence(variant, segment)) {
            best = Math.max(best, 20);
          }
        }
      }
    }
  }
  return best;
}

function subsequence(needle, haystack) {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

// Ищет модули по запросу. Все слова запроса должны найтись хотя бы одним
// вариантом; результат упорядочен по силе совпадения.
export function searchModules(modules, query, limit = 300) {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return modules.slice(0, limit);

  const scored = [];
  for (const module of modules) {
    const pathText = normalize(module.path);
    const pathTranslit = translit(module.path);
    const segments = segmentsOf(module.path);
    let total = 0;
    let matchedAll = true;
    for (const variants of tokens) {
      const score = tokenScore(variants, pathText, pathTranslit, segments);
      if (score === 0) {
        matchedAll = false;
        break;
      }
      total += score;
    }
    if (!matchedAll) continue;
    scored.push({ module, score: total });
  }

  scored.sort((a, b) => b.score - a.score || a.module.path.localeCompare(b.module.path, "ru"));
  return scored.slice(0, limit).map((item) => item.module);
}
