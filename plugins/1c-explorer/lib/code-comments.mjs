// Разбор блока комментариев, который просмотрщик ZCode прикладывает к сообщению.
// Формат (см. сборку _tn в ZCode):
//   # Code comments:
//
//   ## Comment
//   File: src/CommonModules/X/Module.bsl
//   Side: R
//   Lines: 99-101
//   Selected text:
//   ```
//   <текст>
//   ```
//   Comment:
//   <комментарий пользователя>

const SECTION_HEADER = "# Code comments:";
const BLOCK_HEADER = /^## Comment(?:\s+\d+)?\s*$/;

export function parseCodeComments(prompt) {
  if (typeof prompt !== "string" || prompt.length === 0) return [];
  const headerAt = prompt.lastIndexOf(SECTION_HEADER);
  if (headerAt < 0) return [];

  const body = prompt.slice(headerAt + SECTION_HEADER.length);
  const blocks = body.split(/\n(?=## Comment(?:\s+\d+)?\s*\n)/);

  const comments = [];
  for (const raw of blocks) {
    const parsed = parseBlock(raw);
    if (parsed) comments.push(parsed);
  }
  return comments;
}

export function parseBlock(raw) {
  if (typeof raw !== "string") return null;
  const lines = raw.replace(/^\r?\n/, "").split(/\r?\n/);
  if (!BLOCK_HEADER.test(lines[0]?.trim() ?? "")) return null;

  const fields = {};
  let i = 1;
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const match = /^(File|Side|Lines):\s*(.*)$/.exec(line);
    if (match) {
      fields[match[1]] = match[2].trim();
      continue;
    }
    if (/^Selected text:\s*$/.test(line)) {
      i += 1;
      break;
    }
    if (/^Comment:\s*$/.test(line)) {
      fields.Comment = lines.slice(i + 1).join("\n").trim();
      i = lines.length;
      break;
    }
    // Неизвестная строка до полей — блок не наш.
    return null;
  }

  if (!fields.File) return null;

  let selectedText = "";
  if (i < lines.length && /^```/.test(lines[i])) {
    const fence = [];
    i += 1;
    for (; i < lines.length; i += 1) {
      if (/^```\s*$/.test(lines[i])) break;
      fence.push(lines[i]);
    }
    selectedText = fence.join("\n");
    i += 1;
  }

  let comment = fields.Comment ?? "";
  if (i < lines.length && /^Comment:\s*$/.test(lines[i])) {
    comment = lines.slice(i + 1).join("\n").trim();
  }

  const range = parseLines(fields.Lines);
  if (!range) return null;

  return {
    file: fields.File,
    side: fields.Side ?? "",
    startLine: range.startLine,
    endLine: range.endLine,
    selectedText,
    comment,
  };
}

export function parseLines(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) return null;
  return { startLine: start, endLine: end };
}
