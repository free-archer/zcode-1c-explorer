// Дифф строк для панели: «что изменил агент», подсветка строк относительно
// HEAD и окно сравнения. Две алгоритмические части:
//  - lineDiff — общий префикс/суффикс: дешёвый и точный случай одной правки;
//  - diffLines — patience: якоря по уникальным строкам + LCS-добивка, чтобы
//    разбросанные по модулю правки не красили всё между первой и последней.
// Чистые функции над текстом: нумерация и пары проверяются тестами.

const HUNK_RENDER_LIMIT = 400;
const ANCHOR_DIFF_MAX_LINES = 40000;
const LCS_MAX_CELLS = 400000;

function toLines(text) {
  const lines = String(text ?? "").split(/\r\n|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function diffLinesOf(text) {
  if (text === "") return [];
  return toLines(text);
}

// Грубое сравнение: изменённый блок между общим префиксом и суффиксом.
export function lineDiff(before, after) {
  if (before === after) return { changed: false, hunks: [], addedCount: 0, removedCount: 0 };
  const beforeLines = toLines(before);
  const afterLines = toLines(after);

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

  const removed = beforeLines.slice(prefix, beforeLines.length - suffix);
  const added = afterLines.slice(prefix, afterLines.length - suffix);
  const truncated = removed.length > HUNK_RENDER_LIMIT || added.length > HUNK_RENDER_LIMIT;
  return {
    changed: removed.length > 0 || added.length > 0,
    hunks: truncated
      ? [{ startLine: prefix + 1, removed: removed.slice(0, HUNK_RENDER_LIMIT), added: added.slice(0, HUNK_RENDER_LIMIT), truncated: true }]
      : [{ startLine: prefix + 1, removed, added, truncated: false }],
    addedCount: added.length,
    removedCount: removed.length,
  };
}

function longestIncreasing(pairs) {
  if (pairs.length === 0) return [];
  const tails = [];
  const previous = new Array(pairs.length).fill(-1);
  for (let index = 0; index < pairs.length; index += 1) {
    const value = pairs[index][1];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[tails[mid]][1] < value) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
  }
  const result = [];
  let cursor = tails[tails.length - 1];
  while (cursor !== -1) {
    result.push(pairs[cursor]);
    cursor = previous[cursor];
  }
  return result.reverse();
}

function lcsMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs) {
  const rows = beforeTo - beforeFrom;
  const columns = afterTo - afterFrom;
  if (rows <= 0 || columns <= 0 || rows * columns > LCS_MAX_CELLS) return;
  const width = columns + 1;
  const table = new Uint32Array((rows + 1) * width);
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row * width + column] = before[beforeFrom + row] === after[afterFrom + column]
        ? table[(row + 1) * width + column + 1] + 1
        : Math.max(table[(row + 1) * width + column], table[row * width + column + 1]);
    }
  }
  let row = 0;
  let column = 0;
  while (row < rows && column < columns) {
    if (before[beforeFrom + row] === after[afterFrom + column]) {
      pairs.push([beforeFrom + row, afterFrom + column]);
      row += 1;
      column += 1;
    } else if (table[(row + 1) * width + column] >= table[row * width + column + 1]) {
      row += 1;
    } else {
      column += 1;
    }
  }
}

function anchorMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs, depth = 0) {
  while (beforeFrom < beforeTo && afterFrom < afterTo && before[beforeFrom] === after[afterFrom]) {
    pairs.push([beforeFrom, afterFrom]);
    beforeFrom += 1;
    afterFrom += 1;
  }
  while (beforeTo > beforeFrom && afterTo > afterFrom && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo -= 1;
    afterTo -= 1;
    pairs.push([beforeTo, afterTo]);
  }
  if (beforeFrom >= beforeTo || afterFrom >= afterTo) return;
  if (depth > 64) return;

  const beforeCount = new Map();
  for (let index = beforeFrom; index < beforeTo; index += 1) {
    beforeCount.set(before[index], (beforeCount.get(before[index]) ?? 0) + 1);
  }
  const afterCount = new Map();
  const afterIndex = new Map();
  for (let index = afterFrom; index < afterTo; index += 1) {
    afterCount.set(after[index], (afterCount.get(after[index]) ?? 0) + 1);
    afterIndex.set(after[index], index);
  }

  const candidates = [];
  for (let index = beforeFrom; index < beforeTo; index += 1) {
    const line = before[index];
    if (beforeCount.get(line) !== 1 || afterCount.get(line) !== 1) continue;
    candidates.push([index, afterIndex.get(line)]);
  }
  if (candidates.length === 0) {
    lcsMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs);
    return;
  }

  const anchors = longestIncreasing(candidates);
  let oldCursor = beforeFrom;
  let newCursor = afterFrom;
  for (const [oldIndex, newIndex] of anchors) {
    anchorMatches(before, after, oldCursor, oldIndex, newCursor, newIndex, pairs, depth + 1);
    pairs.push([oldIndex, newIndex]);
    oldCursor = oldIndex + 1;
    newCursor = newIndex + 1;
  }
  anchorMatches(before, after, oldCursor, beforeTo, newCursor, afterTo, pairs, depth + 1);
}

// Сырые операции построчного сравнения в порядке чтения: удаления перед
// вставками, как в unified-диффе.
export function lineOps(before, after) {
  const pairs = [];
  if (before.length + after.length <= ANCHOR_DIFF_MAX_LINES) {
    anchorMatches(before, after, 0, before.length, 0, after.length, pairs);
  }
  pairs.sort((left, right) => left[0] - right[0] || left[1] - right[1]);

  const ops = [];
  let oldCursor = 0;
  let newCursor = 0;
  for (const [oldIndex, newIndex] of pairs) {
    while (oldCursor < oldIndex) {
      ops.push({ k: "-", oldNo: oldCursor + 1, newNo: null, text: before[oldCursor] });
      oldCursor += 1;
    }
    while (newCursor < newIndex) {
      ops.push({ k: "+", oldNo: null, newNo: newCursor + 1, text: after[newCursor] });
      newCursor += 1;
    }
    ops.push({ k: " ", oldNo: oldIndex + 1, newNo: newIndex + 1, text: before[oldIndex] });
    oldCursor = oldIndex + 1;
    newCursor = newIndex + 1;
  }
  while (oldCursor < before.length) {
    ops.push({ k: "-", oldNo: oldCursor + 1, newNo: null, text: before[oldCursor] });
    oldCursor += 1;
  }
  while (newCursor < after.length) {
    ops.push({ k: "+", oldNo: null, newNo: newCursor + 1, text: after[newCursor] });
    newCursor += 1;
  }
  return ops;
}

// Сгруппировать операции в участки с контекстом вокруг правок.
export function toHunks(ops, context = 4) {
  const hunks = [];
  let cursor = 0;
  while (cursor < ops.length) {
    while (cursor < ops.length && ops[cursor].k === " ") cursor += 1;
    if (cursor >= ops.length) break;
    const start = cursor;
    let lastChange = cursor;
    let scan = cursor;
    while (scan < ops.length) {
      if (ops[scan].k !== " ") {
        lastChange = scan;
        scan += 1;
        continue;
      }
      let run = scan;
      while (run < ops.length && ops[run].k === " ") run += 1;
      if (run === ops.length || run - scan > 2 * context) break;
      scan = run;
    }
    const from = Math.max(0, start - context);
    const to = Math.min(ops.length, lastChange + 1 + context);
    const lines = ops.slice(from, to);
    let oldStart = 0;
    let newStart = 0;
    for (const line of lines) {
      if (line.oldNo !== null && oldStart === 0) oldStart = line.oldNo;
      if (line.newNo !== null && newStart === 0) newStart = line.newNo;
    }
    const oldLines = lines.filter((line) => line.oldNo !== null).length;
    const newLines = lines.filter((line) => line.newNo !== null).length;
    hunks.push({
      oldStart: oldStart === 0 ? 1 : oldStart,
      oldLines,
      newStart: newStart === 0 ? 1 : newStart,
      newLines,
      lines,
    });
    cursor = Math.max(to, lastChange + 1);
  }
  return hunks;
}

// Сравнение целых файлов для git-обзора.
export function diffLines(before, after, { context = 4 } = {}) {
  if (before === after) return { changed: false, hunks: [], addedCount: 0, removedCount: 0 };
  const ops = lineOps(diffLinesOf(before), diffLinesOf(after));
  let addedCount = 0;
  let removedCount = 0;
  for (const op of ops) {
    if (op.k === "+") addedCount += 1;
    else if (op.k === "-") removedCount += 1;
  }
  return {
    changed: addedCount > 0 || removedCount > 0,
    hunks: toHunks(ops, context),
    addedCount,
    removedCount,
  };
}

// Похожесть двух строк: коэффициент Дайса по парам символов. Нужен, чтобы
// отличить переписанную строку от удалённой рядом с новой и не красить
// «удалено» и «изменено» одним цветом по случайному соседству.
function bigramsOf(text) {
  const compact = String(text ?? "").replace(/\s+/gu, "").toLowerCase();
  if (compact === "") return [];
  if (compact.length === 1) return [compact];
  const grams = [];
  for (let index = 0; index < compact.length - 1; index += 1) grams.push(compact.slice(index, index + 2));
  return grams;
}

function lineSimilarity(left, right) {
  const a = bigramsOf(left);
  const b = bigramsOf(right);
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 1 : 0;
  const counts = new Map();
  for (const gram of a) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let common = 0;
  for (const gram of b) {
    const count = counts.get(gram) ?? 0;
    if (count > 0) {
      common += 1;
      counts.set(gram, count - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

const PAIR_MIN_SIMILARITY = 0.5;
const PAIR_MAX_CELLS = 60000;

// Сопоставить удалённые и новые строки блока: похожие пары — «изменено»,
// остальные — «удалено» и «добавлено». Порядок пар сохраняется (DP по
// максимальной сумме похожести); на очень больших блоках — позиционное
// спаривание, как раньше.
function pairBlock(minus, plus) {
  const limit = Math.min(minus.length, plus.length);
  if (limit === 0) return [];
  if (minus.length * plus.length > PAIR_MAX_CELLS) {
    return Array.from({ length: limit }, (_, index) => [index, index]);
  }
  const rows = minus.length;
  const columns = plus.length;
  const width = columns + 1;
  const score = new Float32Array((rows + 1) * width);
  const similarity = new Float32Array(rows * columns);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const value = lineSimilarity(minus[row].text, plus[column].text);
      similarity[row * columns + column] = value >= PAIR_MIN_SIMILARITY ? value : 0;
    }
  }
  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      let best = Math.max(score[(row - 1) * width + column], score[row * width + column - 1]);
      const value = similarity[(row - 1) * columns + (column - 1)];
      if (value > 0) best = Math.max(best, score[(row - 1) * width + column - 1] + value);
      score[row * width + column] = best;
    }
  }
  const pairs = [];
  let row = rows;
  let column = columns;
  while (row > 0 && column > 0) {
    const value = similarity[(row - 1) * columns + (column - 1)];
    if (value > 0 && score[row * width + column] === score[(row - 1) * width + column - 1] + value) {
      pairs.push([row - 1, column - 1]);
      row -= 1;
      column -= 1;
    } else if (score[(row - 1) * width + column] >= score[row * width + column - 1]) {
      row -= 1;
    } else {
      column -= 1;
    }
  }
  return pairs.reverse();
}

// Марки строк для редактора. Номера 1-based в НОВОМ тексте:
// added — только в новом; modified — переписана похожая строка;
// removedAt — блок удалённых строк (с текстом для показа в редакторе),
// привязан к позиции перед line.
export function lineMarks(hunks) {
  const added = [];
  const modified = [];
  const removedAt = [];
  for (const hunk of hunks) {
    let lastNew = hunk.newStart - 1;
    let index = 0;
    while (index < hunk.lines.length) {
      const line = hunk.lines[index];
      if (line.k === " ") {
        lastNew = line.newNo ?? lastNew;
        index += 1;
        continue;
      }
      const minus = [];
      const plus = [];
      while (index < hunk.lines.length && hunk.lines[index].k !== " ") {
        if (hunk.lines[index].k === "-") minus.push(hunk.lines[index]);
        else plus.push(hunk.lines[index]);
        index += 1;
      }
      const pairs = pairBlock(minus, plus);
      const pairedMinus = new Set(pairs.map(([minusIndex]) => minusIndex));
      const pairedPlus = new Set(pairs.map(([, plusIndex]) => plusIndex));
      for (const [, plusIndex] of pairs) {
        const newNo = plus[plusIndex].newNo;
        if (newNo !== null) modified.push(newNo);
        lastNew = Math.max(lastNew, newNo ?? lastNew);
      }
      for (const [plusIndex, plusLine] of plus.entries()) {
        if (pairedPlus.has(plusIndex) || plusLine.newNo === null) continue;
        added.push(plusLine.newNo);
        lastNew = Math.max(lastNew, plusLine.newNo);
      }
      const removed = minus.filter((_, minusIndex) => !pairedMinus.has(minusIndex));
      if (removed.length > 0) {
        // Удалённые строки стоят в диффе перед вставленными, поэтому в
        // редакторе их показываем перед первой новой строкой блока.
        const anchor = plus.length > 0 ? (plus[0].newNo ?? lastNew + 1) : lastNew + 1;
        removedAt.push({
          line: anchor,
          count: removed.length,
          lines: removed.map((item) => ({ oldNo: item.oldNo, text: item.text })),
        });
      }
    }
  }
  return { added, modified, removedAt };
}

// Выровненные строки для окна сравнения: удалённая и заменившая её строка
// стоят в одном ряду.
export function diffRows(hunks) {
  const rows = [];
  for (const hunk of hunks) {
    rows.push({
      kind: "hunk",
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    });
    let index = 0;
    while (index < hunk.lines.length) {
      const line = hunk.lines[index];
      if (line.k === " ") {
        rows.push({ kind: "ctx", oldNo: line.oldNo, newNo: line.newNo, oldText: line.text, newText: line.text });
        index += 1;
        continue;
      }
      const minus = [];
      const plus = [];
      while (index < hunk.lines.length && hunk.lines[index].k !== " ") {
        if (hunk.lines[index].k === "-") minus.push(hunk.lines[index]);
        else plus.push(hunk.lines[index]);
        index += 1;
      }
      const count = Math.max(minus.length, plus.length);
      for (let position = 0; position < count; position += 1) {
        const oldLine = minus[position];
        const newLine = plus[position];
        rows.push({
          kind: oldLine !== undefined && newLine !== undefined ? "chg" : oldLine !== undefined ? "del" : "add",
          oldNo: oldLine === undefined ? null : oldLine.oldNo,
          newNo: newLine === undefined ? null : newLine.newNo,
          oldText: oldLine === undefined ? "" : oldLine.text,
          newText: newLine === undefined ? "" : newLine.text,
        });
      }
    }
  }
  return rows;
}

// Сводка для чипа «изменён +N −M».
export function quickDiffSummary(before, after) {
  if (before === after) return { changed: false, added: 0, removed: 0 };
  const ops = lineOps(diffLinesOf(before), diffLinesOf(after));
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.k === "+") added += 1;
    else if (op.k === "-") removed += 1;
  }
  return { changed: added > 0 || removed > 0, added, removed };
}
