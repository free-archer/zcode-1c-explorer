// CodeMirror 6: язык 1С поверх общего лексера, тема панели, подсветка строк
// относительно HEAD, Ctrl+клик/F12 и сохранение по Ctrl/Cmd+S.
//
// Лексер (lib/bsl-lexer.mjs) — единственный источник классификации: панель
// только рисует то, что он разметил, поэтому редактор и серверные инструменты
// не расходятся в понятиях комментария, строки или ключевого слова.

import { EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration, EditorView, GutterMarker, WidgetType, drawSelection, gutter, highlightActiveLine,
  highlightActiveLineGutter, keymap, lineNumbers,
} from "@codemirror/view";
import {
  HighlightStyle, StreamLanguage, bracketMatching, codeFolding, foldGutter, foldKeymap,
  foldService, indentOnInput, syntaxHighlighting,
} from "@codemirror/language";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { gotoLine, highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { tags } from "@lezer/highlight";

import { lexLine } from "../lib/bsl-lexer.mjs";
import { chainAt, parseCallee } from "../lib/bsl-navigation.mjs";
import { findMethod, foldRangeFor, parseOutline } from "../lib/bsl-outline.mjs";

const ROUTINE_KEYWORDS = /^(процедура|функция|конецпроцедуры|конецфункции|procedure|function|endprocedure|endfunction)$/iu;

const TOKEN_TAG = {
  comment: "lineComment",
  string: "string",
  queryKeyword: "keyword",
  date: "atom",
  number: "number",
  keyword: "keyword",
  operatorKeyword: "operatorKeyword",
  annotation: "annotation",
  preprocessor: "meta",
  punct: "punctuation",
  operator: "bslOperator",
  sign: "bslSign",
  routine: "bslRoutine",
  call: "bslCall",
  type: "bslType",
  variable: "bslVariable",
  plain: null,
};

export const bslLanguage = StreamLanguage.define({
  name: "bsl",
  // Роли идентификаторов из лексера: имя объявления, вызов, тип, переменная.
  tokenTable: {
    bslRoutine: tags.definition(tags.variableName),
    bslCall: tags.function(tags.variableName),
    bslType: tags.typeName,
    bslVariable: tags.variableName,
    bslOperator: tags.operator,
    bslSign: tags.bracket,
  },
  startState: () => ({ lex: { inString: false }, tokens: null, index: 0 }),
  copyState: (state) => ({ lex: { ...state.lex }, tokens: state.tokens, index: state.index }),
  token(stream, state) {
    if (stream.sol() || state.tokens === null) {
      const result = lexLine(stream.string, state.lex);
      state.tokens = result.tokens;
      state.lex = result.state;
      state.index = 0;
    }
    const tokens = state.tokens;
    while (state.index < tokens.length && tokens[state.index].end <= stream.pos) state.index += 1;
    const token = tokens[state.index];
    if (token === undefined) {
      if (stream.pos < stream.string.length) stream.pos = stream.string.length;
      return null;
    }
    if (stream.pos < token.start) {
      stream.pos = token.start;
      return null;
    }
    stream.pos = token.end;
    if (token.type === "keyword" && ROUTINE_KEYWORDS.test(stream.string.slice(token.start, token.end))) {
      return "controlKeyword";
    }
    return TOKEN_TAG[token.type] ?? null;
  },
});

// Цвета — только через --bslx-*: палитра zcode ничего не переопределяет и
// следует теме хоста, остальные пресеты задают лишь цвета кода. Курсив и
// начертание тоже переменные: светлые и тёмные пресеты различаются.
export const bslHighlightStyle = HighlightStyle.define([
  { tag: tags.lineComment, color: "var(--bslx-comment, var(--color-text-secondary, #6b7280))", fontStyle: "var(--bslx-comment-font, italic)" },
  { tag: tags.comment, color: "var(--bslx-comment, var(--color-text-secondary, #6b7280))", fontStyle: "var(--bslx-comment-font, italic)" },
  { tag: tags.string, color: "var(--bslx-string, #b3261e)" },
  { tag: tags.atom, color: "var(--bslx-date, #7c3aed)" },
  { tag: tags.number, color: "var(--bslx-number, #7a4f01)" },
  { tag: tags.keyword, color: "var(--bslx-keyword, #1a54c8)" },
  { tag: tags.controlKeyword, color: "var(--bslx-keyword, #1a54c8)", fontWeight: "var(--bslx-control-weight, 600)" },
  { tag: tags.operatorKeyword, color: "var(--bslx-keyword, #1a54c8)" },
  { tag: tags.annotation, color: "var(--bslx-annotation, #0f766e)" },
  { tag: tags.meta, color: "var(--bslx-preprocessor, #7c3aed)", fontStyle: "var(--bslx-preprocessor-font, italic)" },
  { tag: tags.punctuation, color: "var(--bslx-punct, var(--color-text-secondary, #444b55))" },
  { tag: tags.operator, color: "var(--bslx-operator, var(--bslx-punct, var(--color-text-secondary, #444b55)))" },
  { tag: tags.bracket, color: "var(--bslx-sign, var(--bslx-punct, var(--color-text-secondary, #444b55)))" },
  { tag: tags.variableName, color: "var(--bslx-variable, var(--bslx-fg, var(--color-text-primary, #1c1f24)))" },
  { tag: tags.function(tags.variableName), color: "var(--bslx-call, var(--bslx-fg, var(--color-text-primary, #1c1f24)))" },
  { tag: tags.definition(tags.variableName), color: "var(--bslx-routine, var(--bslx-fg, var(--color-text-primary, #1c1f24)))" },
  { tag: tags.typeName, color: "var(--bslx-type, var(--bslx-fg, var(--color-text-primary, #1c1f24)))" },
]);

const outlineCache = new WeakMap();

function outlineOf(state) {
  const key = state.doc;
  let outline = outlineCache.get(key);
  if (outline === undefined) {
    outline = parseOutline(key.toString());
    outlineCache.set(key, outline);
  }
  return outline;
}

const bslFoldService = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart);
  const range = foldRangeFor(outlineOf(state), line.number);
  if (range === null) return null;
  const bounded = Math.min(range.endLine, state.doc.lines);
  return { from: line.to, to: state.doc.line(bounded).from };
});

const theme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "12.5px",
    backgroundColor: "var(--bslx-bg, var(--color-background-primary, #fff))",
    color: "var(--bslx-fg, var(--color-text-primary, #1c1f24))",
  },
  ".cm-scroller": { fontFamily: "var(--bslx-font, ui-monospace, 'JetBrains Mono', 'Fira Code', monospace)", lineHeight: "1.5" },
  ".cm-content": { padding: "8px 0 40px", minWidth: "100%" },
  ".cm-gutters": {
    backgroundColor: "var(--bslx-gutter-bg, var(--bslx-bg, var(--color-background-primary, #fff)))",
    color: "var(--bslx-muted, var(--color-text-secondary, #5b6472))",
    border: "none",
    opacity: ".75",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--bslx-fg, #1c1f24) 6%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--bslx-fg, #1c1f24)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--bslx-selection, color-mix(in srgb, var(--bslx-accent, #2f6fdb) 28%, transparent))",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--bslx-accent, #2f6fdb) 18%, transparent)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--bslx-accent, #2f6fdb) 25%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--bslx-bg, #fff)", color: "var(--bslx-fg, #1c1f24)" },
  ".cm-panels input, .cm-panels button": { font: "inherit" },
  ".bslx-def-link": {
    textDecoration: "underline",
    textUnderlineOffset: "2px",
    textDecorationColor: "color-mix(in srgb, var(--bslx-accent, #2f6fdb) 70%, transparent)",
    cursor: "pointer",
  },
});

export const diffMarksTheme = EditorView.theme({
  ".cm-line.bslx-diff-added": {
    backgroundColor: "color-mix(in srgb, var(--bslx-added, #2e7d32) 14%, transparent)",
    boxShadow: "inset 2px 0 0 color-mix(in srgb, var(--bslx-added, #2e7d32) 55%, transparent)",
  },
  ".cm-line.bslx-diff-modified": {
    backgroundColor: "color-mix(in srgb, var(--bslx-modified, #2f6fdb) 15%, transparent)",
    boxShadow: "inset 2px 0 0 color-mix(in srgb, var(--bslx-modified, #2f6fdb) 55%, transparent)",
  },
  ".bslx-removed-lines": {
    margin: "2px 0",
    padding: "1px 0",
    backgroundColor: "color-mix(in srgb, var(--bslx-removed, #c0392b) 10%, transparent)",
    borderLeft: "2px solid color-mix(in srgb, var(--bslx-removed, #c0392b) 60%, transparent)",
    color: "color-mix(in srgb, var(--bslx-removed, #c0392b) 78%, var(--bslx-fg, #1c1f24))",
    fontFamily: "inherit",
  },
  ".bslx-removed-row": {
    display: "flex",
    gap: "6px",
    padding: "0 6px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    lineHeight: "1.5",
  },
  ".bslx-removed-sign": { flex: "0 0 auto", width: "8px", textAlign: "center", opacity: ".85" },
  ".bslx-removed-no": { flex: "0 0 auto", minWidth: "26px", textAlign: "right", opacity: ".55" },
  ".bslx-removed-text": { flex: "1 1 auto", minWidth: "0" },
  ".bslx-removed-more": { padding: "0 6px", opacity: ".7", fontStyle: "italic" },
  ".cm-bslx-diff-gutter": {
    backgroundColor: "var(--bslx-bg, #fff)",
    width: "10px",
    minWidth: "10px",
    opacity: "1",
  },
  ".cm-bslx-diff-gutter .cm-gutterElement": { padding: "0", display: "flex", justifyContent: "center" },
  ".bslx-gmark-del": {
    width: "0",
    height: "0",
    marginTop: "5px",
    borderLeft: "5px solid color-mix(in srgb, var(--bslx-removed, #c0392b) 85%, transparent)",
    borderTop: "4px solid transparent",
    borderBottom: "4px solid transparent",
    display: "block",
  },
});

const setDiffMarks = StateEffect.define();

class RemovedMarker extends GutterMarker {
  constructor(count) {
    super();
    this.count = count;
  }

  eq(other) {
    return other.count === this.count;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "bslx-gmark-del";
    element.title = `В HEAD здесь удалено строк: ${this.count}`;
    return element;
  }
}

const REMOVED_ROWS_LIMIT = 8;

// Удалённые строки показываются прямо в редакторе красной вставкой до
// первой строки изменённого блока: в тексте их уже нет, но искать их
// в отдельном окне сравнения — лишний шаг.
class RemovedLinesWidget extends WidgetType {
  constructor(lines) {
    super();
    this.lines = lines;
  }

  eq(other) {
    return this.lines.length === other.lines.length
      && this.lines.every((line, index) => line.text === other.lines[index].text
        && line.oldNo === other.lines[index].oldNo);
  }

  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "bslx-removed-lines";
    wrap.title = `В HEAD здесь удалено строк: ${this.lines.length}`;
    for (const line of this.lines.slice(0, REMOVED_ROWS_LIMIT)) {
      const row = document.createElement("div");
      row.className = "bslx-removed-row";
      const sign = document.createElement("span");
      sign.className = "bslx-removed-sign";
      sign.textContent = "−";
      const number = document.createElement("span");
      number.className = "bslx-removed-no";
      number.textContent = line.oldNo == null ? "" : String(line.oldNo);
      const text = document.createElement("span");
      text.className = "bslx-removed-text";
      text.textContent = line.text === "" ? "\u00a0" : line.text;
      row.append(sign, number, text);
      wrap.append(row);
    }
    if (this.lines.length > REMOVED_ROWS_LIMIT) {
      const more = document.createElement("div");
      more.className = "bslx-removed-more";
      more.textContent = `… ещё ${this.lines.length - REMOVED_ROWS_LIMIT} стр.`;
      wrap.append(more);
    }
    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

function marksFor(doc, marks) {
  const items = [];
  const addLine = (lineNumber, className) => {
    const bounded = Math.max(1, Math.min(lineNumber, doc.lines));
    items.push({ block: false, range: Decoration.line({ class: className }).range(doc.line(bounded).from) });
  };
  for (const line of marks.added ?? []) addLine(line, "bslx-diff-added");
  for (const line of marks.modified ?? []) addLine(line, "bslx-diff-modified");
  const gutters = [];
  for (const gap of marks.removedAt ?? []) {
    const bounded = Math.max(1, Math.min(gap.line, doc.lines));
    const position = doc.line(bounded).from;
    const visible = (gap.lines ?? []).filter((line) => String(line.text ?? "").trim() !== "");
    if (visible.length > 0) {
      const widget = Decoration.widget({
        widget: new RemovedLinesWidget(visible),
        block: true,
        side: -1,
      }).range(position);
      items.push({ block: true, range: widget });
    }
    gutters.push(new RemovedMarker(gap.count).range(position));
  }
  items.sort((left, right) => left.range.from - right.range.from || Number(right.block) - Number(left.block));
  gutters.sort((left, right) => left.from - right.from);
  return { decorations: Decoration.set(items.map((item) => item.range), true), gutter: RangeSet.of(gutters, true) };
}

const diffMarksField = StateField.define({
  create: () => ({ decorations: Decoration.none, gutter: RangeSet.empty }),
  update(value, transaction) {
    if (!transaction.docChanged) {
      for (const effect of transaction.effects) {
        if (effect.is(setDiffMarks)) return marksFor(transaction.state.doc, effect.value);
      }
      return value;
    }
    return {
      decorations: value.decorations.map(transaction.changes),
      gutter: value.gutter.map(transaction.changes),
    };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const diffGutter = gutter({
  class: "cm-bslx-diff-gutter",
  markers: (view) => view.state.field(diffMarksField, false)?.gutter ?? RangeSet.empty,
});

export function applyDiffMarks(view, marks) {
  view.dispatch({ effects: setDiffMarks.of(marks ?? {}) });
}

const MAC = typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform ?? navigator.userAgent ?? "");

function navigatesWith(event) {
  if (event.metaKey === true) return true;
  return event.ctrlKey === true && !MAC;
}

const hoveredChains = new WeakMap();
const setHoveredChain = StateEffect.define();

const hoveredChainField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) return value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setHoveredChain)) continue;
      const range = effect.value;
      return range === null
        ? Decoration.none
        : Decoration.set([Decoration.mark({ class: "bslx-def-link" }).range(range.from, range.to)]);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function chainAtPosition(state, position) {
  const line = state.doc.lineAt(position);
  const chain = chainAt(line.text, position - line.from);
  if (chain === null) return null;
  return { chain: chain.text, from: line.from + chain.start, to: line.from + chain.end };
}

function navigableAt(view, position) {
  const hit = chainAtPosition(view.state, position);
  if (hit === null) return null;
  const callee = parseCallee(hit.chain);
  if (callee === null) return null;
  if (callee.kind === "local" && findMethod(outlineOf(view.state), callee.name) === undefined) return null;
  return hit;
}

function setHover(view, range) {
  const previous = hoveredChains.get(view) ?? null;
  if (previous === null && range === null) return;
  if (previous !== null && range !== null && previous.from === range.from && previous.to === range.to) return;
  if (range === null) hoveredChains.delete(view);
  else hoveredChains.set(view, range);
  view.dispatch({ effects: setHoveredChain.of(range) });
}

function followAt(view, position, handlers) {
  const hit = chainAtPosition(view.state, position);
  if (hit === null) return false;
  const line = view.state.doc.lineAt(position);
  handlers.onGoToDefinition?.({ chain: hit.chain, line: line.number, ch: position - line.from });
  return true;
}

function stateFor(handlers, text) {
  return EditorState.create({
    doc: text,
    extensions: [
      diffMarksField,
      diffGutter,
      hoveredChainField,
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      bracketMatching(),
      indentOnInput(),
      codeFolding(),
      foldGutter({ openText: "▾", closedText: "▸" }),
      bslFoldService,
      bslLanguage,
      syntaxHighlighting(bslHighlightStyle),
      theme,
      diffMarksTheme,
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            handlers.onSave?.();
            return true;
          },
        },
        {
          key: "F12",
          preventDefault: true,
          run: (view) => followAt(view, view.state.selection.main.head, handlers),
        },
        {
          key: "Mod-Enter",
          preventDefault: true,
          run: () => {
            handlers.onQuery?.();
            return true;
          },
        },
        {
          key: "Mod-g",
          preventDefault: true,
          run: gotoLine,
        },
        {
          key: "Alt-ArrowLeft",
          preventDefault: true,
          run: () => {
            handlers.onHistory?.(-1);
            return true;
          },
        },
        {
          key: "Alt-ArrowRight",
          preventDefault: true,
          run: () => {
            handlers.onHistory?.(1);
            return true;
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...foldKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) handlers.onChange?.(update.state.doc.toString());
        if (!update.selectionSet && !update.docChanged) return;
        handlers.onSelection?.(currentSelection(update.view));
      }),
      EditorView.domEventHandlers({
        mousedown: (event, view) => {
          if (event.button !== 0) return false;
          if (!navigatesWith(event)) {
            setHover(view, null);
            return false;
          }
          const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (position === null || navigableAt(view, position) === null) return false;
          event.preventDefault();
          setHover(view, null);
          return followAt(view, position, handlers);
        },
        mousemove: (event, view) => {
          if (!navigatesWith(event)) {
            setHover(view, null);
            return false;
          }
          const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
          setHover(view, position === null ? null : navigableAt(view, position));
          return false;
        },
        mouseleave: (event, view) => {
          setHover(view, null);
          return false;
        },
        keyup: (event, view) => {
          if (event.key === "Control" || event.key === "Meta") setHover(view, null);
          return false;
        },
        contextmenu: (event, view) => {
          if (navigatesWith(event)) {
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (position !== null && navigableAt(view, position) !== null) {
              event.preventDefault();
              return true;
            }
          }
          if (view.state.selection.main.empty) return false;
          event.preventDefault();
          handlers.onContextMenu?.({ x: event.clientX, y: event.clientY });
          return true;
        },
      }),
    ],
  });
}

export function currentSelection(view) {
  const range = view.state.selection.main;
  const text = view.state.doc;
  const headLine = text.lineAt(range.head);
  return {
    startLine: text.lineAt(range.from).number,
    endLine: text.lineAt(range.to).number,
    empty: range.empty,
    from: range.from,
    to: range.to,
    text: text.sliceString(range.from, range.to),
    cursor: { line: headLine.number, ch: range.head - headLine.from },
  };
}

export function createEditor({ parent, text, handlers }) {
  const view = new EditorView({
    state: stateFor(handlers, text),
    parent,
  });
  view.scrollDOM.addEventListener("scroll", () => {
    handlers.onScroll?.(view.scrollDOM.scrollTop);
  }, { passive: true });
  return view;
}

export function resetEditorText(view, handlers, text) {
  view.setState(stateFor(handlers, text));
  view.scrollDOM.scrollTop = 0;
}

export function editorOutline(view) {
  return outlineOf(view.state);
}

export function editorText(view) {
  return view.state.doc.toString();
}

export function placeCaret(view, lineNumber, ch = 0) {
  const doc = view.state.doc;
  const bounded = Math.max(1, Math.min(Number.isFinite(lineNumber) ? lineNumber : 1, doc.lines));
  const line = doc.line(bounded);
  const offset = Math.max(0, Math.min(Number.isFinite(ch) ? ch : 0, line.length));
  const position = line.from + offset;
  view.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: "center" }),
  });
  view.focus();
}

export function selectLines(view, startLine, endLine) {
  const doc = view.state.doc;
  const from = doc.line(Math.min(startLine, doc.lines)).from;
  const to = doc.line(Math.min(endLine, doc.lines)).to;
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: "center" }),
  });
  view.focus();
}

export function restoreEditorPosition(view, { cursor = null, scrollTop = 0 } = {}) {
  const doc = view.state.doc;
  const lineNumber = Math.max(1, Math.min(Number.isFinite(cursor?.line) ? cursor.line : 1, doc.lines));
  const line = doc.line(lineNumber);
  const ch = Math.max(0, Math.min(Number.isFinite(cursor?.ch) ? cursor.ch : 0, line.length));
  view.dispatch({ selection: { anchor: line.from + ch } });
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  view.scrollDOM.scrollTop = top;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (view.dom?.isConnected !== false) view.scrollDOM.scrollTop = top;
    });
  }
}

export function replaceAllText(view, text, { cursor = null, scrollTop = 0 } = {}) {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
  });
  restoreEditorPosition(view, { cursor, scrollTop });
}
