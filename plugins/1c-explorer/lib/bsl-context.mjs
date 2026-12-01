// Протокол целевой правки: выделение в панели превращается в однозначную
// инструкцию для модели. Три части из одного EditorTarget:
//   1. сообщение пользователя — машиночитаемый заголовок, фрагмент и правила;
//   2. секция промпта — короткие реплики («добавь проверку здесь») не теряют адрес;
//   3. описание инструмента bsl_edit говорит те же границы.

export const ENFORCEMENT = { strict: "strict", soft: "soft", free: "free" };

// Подписи для панели и протокола. free — «режим контекста»: в чат уходит
// только фрагмент кода и задача, без правил правки.
export const ENFORCEMENT_LABEL = {
  [ENFORCEMENT.strict]: "строгий режим",
  [ENFORCEMENT.soft]: "мягкий режим",
  [ENFORCEMENT.free]: "без границ",
};

export function enforcementLabel(value) {
  return ENFORCEMENT_LABEL[value] ?? String(value);
}

export function isEnforcement(value) {
  return Object.values(ENFORCEMENT).includes(value);
}

// Стабильный отпечаток содержимого (две FNV-1a с разными смещениями).
// Не криптография: ответ на «изменился ли этот фрагмент», дешёвый в браузере и Node.
export function fingerprint(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bf03635;
  const value = String(text ?? "");
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    a ^= code;
    a = Math.imul(a, 0x01000193) >>> 0;
    b = (b + code) >>> 0;
    b = Math.imul(b, 0x85ebca6b) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  const hex = (number) => number.toString(16).padStart(8, "0");
  return `${hex(a)}${hex(b)}`;
}

// Собрать цель из выбора метода или выделения строк.
export function buildTarget({ path, root = "", text, startLine, endLine, method = null, kind = "selection" }) {
  const eol = String(text).includes("\r\n") ? "\r\n" : "\n";
  const lines = String(text).split(/\r\n|\n/);
  const from = Math.max(1, Math.min(startLine, lines.length));
  const to = Math.max(from, Math.min(endLine, lines.length));
  const code = lines.slice(from - 1, to).join(eol);
  return {
    path,
    root,
    startLine: from,
    endLine: to,
    code,
    fingerprint: fingerprint(code),
    totalLines: lines.length,
    method: method === null ? null : method.name,
    directives: method === null ? [] : [...(method.directives ?? [])],
    exported: method === null ? false : method.exported === true,
    kind,
  };
}

export function formatRange(target) {
  return `L${target.startLine}–L${target.endLine}`;
}

export function describeTarget(target) {
  const lines = target.endLine - target.startLine + 1;
  const method = target.method === null
    ? target.kind === "file" ? "весь файл" : "выделение"
    : `${target.method}${target.directives.length > 0 ? ` (${target.directives.join(", ")})` : ""}${target.exported ? ", Экспорт" : ""}`;
  return `${method}, строки ${target.startLine}–${target.endLine} (${lines} стр.)`;
}

// Сообщение, которое уходит в чат: пользователь видит его в истории ровно в
// том виде, в каком его получила модель. В free — только адрес фрагмента,
// код и задача: никаких правил правки.
export function renderPromptMessage(target, { task, enforcement = ENFORCEMENT.strict, rootLabel = "" } = {}) {
  const lines = target.endLine - target.startLine + 1;
  const free = enforcement === ENFORCEMENT.free;
  const taskText = String(task ?? "").trim() || "без дополнительного комментария";
  const header = [
    free ? "[1c-explorer] фрагмент кода" : "[1c-explorer] цель правки",
    `файл: ${target.path}${rootLabel === "" ? "" : ` (корень: ${rootLabel})`}`,
    target.method === null ? null : `метод: ${describeTarget(target)}`,
    `диапазон: ${formatRange(target)} (${lines} стр., ${target.code.length} симв.)`,
  ].filter((line) => line !== null);

  if (!free) {
    const mode = enforcement === ENFORCEMENT.strict
      ? "ТОЛЬКО ЭТОТ УЧАСТОК — правки вне диапазона запрещены"
      : "ТОЛЬКО ЭТОТ УЧАСТОК — правки вне диапазона не делать";
    header.push(`режим: ${mode}`, `версия цели: ${target.fingerprint}`);
  }

  const body = [
    ...header,
    "",
    "```bsl",
    target.code,
    "```",
    "",
    `Задача: ${taskText}`,
  ];
  if (free) return body.join("\n");

  const editRule = enforcement === ENFORCEMENT.strict
    ? `1. Меняй только код внутри ${formatRange(target)} в указанном файле, через bsl_edit.`
    : `1. Меняй только код внутри ${formatRange(target)} в указанном файле (штатным edit); bsl_edit в этом режиме недоступен.`;

  return [
    ...body,
    "",
    "Правила работы:",
    editRule,
    "2. Если задача требует правок вне диапазона — сначала объясни и спроси разрешение; пользователь снимает ограничение кнопкой «Снять ограничение» в панели 1C Explorer.",
    "3. Читать файл целиком, оглавление и искать по кодовой базе можно (bsl_outline / bsl_read / bsl_find).",
    "4. Если содержимое цели изменилось (версия не совпала) — перечитай её перед правкой.",
  ].join("\n");
}

// Секция промпта: живёт, пока пользователь не приложил новый фрагмент.
export function renderFocusSection(target, { enforcement = ENFORCEMENT.strict, updatedAt = "" } = {}) {
  const mode = enforcement === ENFORCEMENT.free
    ? "без границ"
    : enforcement === ENFORCEMENT.soft ? "мягкий режим" : "точная правка";
  return [
    "### Текущая цель 1C Explorer (1c-explorer)",
    `Активный файл: ${target.path}`,
    target.method === null
      ? `Цель: ${target.kind === "file" ? "весь файл" : "выделенный фрагмент"}, ${formatRange(target)}`
      : `Активный метод: ${target.method}${target.directives.length > 0 ? ` (${target.directives.join(", ")})` : ""}, ${formatRange(target)}`,
    `Режим: ${mode} (${enforcement}). Версия цели: ${target.fingerprint}.${updatedAt === "" ? "" : ` Обновлено: ${updatedAt}.`}`,
    "Если пользователь говорит «здесь», «в этом методе», «этот участок» — он имеет в виду именно эту цель.",
  ].join("\n");
}

// Краткая строка «сейчас привязано к …» для UserPromptSubmit.
export function renderTargetBrief(target, { enforcement = ENFORCEMENT.strict, updatedAt = "" } = {}) {
  const what = target.method === null
    ? target.kind === "file" ? "весь файл" : "выделение"
    : `метод ${target.method}`;
  const lines = formatRange(target);
  const tail = enforcement === ENFORCEMENT.free
    ? "Ограничений на правки нет."
    : "Правки — только в этом диапазоне; снять ограничение пользователь может кнопкой «Снять ограничение» в панели 1C Explorer.";
  return `[1c-explorer] Сейчас привязано к: ${target.path}, ${what}, ${lines}, режим ${enforcement}${updatedAt === "" ? "" : `, обновлено ${updatedAt}`}. Если реплика пользователя говорит «здесь», «в этом методе», «этот участок» — речь об этой цели. ${tail}`;
}
