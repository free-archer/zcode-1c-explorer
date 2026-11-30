// Разбор унифицированного диффа: нужен, чтобы разрешить ApplyPatch, когда
// все изменяемые строки попадают в область, и отклонить остальные случаи.

export function patchTextOf(toolInput) {
  if (!toolInput || typeof toolInput !== "object") return null;
  for (const key of ["patch", "diff", "input", "text"]) {
    const value = toolInput[key];
    if (typeof value === "string" && /(^|\n)@@ /.test(value)) return value;
  }
  return null;
}

export function parseHunks(text) {
  if (typeof text !== "string") return [];
  const hunks = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let match;
  while ((match = re.exec(text)) !== null) {
    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    hunks.push({ oldStart, oldCount, newCount });
  }
  return hunks;
}

// Диапазон старого файла, который затрагивает патч (1-based, включительно).
export function hunkRange(hunk) {
  if (hunk.oldCount === 0) {
    const anchor = Math.max(1, hunk.oldStart);
    return { startLine: anchor, endLine: anchor };
  }
  const startLine = Math.max(1, hunk.oldStart);
  return { startLine, endLine: hunk.oldStart + hunk.oldCount - 1 };
}

export function patchDelta(hunks) {
  return hunks.reduce((sum, hunk) => sum + (hunk.newCount - hunk.oldCount), 0);
}
