// Проверки диапазонов: где находится правка относительно разрешённой области.

export function splitLines(text) {
  return String(text ?? "").split(/\r?\n/);
}

export function countLines(text) {
  return splitLines(text).length;
}

export function findOccurrences(content, needle) {
  const text = String(content ?? "");
  const target = String(needle ?? "");
  if (target.length === 0) return [];
  const starts = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(target, from);
    if (at < 0) break;
    starts.push(at);
    from = at + target.length;
  }
  const lineStarts = lineStartOffsets(text);
  return starts.map((offset) => {
    const startLine = lineOfOffset(lineStarts, offset);
    const endLine = lineOfOffset(lineStarts, offset + target.length);
    return { offset, startLine, endLine };
  });
}

export function lineStartOffsets(text) {
  const offsets = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") offsets.push(i + 1);
  }
  return offsets;
}

export function lineOfOffset(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function isInside(scope, startLine, endLine) {
  return startLine >= scope.startLine && endLine <= scope.endLine;
}

// Изменённый участок при полной перезаписи файла: общий префикс и суффикс
// отбрасываются, остаётся диапазон строк старого файла (1-based, включительно).
export function changedRegion(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const startLine = prefix + 1;
  const endLine = a.length - suffix;
  if (endLine < startLine) {
    // Вставка без удаления старых строк: правка привязана к строке prefix.
    const anchor = Math.max(1, prefix + 1);
    return { startLine: anchor, endLine: anchor };
  }
  return { startLine, endLine };
}

// Сдвиг разрешённой области после правки внутри неё или выше неё.
export function shiftScope(scope, editStart, editEnd, delta) {
  if (delta === 0) return scope;
  if (editEnd < scope.startLine) {
    return { ...scope, startLine: scope.startLine + delta, endLine: scope.endLine + delta };
  }
  if (editStart >= scope.startLine && editEnd <= scope.endLine) {
    return { ...scope, endLine: scope.endLine + delta };
  }
  return scope;
}
