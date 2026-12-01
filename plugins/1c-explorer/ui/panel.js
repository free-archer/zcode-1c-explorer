import { App, PostMessageTransport } from "./vendor/app-with-deps.js";
import {
  applyDiffMarks, createEditor, currentSelection, editorOutline, editorText, placeCaret,
  resetEditorText, restoreEditorPosition, selectLines,
} from "./editor.mjs";
import { ENFORCEMENT, enforcementLabel, fingerprint, renderPromptMessage } from "../lib/bsl-context.mjs";
import { diffLines, diffRows, lineDiff, lineMarks, quickDiffSummary } from "../lib/bsl-diff.mjs";
import { describeDefinitionMiss, parseCallee } from "../lib/bsl-navigation.mjs";
import { methodAtLine, parseOutline } from "../lib/bsl-outline.mjs";

const app = new App(
  { name: "1c-explorer", version: "0.4.8" },
  { tools: { listChanged: true } },
  { autoResize: false },
);

const ui = {
  list: document.getElementById("list"),
  sidebar: document.getElementById("sidebar"),
  sidebarTitle: document.getElementById("sidebar-title-text"),
  filter: document.getElementById("filter"),
  searchMode: document.getElementById("search-mode"),
  regex: document.getElementById("regex"),
  regexLabel: document.getElementById("regex-label"),
  rootSelect: document.getElementById("root-select"),
  comment: document.getElementById("comment"),
  add: document.getElementById("add"),
  save: document.getElementById("save"),
  reload: document.getElementById("reload"),
  diff: document.getElementById("diff"),
  diffCount: document.getElementById("diff-count"),
  settings: document.getElementById("settings"),
  toggleTree: document.getElementById("toggle-tree"),
  toggleMethods: document.getElementById("toggle-methods"),
  sidebarClose: document.getElementById("sidebar-close"),
  sidebarBack: document.getElementById("sidebar-back"),
  status: document.getElementById("status"),
  target: document.getElementById("target-chip"),
  targetText: document.getElementById("target-text"),
  queryOpen: document.getElementById("query-open"),
  targetMode: document.getElementById("target-mode"),
  filePath: document.getElementById("file-path"),
  fileMeta: document.getElementById("file-meta"),
  statusChip: document.getElementById("status-chip"),
  scopeChip: document.getElementById("scope-chip"),
  dirtyDot: document.getElementById("dirty-dot"),
  editor: document.getElementById("editor"),
  empty: document.getElementById("empty"),
  outline: document.getElementById("outline"),
  methods: document.getElementById("methods"),
  outlineSplit: document.getElementById("outline-split"),
  outlineClose: document.getElementById("outline-close"),
  banner: document.getElementById("banner"),
  bannerText: document.getElementById("banner-text"),
  menu: document.getElementById("menu"),
  modal: document.getElementById("modal-root"),
};

const state = {
  workspace: "",
  roots: [],
  root: "",
  config: { enforcement: "strict", palette: "zcode", roots: [] },
  scopes: [],
  file: null,
  editor: null,
  outline: { methods: [], regions: [], totalLines: 1 },
  selection: null,
  pickedMethod: null,
  dirty: false,
  baseHash: "",
  loading: false,
  expanded: new Set(),
  listings: new Map(),
  sidebarMode: "tree",
  sidebarHidden: false,
  outlineVisible: true,
  outlineShare: 0.44,
  collapsedRegions: new Set(),
  objectOpen: new Set(),
  git: { available: false, files: [], byPath: new Map(), folderMarks: new Map(), reason: "" },
  gitBase: null,
  gitBaseError: "",
  gitOptional: false,
  quick: { changed: false, added: 0, removed: 0 },
  history: [],
  historyIndex: -1,
  lastCursor: null,
  scrollTop: 0,
  pendingChange: null,
  saving: false,
  watching: false,
  booted: false,
  treeSeq: 0,
  fileSeq: 0,
  switching: false,
  pendingHostResult: null,
  timers: { search: null, outline: null, view: null, marks: null, watch: null, report: null },
};

// --- MCP ---

async function callTool(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: args });
  const data = result?.structuredContent ?? {};
  if (result?.isError || data.error) {
    const code = data.error?.code ?? "ERROR";
    const message = data.error?.message
      ?? result?.content?.find((item) => item.type === "text")?.text
      ?? "Ошибка инструмента";
    const error = new Error(message);
    error.code = code;
    error.data = data;
    throw error;
  }
  return data;
}

async function callRoot(name, args = {}) {
  try {
    return await callTool(name, args);
  } catch (error) {
    if (error.code !== "ROOT_UNKNOWN") throw error;
    // Корень устарел: перечитываем список и один раз повторяем запрос.
    await refreshBootstrap();
    if (state.roots.length === 0) throw error;
    if (!state.roots.some((root) => root.path === state.root)) {
      state.root = state.roots[0].path;
      syncRootSelect();
    }
    return callTool(name, { ...args, root: state.root });
  }
}

async function refreshBootstrap() {
  const data = await callTool("app_bootstrap", {});
  state.workspace = data.workspace;
  state.roots = data.roots ?? [];
  state.config = data.config ?? state.config;
  state.scopes = data.scope?.scopes ?? state.scopes;
  if (!state.roots.some((root) => root.path === state.root)) {
    state.root = state.roots[0]?.path ?? "";
  }
  syncRootSelect();
  applyPalette(state.config.palette);
  syncScopeUi();
}

// --- статус и ошибки ---

let statusTimer = null;

function setStatus(message, isError = false, { sticky = false } = {}) {
  ui.status.textContent = message ?? "";
  ui.status.className = isError ? "status error" : "status";
  if (statusTimer) clearTimeout(statusTimer);
  if (!sticky && message) {
    statusTimer = setTimeout(() => {
      if (ui.status.textContent === message) ui.status.textContent = "";
    }, 9000);
  }
}

function showError(error) {
  setStatus(error?.message ?? String(error), true, { sticky: true });
}

// --- тема и палитра ---

function applyTheme(theme) {
  const value = theme === "dark" || theme === "light"
    ? theme
    : (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.documentElement.dataset.theme = value;
}

function applyPalette(palette) {
  // Класс темы — palette-<имя>; zcode ничего не переопределяет и следует теме хоста.
  for (const name of [...document.documentElement.classList]) {
    if (name.startsWith("palette-")) document.documentElement.classList.remove(name);
  }
  if (palette !== "zcode") document.documentElement.classList.add(`palette-${palette}`);
}

// --- корни ---

function syncRootSelect() {
  ui.rootSelect.textContent = "";
  for (const root of state.roots) {
    const option = document.createElement("option");
    option.value = root.path;
    option.textContent = state.roots.length > 1 ? `${root.label} — ${root.path}` : root.label;
    option.title = root.path;
    option.selected = root.path === state.root;
    ui.rootSelect.append(option);
  }
  ui.rootSelect.classList.toggle("hidden", state.roots.length <= 1);
}

function rootLabel() {
  const root = state.roots.find((item) => item.path === state.root);
  return root?.label ?? state.root;
}

async function switchRoot(root, { restore = true, force = false } = {}) {
  if (!root) {
    showEmpty("Нет корня кодовой базы. Добавьте корень в настройках ⚙.");
    ui.outline.classList.add("hidden");
    ui.outlineSplit.classList.add("hidden");
    return;
  }
  if (!force && root === state.root && state.booted && state.file !== null) return;
  state.switching = true;
  state.fileSeq += 1; // отменяем незавершённое открытие файла из старого корня
  // На первом входе вид ещё не прочитан: запись пустого снимка затёрла бы
  // сохранённый открытый модуль до того, как мы его восстановим.
  if (state.booted) {
    try {
      await flushViewState();
    } catch {
      // Старый корень мог перестать быть разрешённым после смены настроек:
      // сохранение вида — не повод не переключиться.
    }
  }
  state.root = root;
  state.file = null;
  state.dirty = false;
  state.expanded = new Set();
  state.listings = new Map();
  state.objectOpen = new Set();
  state.outline = { methods: [], regions: [], totalLines: 1 };
  state.git = { available: false, files: [], byPath: new Map(), folderMarks: new Map(), reason: "" };
  state.gitBase = null;
  state.gitBaseError = "";
  syncRootSelect();
  showEmpty("Загрузка кодовой базы…");
  ui.outline.classList.add("hidden");
  ui.outlineSplit.classList.add("hidden");
  ui.filter.value = "";
  try {
    const data = await callRoot("app_state_get", { root: state.root });
    const saved = data.state;
    if (saved) {
      state.expanded = new Set(saved.expanded ?? []);
      state.outlineVisible = saved.outlineVisible !== false;
      state.outlineShare = clampShare(saved.outlineShare ?? 0.44);
      if (saved.openPath) {
        await openFile(saved.openPath, {
          restore: true,
          cursor: saved.cursor,
          scrollTop: saved.scrollTop,
          dirty: saved.dirty,
          silentHistory: true,
        });
      }
    }
    await renderTree();
    await refreshGitStatus(true);
    if (!state.file) showEmpty("Выберите модуль в дереве слева");
  } catch (error) {
    showError(error);
    await renderTree();
  } finally {
    state.switching = false;
    if (!state.file) state.loading = false;
    const pending = state.pendingHostResult;
    state.pendingHostResult = null;
    if (pending && state.booted) {
      handleHostResult(pending).catch(showError);
    } else if (pending) {
      state.pendingHostResult = pending;
    }
  }
}

// --- дерево ---

async function ensureListing(path) {
  if (state.listings.has(path)) return state.listings.get(path);
  const data = await callRoot("app_tree", { root: state.root, path });
  state.listings.set(path, data.entries ?? []);
  return data.entries ?? [];
}

function showEmpty(text) {
  ui.empty.textContent = text;
  ui.empty.classList.remove("hidden");
}

function hideEmpty() {
  ui.empty.classList.add("hidden");
}

async function expandAncestors(path) {
  const parts = String(path).split("/");
  parts.pop();
  let current = "";
  for (const part of parts) {
    current = current === "" ? part : `${current}/${part}`;
    state.expanded.add(current);
  }
}

async function renderTree() {
  if (state.sidebarMode !== "tree") return;
  const seq = ++state.treeSeq;
  const scroll = ui.list.scrollTop;
  ui.sidebarTitle.textContent = "Кодовая база";
  syncTreeButton();
  if (!state.root) {
    ui.list.textContent = "";
    ui.list.append(note("Нет корня кодовой базы. Добавьте корень в настройках ⚙."));
    return;
  }
  const container = document.createElement("div");
  try {
    await buildTreeLevel("", container, 0);
    if (container.childElementCount === 0) container.append(note("Модули .bsl не найдены"));
  } catch (error) {
    container.append(note(`Не удалось прочитать дерево: ${error.message}`));
  }
  // Пока дерево читалось, мог начаться более свежий рендер (открытие файла,
  // обновление git). Поздний ответ не должен перебивать свежий.
  if (seq !== state.treeSeq || state.sidebarMode !== "tree") return;
  ui.list.textContent = "";
  ui.list.append(container);
  ui.list.scrollTop = scroll;
}

async function buildTreeLevel(parent, container, depth) {
  const entries = await ensureListing(parent);
  for (const entry of entries) {
    if (entry.type === "dir") {
      const row = document.createElement("div");
      row.className = "row dir";
      row.style.paddingLeft = `${6 + depth * 11}px`;
      row.dataset.path = entry.path;
      const twisty = document.createElement("span");
      twisty.className = "twisty";
      twisty.textContent = state.expanded.has(entry.path) ? "▾" : "▸";
      row.append(twisty, document.createTextNode(entry.name));
      const mark = state.git.folderMarks.get(entry.path);
      if (mark) {
        row.dataset.change = mark;
        const badge = document.createElement("span");
        badge.className = "status-letter";
        badge.textContent = "●";
        badge.title = `Изменения внутри: ${kindLabel(mark)}`;
        row.append(badge);
      }
      container.append(row);
      if (state.expanded.has(entry.path)) {
        const childBox = document.createElement("div");
        container.append(childBox);
        try {
          await buildTreeLevel(entry.path, childBox, depth + 1);
        } catch (error) {
          childBox.append(note(`Не удалось прочитать ${entry.path}: ${error.message}`));
        }
      }
      row.addEventListener("click", async () => {
        if (state.expanded.has(entry.path)) state.expanded.delete(entry.path);
        else {
          state.expanded.add(entry.path);
          try {
            await ensureListing(entry.path);
          } catch (error) {
            showError(error);
          }
        }
        await renderTree();
        scheduleViewState();
      });
      continue;
    }
    const row = document.createElement("div");
    row.className = "row file" + (state.file?.path === entry.path ? " active" : "");
    row.style.paddingLeft = `${16 + depth * 11}px`;
    row.dataset.path = entry.path;
    row.title = entry.path;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = entry.name;
    row.append(name);
    if (entry.size === 0) {
      const empty = document.createElement("span");
      empty.className = "muted";
      empty.textContent = " · пусто";
      row.append(empty);
    }
    const mark = state.git.byPath.get(entry.path);
    if (mark) {
      row.dataset.change = mark;
      const badge = document.createElement("span");
      badge.className = "status-letter";
      badge.textContent = statusLetter(mark);
      badge.title = kindLabel(mark);
      row.append(badge);
    }
    row.addEventListener("click", () => openFile(entry.path, { pushHistory: true }).catch(showError));
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      showMenu(event.clientX, event.clientY, [
        { label: "Открыть модуль", action: () => openFile(entry.path, { pushHistory: true }).catch(showError) },
        { label: "Скопировать путь", action: () => copyText(entry.path) },
        { label: "Показать в дереве", action: () => revealInTree(entry.path) },
      ]);
    });
    container.append(row);
  }
}

async function revealInTree(path) {
  await expandAncestors(path);
  setSidebarMode("tree");
  await renderTree();
  const row = ui.list.querySelector(`[data-path="${cssEscape(path)}"]`);
  row?.scrollIntoView({ block: "center" });
}

function note(text) {
  const element = document.createElement("div");
  element.className = "empty";
  element.textContent = text;
  return element;
}

// --- поиск ---

let searchSeq = 0;

const SEARCH_PLACEHOLDERS = {
  modules: "Модуль: имя или путь…",
  code: "Код: подстрока или регулярка…",
  objects: "Объект 1С: синоним, имя, тип…",
};

function debounceSearch() {
  if (state.timers.search) clearTimeout(state.timers.search);
  state.timers.search = setTimeout(() => runSearch().catch(showError), 220);
}

async function runSearch() {
  const query = ui.filter.value.trim();
  const mode = ui.searchMode.value;
  ui.regexLabel.classList.toggle("hidden", mode !== "code");
  const seq = ++searchSeq;
  if (query === "") {
    setSidebarMode("tree");
    await renderTree();
    return;
  }
  if (mode === "objects") {
    await runObjectSearch(query, seq);
    return;
  }
  setSidebarMode("search");
  ui.sidebarTitle.textContent = mode === "code" ? "Поиск по коду" : "Поиск модулей";
  ui.list.textContent = "";
  ui.list.append(note("Ищу…"));
  try {
    if (mode === "code") {
      const data = await callRoot("app_search", {
        root: state.root,
        query,
        regexp: ui.regex.checked,
        limit: 200,
      });
      if (seq !== searchSeq) return;
      renderCodeHits(data.hits ?? []);
    } else {
      const data = await callTool("list_modules", { query, root: state.root });
      if (seq !== searchSeq) return;
      renderModuleHits(data.modules ?? []);
    }
  } catch (error) {
    if (seq === searchSeq) {
      ui.list.textContent = "";
      ui.list.append(note(error.message));
    }
  }
}

function renderModuleHits(modules) {
  ui.list.textContent = "";
  if (modules.length === 0) {
    ui.list.append(note("Ничего не найдено: попробуйте название объекта или папки"));
    return;
  }
  for (const item of modules) {
    const row = document.createElement("div");
    row.className = "row" + (state.file?.path === item.path ? " active" : "");
    row.title = item.path;
    row.textContent = item.path;
    row.addEventListener("click", () => openFile(item.path, { pushHistory: true }).catch(showError));
    ui.list.append(row);
  }
}

function renderCodeHits(hits) {
  ui.list.textContent = "";
  if (hits.length === 0) {
    ui.list.append(note("Совпадений нет"));
    return;
  }
  let current = null;
  let group = null;
  for (const hit of hits) {
    if (hit.path !== current) {
      current = hit.path;
      group = document.createElement("div");
      const title = document.createElement("div");
      title.className = "search-group";
      title.textContent = hit.path;
      title.title = hit.path;
      group.append(title);
      ui.list.append(group);
    }
    const row = document.createElement("div");
    row.className = "search-hit";
    const line = document.createElement("span");
    line.className = "line";
    line.textContent = String(hit.line);
    const text = document.createElement("span");
    text.className = "text";
    text.textContent = hit.text.trim().slice(0, 200);
    row.append(line, text);
    row.addEventListener("click", () => {
      openFile(hit.path, { pushHistory: true, line: hit.line }).catch(showError);
    });
    group.append(row);
  }
}

async function runObjectSearch(query, seq) {
  setSidebarMode("objects");
  ui.sidebarTitle.textContent = "Объекты 1С";
  ui.list.textContent = "";
  ui.list.append(note("Ищу объекты…"));
  try {
    const data = await callRoot("app_objects", { root: state.root, query, limit: 150 });
    if (seq !== searchSeq) return;
    renderObjects(data.objects ?? []);
  } catch (error) {
    if (seq === searchSeq) {
      ui.list.textContent = "";
      ui.list.append(note(error.message));
    }
  }
}

function renderObjects(objects) {
  ui.list.textContent = "";
  if (objects.length === 0) {
    ui.list.append(note("Объекты не найдены: ищите по синониму, имени или типу"));
    return;
  }
  const groups = new Map();
  for (const object of objects) {
    if (!groups.has(object.type)) groups.set(object.type, []);
    groups.get(object.type).push(object);
  }
  for (const [type, items] of groups) {
    const title = document.createElement("div");
    title.className = "search-group";
    title.textContent = `${type} · ${items.length}`;
    ui.list.append(title);
    for (const object of items) {
      const row = document.createElement("div");
      row.className = "obj-row";
      row.title = object.path;
      row.textContent = object.name;
      if (object.synonym && object.synonym.toLowerCase() !== object.name.toLowerCase()) {
        const synonym = document.createElement("span");
        synonym.className = "muted";
        synonym.textContent = ` — ${object.synonym}`;
        row.append(synonym);
      }
      row.addEventListener("click", () => {
        const key = `${object.collection}/${object.name}`;
        if (state.objectOpen.has(key)) state.objectOpen.delete(key);
        else state.objectOpen.add(key);
        renderObjects(objects);
      });
      ui.list.append(row);
      const key = `${object.collection}/${object.name}`;
      if (!state.objectOpen.has(key)) continue;
      for (const module of object.modules ?? []) {
        const moduleRow = document.createElement("div");
        moduleRow.className = "obj-row";
        moduleRow.style.paddingLeft = "34px";
        moduleRow.textContent = module.split("/").slice(-2).join("/");
        moduleRow.title = module;
        moduleRow.addEventListener("click", () => openFile(module, { pushHistory: true }).catch(showError));
        ui.list.append(moduleRow);
      }
    }
  }
}

function setSidebarMode(mode) {
  state.sidebarMode = mode;
  syncTreeButton();
  // Изменения — отдельный режим; поле поиска его не сбрасывает молча.
  if (mode !== "changes" && mode !== "search" && mode !== "objects") {
    ui.filter.value = "";
  }
}

// --- файл ---

async function openFile(path, options = {}) {
  if (!state.root) return;
  if (options.root && options.root !== state.root) {
    state.root = options.root;
    state.expanded = new Set();
    state.listings = new Map();
    syncRootSelect();
  }
  if (state.dirty && state.file && state.file.path !== path) {
    const choice = await askDirty();
    if (choice === "cancel") return;
    if (choice === "save") {
      const saved = await saveFile();
      if (!saved) return;
    }
  }
  const previous = state.file
    ? { root: state.root, path: state.file.path, line: state.lastCursor?.line ?? 1, ch: state.lastCursor?.ch ?? 0 }
    : null;
  const seq = ++state.fileSeq;
  state.loading = true;
  setStatus(`Читаю ${path}…`);
  try {
    const data = await callRoot("app_file", { root: state.root, path });
    if (seq !== state.fileSeq) return; // поздний ответ старого корня/файла
    const dirty = options.dirty && options.dirty.path === data.path ? options.dirty : null;
    state.file = {
      path: data.path,
      root: data.root,
      text: data.text,
      hash: data.hash,
      mtime: data.mtime,
      size: data.size,
      bom: data.bom,
      eol: data.eol,
      lines: data.lines,
    };
    state.baseHash = data.hash;
    state.dirty = false;
    state.outline = parseOutline(data.text);
    state.collapsedRegions = new Set();
    state.pickedMethod = null;
    const initialText = dirty ? dirty.text : data.text;
    if (dirty) {
      state.dirty = true;
      state.baseHash = dirty.baseHash || data.hash;
    }
    if (!state.editor) {
      state.editor = createEditor({ parent: ui.editor, text: initialText, handlers });
    } else {
      resetEditorText(state.editor, handlers, initialText);
    }
    hideEmpty();
    updateDirtyUi();
    updateMeta();
    renderOutline();
    updateOutlineVisibility();
    closeBanner();
    state.gitBase = null;
    state.gitBaseError = "";
    state.gitOptional = false;
    state.quick = { changed: false, added: 0, removed: 0 };
    updateStatusChip();
    await loadGitBase();
    if (previous && options.pushHistory) {
      pushHistory(previous);
      state.historyIndex = state.history.length - 1;
    }
    if (options.line !== undefined) {
      placeCaret(state.editor, options.line, options.ch ?? 0);
    } else if (options.restore || dirty) {
      restoreEditorPosition(state.editor, {
        cursor: options.cursor ?? state.lastCursor,
        scrollTop: options.scrollTop ?? 0,
      });
    } else {
      restoreEditorPosition(state.editor, { cursor: { line: 1, ch: 0 }, scrollTop: 0 });
    }
    state.lastCursor = currentSelection(state.editor).cursor;
    await refreshGitStatus(true);
    await expandAncestors(data.path);
    await renderTree();
    setStatus("");
    scheduleReportView();
    scheduleViewState();
    startWatch();
  } finally {
    if (seq === state.fileSeq) state.loading = false;
  }
}

function updateMeta() {
  if (!state.file) {
    ui.filePath.textContent = "Файл не выбран";
    ui.fileMeta.textContent = "";
    return;
  }
  ui.filePath.textContent = state.file.path;
  ui.filePath.title = `${state.root}/${state.file.path}`;
  ui.fileMeta.textContent = `${state.file.lines} стр. · ${state.file.hash}`;
  ui.fileMeta.title = `BOM: ${state.file.bom ? "да" : "нет"}, EOL: ${state.file.eol === "\r\n" ? "CRLF" : "LF"}, размер: ${state.file.size} Б`;
}

function updateDirtyUi() {
  ui.dirtyDot.classList.toggle("hidden", !state.dirty);
  ui.save.classList.toggle("hidden", !state.dirty);
  updateAddButton();
}

async function saveFile(force = false) {
  if (!state.file || !state.editor || !state.dirty || state.saving) return !state.dirty;
  state.saving = true;
  updateAddButton();
  try {
    setStatus("Сохраняю…");
    const text = editorText(state.editor);
    const result = await callRoot("app_save", {
      root: state.root,
      path: state.file.path,
      text,
      expectHash: state.baseHash,
      force,
    });
    state.file.hash = result.hash;
    state.file.mtime = result.mtime;
    state.file.size = result.size;
    state.file.text = text;
    state.baseHash = result.hash;
    state.dirty = false;
    updateDirtyUi();
    updateMeta();
    closeBanner();
    setStatus("Сохранено");
    await loadGitBase();
    await refreshGitStatus(true);
    scheduleViewState();
    return true;
  } catch (error) {
    if (error.code === "FILE_CHANGED") {
      const choice = await askConflict();
      if (choice === "reload") {
        await openFile(state.file.path, { restore: false });
        return true;
      }
      if (choice === "force") {
        state.saving = false;
        return saveFile(true);
      }
      return false;
    }
    showError(error);
    return false;
  } finally {
    state.saving = false;
    updateAddButton();
  }
}

async function reloadFile({ showDiff = false } = {}) {
  if (!state.file) return;
  if (state.dirty) {
    const choice = await askDirty();
    if (choice === "cancel") return;
    if (choice === "save") {
      const saved = await saveFile();
      if (!saved) return;
    }
  }
  const oldText = state.editor ? editorText(state.editor) : state.file.text;
  const path = state.file.path;
  await openFile(path, { restore: true, cursor: state.lastCursor, scrollTop: state.scrollTop });
  if (showDiff && state.file) {
    const summary = lineDiff(oldText, editorText(state.editor));
    if (summary.changed) {
      const hunk = summary.hunks[0];
      const from = hunk.startLine;
      const to = Math.max(from, from + hunk.added.length - 1);
      selectLines(state.editor, from, to);
      setStatus(`Файл изменился: L${from}–L${to} (−${summary.removedCount} +${summary.addedCount})`);
    }
  }
}

// --- редактирование и выделение ---

function updateOutlineSoon() {
  if (state.timers.outline) clearTimeout(state.timers.outline);
  state.timers.outline = setTimeout(() => {
    if (!state.editor) return;
    state.outline = editorOutline(state.editor);
    renderOutline();
  }, 180);
}

function updateMarksSoon() {
  if (state.timers.marks) clearTimeout(state.timers.marks);
  state.timers.marks = setTimeout(() => recomputeDiffMarks(), 220);
}

const handlers = {
  onChange() {
    if (state.loading || !state.file) return;
    state.dirty = true;
    updateDirtyUi();
    updateOutlineSoon();
    updateMarksSoon();
    updateTarget();
    scheduleViewState();
  },
  onSelection(selection) {
    if (!state.editor) return;
    state.selection = selection;
    state.lastCursor = selection.cursor;
    if (state.pickedMethod && (selection.empty
      || selection.startLine !== state.pickedMethod.startLine
      || selection.endLine !== state.pickedMethod.endLine)) {
      state.pickedMethod = null;
    }
    updateTarget();
    scheduleReportView();
    scheduleViewState();
    highlightActiveMethod();
  },
  onSave() {
    saveFile().catch(showError);
  },
  onGoToDefinition(hit) {
    goToDefinition(hit).catch(showError);
  },
  onHistory(direction) {
    navigateHistory(direction);
  },
  onScroll(top) {
    state.scrollTop = top;
    scheduleViewState();
  },
  onQuery() {
    openQueryDialog();
  },
  onContextMenu({ x, y }) {
    showSelectionMenu(x, y);
  },
};

function computeTarget() {
  if (!state.file || !state.editor) return { error: "Файл не открыт" };
  const selection = currentSelection(state.editor);
  if (!selection.empty) {
    const startLine = Math.min(selection.startLine, selection.endLine);
    const endLine = Math.max(selection.startLine, selection.endLine);
    const picked = state.pickedMethod;
    if (picked && startLine === picked.startLine && endLine === picked.endLine) {
      return {
        mode: "method",
        startLine,
        endLine,
        method: picked,
        directives: picked.directives,
        exported: picked.exported,
      };
    }
    if (picked) state.pickedMethod = null;
    if (endLine - startLine + 1 > 2000) {
      return { error: "Выделено больше 2000 строк — приложите меньший фрагмент" };
    }
    return {
      mode: "selection",
      startLine,
      endLine,
      method: null,
      directives: [],
      exported: false,
    };
  }
  // Оглавление обновляется с debounce: на большом модуле парсить его на
  // каждое движение курсора слишком дорого, а границы метода от набора
  // строки не меняются.
  const outline = state.outline;
  const method = methodAtLine(outline, selection.cursor.line);
  if (!method) return { error: "Курсор вне метода: выделите фрагмент вручную" };
  if (!method.closed) {
    return { error: `Метод «${method.name}» не закрыт — границы неоднозначны, выделите фрагмент вручную` };
  }
  return {
    mode: "method",
    startLine: method.startLine,
    endLine: method.endLine,
    method,
    directives: method.directives,
    exported: method.exported,
  };
}

function updateTarget() {
  const target = computeTarget();
  if (target.error) {
    ui.targetText.textContent = target.error;
    ui.targetMode.classList.add("hidden");
    ui.queryOpen.classList.add("hidden");
    ui.queryOpen.disabled = true;
    ui.add.disabled = true;
    return;
  }
  const what = target.method
    ? `Метод ${target.method.name}${target.method.exported ? " (Экспорт)" : ""}`
    : "Выделение";
  ui.targetText.textContent = `${what}: L${target.startLine}–L${target.endLine} (${target.endLine - target.startLine + 1} стр.)`;
  ui.targetMode.textContent = target.method ? "метод" : "выделение";
  ui.targetMode.classList.remove("hidden");
  ui.queryOpen.classList.remove("hidden");
  updateAddButton();
}

function updateAddButton() {
  const target = computeTarget();
  const disabled = Boolean(target.error) || state.saving || state.adding || !state.file;
  ui.add.disabled = disabled;
  ui.queryOpen.disabled = disabled;
}

// --- область правки ---

// Чип в строке файла — видимое напоминание, что ограничение ещё действует.
// Без него снять «залипшую» область было нечем: она привязана к рабочей
// области и живёт до нового фрагмента, закрытия панели или TTL.
function syncScopeUi() {
  const scope = state.scopes[0];
  if (!scope) {
    ui.scopeChip.classList.add("hidden");
    ui.scopeChip.textContent = "";
    ui.scopeChip.title = "";
    return;
  }
  const name = scope.display ?? scope.path ?? "файл";
  const lines = scope.startLine === scope.endLine ? scope.startLine : `${scope.startLine}–${scope.endLine}`;
  const mode = scope.enforcement ?? state.config.enforcement;
  ui.scopeChip.textContent = `ограничение: ${enforcementLabel(mode)} · снять`;
  ui.scopeChip.title = `Правки разрешены только в ${name} L${lines}. Нажмите, чтобы снять ограничение.`;
  ui.scopeChip.classList.remove("hidden");
}

async function clearScope() {
  try {
    const data = await callTool("app_close_scope", {});
    state.scopes = data.scope?.scopes ?? [];
    syncScopeUi();
    setStatus(data.cleared?.length > 0
      ? "Ограничение снято: агент снова может править любой модуль."
      : "Активной области правки не было.");
  } catch (error) {
    showError(error);
  }
}

// --- «Добавить в чат» ---

async function addToChat(options = {}) {
  if (!state.file || !state.editor || state.adding) return false;
  const target = options.target ?? computeTarget();
  if (target.error) {
    setStatus(target.error, true);
    return false;
  }
  const comment = String(options.comment ?? ui.comment.value).trim();
  const task = comment;
  const enforcement = options.enforcement ?? state.config.enforcement;
  const text = editorText(state.editor);
  const lines = text.split("\n");
  const code = lines.slice(target.startLine - 1, target.endLine).join("\n");
  if (code.trim() === "") {
    setStatus("Выбранный фрагмент пуст — нечего прикладывать", true);
    return false;
  }
  const fp = fingerprint(code);
  state.adding = true;
  updateAddButton();
  setStatus("Фиксирую область…");
  try {
    const scope = await callRoot("app_set_scope", {
      root: state.root,
      path: state.file.path,
      startLine: target.startLine,
      endLine: target.endLine,
      mode: target.mode,
      method: target.method?.name,
      directives: target.directives,
      exported: target.exported,
      selectedText: code.slice(0, 4000),
      comment,
      fingerprint: fp,
      enforcement,
    });
    const scopePath = scope.path ?? scope.display;
    const promptTarget = {
      path: scopePath,
      root: scope.root,
      startLine: scope.startLine,
      endLine: scope.endLine,
      code,
      fingerprint: fp,
      totalLines: lines.length,
      method: scope.method ?? null,
      directives: Array.isArray(scope.directives) ? scope.directives : [],
      exported: scope.exported === true,
      kind: scope.mode === "method" ? "method" : "selection",
    };
    const rootNote = state.roots.length > 1 ? rootLabel() : "";
    let prompt = renderPromptMessage(promptTarget, {
      task,
      enforcement,
      rootLabel: rootNote,
    });
    if (state.dirty) {
      prompt += "\n\n[!] В редакторе есть несохранённые правки: перед правкой сохраните файл, иначе версия цели на диске не совпадёт.";
    }
    await app.updateModelContext({
      content: [{ type: "text", text: prompt }],
      structuredContent: {
        file: scopePath,
        root: scope.root,
        startLine: scope.startLine,
        endLine: scope.endLine,
        mode: scope.mode,
        method: scope.method,
        revision: state.file.hash,
        fingerprint: fp,
        enforcement,
      },
    });
    ui.comment.value = "";
    state.scopes = [scope];
    syncScopeUi();
    const range = `L${scope.startLine}–${scope.endLine}`;
    setStatus(`Фрагмент приложен к следующему сообщению: ${scopePath} ${range}, ${enforcementLabel(enforcement)}`);
    scheduleViewState();
    return true;
  } catch (error) {
    showError(error);
    return false;
  } finally {
    state.adding = false;
    updateAddButton();
  }
}

// Окно запроса по фрагменту — как в диалоге комментария ZCode: чипы
// «файл / метод | выделение / строки / режим», большое поле задачи и
// приложение фрагмента к следующему сообщению (само сообщение отправляет
// пользователь — иначе ZCode каждый раз спрашивает подтверждение).
function chipElement(text, className = "", title = "") {
  const chip = document.createElement("span");
  chip.className = className ? `chip ${className}` : "chip";
  chip.textContent = text;
  if (title) chip.title = title;
  return chip;
}

function openQueryDialog() {
  if (!state.file || !state.editor || state.adding) return;
  if (ui.modal.childElementCount > 0) return;
  const target = computeTarget();
  if (target.error) {
    setStatus(target.error, true);
    return;
  }
  // Режим — свойство этого запроса: по умолчанию берётся из настроек,
  // в диалоге переключается чипом. В free в чат уходит только фрагмент,
  // адрес и задача — без правил правки.
  const modes = [ENFORCEMENT.strict, ENFORCEMENT.soft, ENFORCEMENT.free];
  let mode = modes.includes(state.config.enforcement) ? state.config.enforcement : ENFORCEMENT.strict;
  let modeChip = null;
  let area = null;
  let modal = null;
  let attachButton = null;

  const syncModeChip = () => {
    if (!modeChip) return;
    modeChip.textContent = `${enforcementLabel(mode)} ▾`;
    modeChip.title = mode === ENFORCEMENT.free
      ? "Фрагмент уходит как контекст, ограничений на правки нет. Нажмите, чтобы сменить режим"
      : mode === ENFORCEMENT.soft
        ? "Границы держатся протоколом, правки штатным Edit. Нажмите, чтобы сменить режим"
        : "Правки вне диапазона запрещены. Нажмите, чтобы сменить режим";
  };
  const cycleMode = () => {
    mode = modes[(modes.indexOf(mode) + 1) % modes.length];
    syncModeChip();
  };

  const run = async () => {
    if (state.adding || !area) return;
    attachButton.disabled = true;
    const ok = await addToChat({ comment: area.value, target, enforcement: mode });
    if (ok) {
      modal.close();
      return;
    }
    attachButton.disabled = false;
    area.focus();
  };

  modal = openModal({
    title: "Запрос по фрагменту",
    body: (body) => {
      const chips = document.createElement("div");
      chips.className = "chips";
      modeChip = chipElement("", "click");
      modeChip.tabIndex = 0;
      modeChip.addEventListener("click", cycleMode);
      modeChip.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          cycleMode();
        }
      });
      syncModeChip();
      chips.append(
        chipElement(state.file.path, "path", state.file.path),
        chipElement(target.method ? "метод" : "выделение"),
        chipElement(`L${target.startLine}–L${target.endLine}`),
        modeChip,
      );
      area = document.createElement("textarea");
      area.rows = 5;
      area.placeholder = "Что сделать с этим кодом? Например: добавить проверку на пустой Отказ и логирование";
      area.value = ui.comment.value;
      area.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          run();
        }
      });
      const hint = document.createElement("div");
      hint.className = "muted dialog-hint";
      hint.textContent = "Ctrl+Enter — приложить. Чип режима переключается кликом. Фрагмент и текст задачи приложатся к следующему сообщению; отправьте его из чата.";
      body.append(chips, area, hint);
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    },
    actions: [
      { label: "Вставить в чат", primary: true, action: () => run() },
    ],
  });
  const buttons = modal.element.querySelectorAll(".actions button");
  attachButton = buttons[0] ?? null;
}

// --- оглавление модуля ---

function renderOutline() {
  const scroll = ui.methods.scrollTop;
  ui.methods.textContent = "";
  if (!state.file) return;
  const outline = state.outline;
  const items = [];
  for (const region of outline.regions) {
    items.push({ type: "region", line: region.startLine, endLine: region.endLine, depth: region.depth, region });
  }
  for (const method of outline.methods) {
    items.push({ type: "method", line: method.startLine, endLine: method.endLine, depth: method.region.length, method });
  }
  items.sort((left, right) => left.line - right.line || (left.type === "region" ? -1 : 1));
  let hiddenDepth = null;
  for (const item of items) {
    if (hiddenDepth !== null && item.line > hiddenDepth) {
      if (item.type === "region" && item.endLine <= hiddenDepth) continue;
      if (item.type === "method") continue;
      hiddenDepth = null;
    }
    if (item.type === "region") {
      const row = document.createElement("div");
      row.className = "region";
      row.style.paddingLeft = `${7 + item.depth * 11}px`;
      const collapsed = state.collapsedRegions.has(`${item.region.startLine}:${item.region.name}`);
      row.textContent = `${collapsed ? "▸" : "▾"} #Область ${item.region.name}`;
      row.title = `Строки ${item.region.startLine}–${item.region.endLine}`;
      row.addEventListener("click", () => {
        const key = `${item.region.startLine}:${item.region.name}`;
        if (state.collapsedRegions.has(key)) state.collapsedRegions.delete(key);
        else state.collapsedRegions.add(key);
        renderOutline();
      });
      if (collapsed) hiddenDepth = item.endLine;
      ui.methods.append(row);
      continue;
    }
    const method = item.method;
    const row = document.createElement("div");
    row.className = "method";
    row.dataset.line = String(method.startLine);
    row.style.paddingLeft = `${8 + item.depth * 11}px`;
    row.title = `${method.kind === "function" ? "Функция" : "Процедура"} ${method.name}${method.exported ? " Экспорт" : ""}, строки ${method.startLine}–${method.endLine}${method.closed ? "" : " (не закрыт)"}`;
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = method.kind === "function" ? "Ф" : "П";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = method.name;
    const start = document.createElement("span");
    start.className = "start";
    start.textContent = String(method.signatureLine ?? method.startLine);
    row.append(kind, name);
    if (method.exported) {
      const badge = document.createElement("span");
      badge.className = "export";
      badge.textContent = "Экспорт";
      row.append(badge);
    }
    row.append(start);
    row.addEventListener("click", () => {
      state.pickedMethod = method.closed ? method : null;
      selectLines(state.editor, method.startLine, method.endLine);
      if (!method.closed) setStatus(`Метод «${method.name}» не закрыт: строка КонецПроцедуры не найдена`, true);
      updateTarget();
    });
    ui.methods.append(row);
  }
  highlightActiveMethod();
  ui.methods.scrollTop = scroll;
}

function highlightActiveMethod() {
  if (!ui.methods) return;
  const selection = state.editor ? currentSelection(state.editor) : null;
  const line = selection ? (selection.empty ? selection.cursor.line : selection.startLine) : 0;
  for (const row of ui.methods.querySelectorAll(".method")) {
    row.classList.toggle("active", Number(row.dataset.line) === line);
  }
}

function updateOutlineVisibility() {
  ui.toggleMethods.classList.toggle("hidden", !state.file);
  const visible = Boolean(state.file) && state.outlineVisible;
  ui.outline.classList.toggle("hidden", !visible);
  ui.outlineSplit.classList.toggle("hidden", !visible);
  ui.toggleMethods.classList.toggle("active", visible);
  if (!visible) return;
  const share = clampShare(state.outlineShare);
  ui.outline.style.flex = `0 0 calc(${(share * 100).toFixed(2)}% - 3px)`;
}

function clampShare(value) {
  return Math.min(0.7, Math.max(0.22, Number.isFinite(value) ? value : 0.44));
}

// --- git ---

function refreshGitMarks() {
  const byPath = new Map();
  const folderMarks = new Map();
  const priority = ["conflicted", "deleted", "renamed", "modified", "added", "copied", "untracked"];
  const rank = (kind) => {
    const index = priority.indexOf(kind);
    return index === -1 ? priority.length : index;
  };
  for (const file of state.git.files) {
    byPath.set(file.path, file.kind);
    const parts = file.path.split("/");
    parts.pop();
    let current = "";
    for (const part of parts) {
      current = current === "" ? part : `${current}/${part}`;
      const existing = folderMarks.get(current);
      if (existing === undefined || rank(file.kind) < rank(existing)) folderMarks.set(current, file.kind);
    }
  }
  state.git.byPath = byPath;
  state.git.folderMarks = folderMarks;
}

async function refreshGitStatus(silent = false) {
  if (!state.root) return;
  try {
    const data = await callRoot("app_git_status", { root: state.root, limit: 400 });
    state.git = {
      available: data.available === true,
      files: data.files ?? [],
      reason: data.reason ?? "",
      repoRoot: data.repoRoot ?? null,
      truncated: data.truncated === true,
      byPath: new Map(),
      folderMarks: new Map(),
    };
    refreshGitMarks();
    ui.diffCount.textContent = state.git.available ? String(state.git.files.length) : "";
    ui.diff.title = state.git.available
      ? `Изменённые файлы: ${state.git.files.length}${state.git.truncated ? " (список обрезан)" : ""}`
      : `git: ${state.git.reason || "недоступен"}`;
    if (state.sidebarMode === "changes") renderChanges();
    await renderTree();
  } catch (error) {
    state.git = { available: false, files: [], reason: error.message, byPath: new Map(), folderMarks: new Map() };
    ui.diffCount.textContent = "";
    ui.diff.title = `git: ${error.message}`;
    if (!silent) showError(error);
  }
}

async function loadGitBase() {
  if (!state.file) return;
  state.gitBase = null;
  state.gitBaseError = "";
  try {
    const data = await callRoot("app_git_diff", { root: state.root, path: state.file.path });
    if (!data.available) {
      state.gitBaseError = data.reason ?? "git недоступен";
      state.gitOptional = /не входит в git/.test(state.gitBaseError);
      updateStatusChip();
      if (state.editor) applyDiffMarks(state.editor, {});
      return;
    }
    if (data.base?.binary) {
      state.gitBaseError = "файл в HEAD бинарный";
    } else if (data.base?.tooLarge) {
      state.gitBaseError = "файл в HEAD больше 2 МБ";
    } else {
      state.gitBase = {
        base: data.base?.exists ? (data.base.text ?? "") : "",
        current: data.current?.text ?? "",
        head: data.head ?? "",
        exists: data.base?.exists === true,
      };
    }
    recomputeDiffMarks();
  } catch (error) {
    state.gitBaseError = error.message;
    updateStatusChip();
  }
}

function recomputeDiffMarks() {
  if (!state.file || !state.editor) return;
  if (!state.gitBase) {
    applyDiffMarks(state.editor, {});
    state.quick = { changed: false, added: 0, removed: 0 };
    updateStatusChip();
    return;
  }
  const current = editorText(state.editor);
  const diff = diffLines(state.gitBase.base, current);
  const marks = lineMarks(diff.hunks);
  applyDiffMarks(state.editor, marks);
  state.quick = quickDiffSummary(state.gitBase.base, current);
  updateStatusChip();
}

function updateStatusChip() {
  const chip = ui.statusChip;
  chip.classList.remove("hidden", "warn", "error", "ok", "click");
  chip.onclick = null;
  if (!state.file) {
    chip.classList.add("hidden");
    return;
  }
  if (!state.gitBase) {
    if (state.gitOptional) {
      chip.textContent = "git недоступен";
      chip.title = state.gitBaseError || "корень не входит в git-репозиторий";
      return;
    }
    chip.classList.add("error", "click");
    chip.textContent = "⚠ нет подсветки";
    chip.title = state.gitBaseError || "сравнение с HEAD не удалось";
    chip.onclick = () => loadGitBase().catch(showError);
    return;
  }
  if (state.quick.changed) {
    chip.classList.add("warn", "click");
    chip.textContent = `изменён +${state.quick.added} −${state.quick.removed}`;
    chip.title = `Сравнение с HEAD${state.gitBase.head ? ` (${state.gitBase.head})` : ""}: нажмите, чтобы открыть`;
    chip.onclick = () => showDiff(state.file.path).catch(showError);
    return;
  }
  chip.classList.add("ok");
  chip.textContent = "нет изменений";
  chip.title = `Файл совпадает с HEAD${state.gitBase.head ? ` (${state.gitBase.head})` : ""}`;
}

function statusLetter(kind) {
  return {
    modified: "M", added: "A", deleted: "D", renamed: "R", copied: "C", untracked: "U", conflicted: "!",
  }[kind] ?? "M";
}

function kindLabel(kind) {
  return {
    modified: "изменён", added: "добавлен", deleted: "удалён", renamed: "переименован",
    copied: "скопирован", untracked: "не отслеживается", conflicted: "конфликт",
  }[kind] ?? kind;
}

function renderChanges() {
  ui.list.textContent = "";
  ui.sidebarTitle.textContent = "Изменения git";
  if (!state.git.available) {
    ui.list.append(note(`Git недоступен: ${state.git.reason || "корень не в репозитории"}. Панель работает без сравнения с HEAD.`));
    return;
  }
  if (state.git.files.length === 0) {
    ui.list.append(note("Изменений нет"));
    return;
  }
  const groups = [
    { title: "Проиндексировано", files: state.git.files.filter((file) => file.staged) },
    { title: "Изменения", files: state.git.files.filter((file) => file.unstaged) },
  ];
  const shown = new Set();
  for (const group of groups) {
    if (group.files.length === 0) continue;
    const title = document.createElement("div");
    title.className = "search-group";
    title.textContent = group.title;
    ui.list.append(title);
    for (const file of group.files) {
      if (shown.has(file.path)) continue;
      shown.add(file.path);
      const row = document.createElement("div");
      row.className = "row";
      row.dataset.change = file.kind;
      row.title = `${file.path} — ${kindLabel(file.kind)}`;
      row.textContent = file.path;
      const letter = document.createElement("span");
      letter.className = "status-letter";
      letter.textContent = statusLetter(file.kind);
      row.append(letter);
      row.addEventListener("click", () => showDiff(file.path).catch(showError));
      ui.list.append(row);
    }
  }
  if (state.git.truncated) ui.list.append(note("Список обрезан: в репозитории больше 400 изменённых файлов."));
}

// --- сравнение с HEAD ---

async function showDiff(path) {
  const data = await callRoot("app_git_diff", {
    root: state.root,
    path,
    basePath: state.git.files.find((file) => file.path === path)?.origPath ?? undefined,
  });
  if (!data.available) {
    setStatus(`Git недоступен: ${data.reason}`, true);
    return;
  }
  if (data.base?.binary || data.current?.binary) {
    setStatus("Бинарный файл: сравнение текстом невозможно", true);
    return;
  }
  if (data.base?.tooLarge || data.current?.tooLarge) {
    setStatus("Файл больше 2 МБ: сравнение не открыто", true);
    return;
  }
  const base = data.base?.exists ? (data.base.text ?? "") : "";
  const current = path === state.file?.path && state.editor
    ? editorText(state.editor)
    : (data.current?.text ?? "");
  const diff = diffLines(base, current, { context: 4 });
  const rows = diffRows(diff.hunks);

  const modal = openModal({
    title: `${path}${data.head ? ` · HEAD ${data.head}` : ""}`,
    wide: true,
    body: (body) => {
      if (!diff.changed) {
        body.append(note("Изменений относительно HEAD нет"));
        return;
      }
      const summary = document.createElement("div");
      summary.className = "status";
      summary.style.marginBottom = "8px";
      summary.textContent = `+${diff.addedCount} −${diff.removedCount}`;
      body.append(summary);
      const wrap = document.createElement("div");
      wrap.className = "diff-wrap";
      body.append(wrap);
      const render = () => {
        const unified = wrap.clientWidth > 0 ? wrap.clientWidth < 620 : window.innerWidth < 760;
        wrap.textContent = "";
        for (const row of rows) {
          wrap.append(diffRowElement(row, unified));
        }
      };
      render();
      const observer = new ResizeObserver(render);
      observer.observe(wrap);
    },
    actions: [
      {
        label: "Открыть файл",
        primary: true,
        action: () => {
          modal.close();
          openFile(path, { pushHistory: true }).catch(showError);
        },
      },
      { label: "Закрыть", action: () => modal.close() },
    ],
  });
}

function diffRowElement(row, unified) {
  if (row.kind === "hunk") {
    const element = document.createElement("div");
    element.className = "diff-hunk";
    element.textContent = row.text;
    return element;
  }
  if (unified) {
    const makeRow = (kind, oldNo, newNo, text) => {
      const element = document.createElement("div");
      element.className = "diff-row unified";
      const oldCell = document.createElement("div");
      oldCell.className = "diff-no";
      oldCell.textContent = oldNo ?? "";
      const newCell = document.createElement("div");
      newCell.className = "diff-no";
      newCell.textContent = newNo ?? "";
      const textCell = document.createElement("div");
      textCell.className = `diff-text ${kind}`;
      textCell.textContent = text;
      element.append(oldCell, newCell, textCell);
      return element;
    };
    if (row.kind === "chg") {
      // В unified-виде замена — это две строки: иначе старая версия
      // исчезает и сравнение врёт.
      const box = document.createElement("div");
      box.append(
        makeRow("del", row.oldNo, null, `- ${row.oldText ?? ""}`),
        makeRow("add", null, row.newNo, `+ ${row.newText ?? ""}`),
      );
      return box;
    }
    if (row.kind === "del") return makeRow("del", row.oldNo, null, `- ${row.oldText ?? ""}`);
    if (row.kind === "add") return makeRow("add", null, row.newNo, `+ ${row.newText ?? ""}`);
    return makeRow("ctx", row.oldNo, row.newNo, `  ${row.newText ?? ""}`);
  }
  const element = document.createElement("div");
  element.className = "diff-row";
  const oldNo = document.createElement("div");
  oldNo.className = "diff-no";
  oldNo.textContent = row.oldNo ?? "";
  const oldText = document.createElement("div");
  oldText.className = `diff-text ${row.kind === "ctx" ? "ctx" : row.kind === "add" ? "" : row.kind === "chg" ? "chg-old" : "del"}`;
  oldText.textContent = row.oldText ?? "";
  const newNo = document.createElement("div");
  newNo.className = "diff-no";
  newNo.textContent = row.newNo ?? "";
  const newText = document.createElement("div");
  newText.className = `diff-text ${row.kind === "ctx" ? "ctx" : row.kind === "del" ? "" : row.kind === "chg" ? "chg-new" : "add"}`;
  newText.textContent = row.newText ?? "";
  element.append(oldNo, oldText, newNo, newText);
  return element;
}

// --- переход по коду и история ---

function pushHistory(entry) {
  if (!entry) return;
  const last = state.history[state.historyIndex];
  if (last && last.root === entry.root && last.path === entry.path && last.line === entry.line) return;
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(entry);
  if (state.history.length > 50) state.history.shift();
  state.historyIndex = state.history.length - 1;
}

function navigateHistory(direction) {
  const index = state.historyIndex + direction;
  if (index < 0 || index >= state.history.length) {
    setStatus(direction < 0 ? "Раньше переходов нет" : "Позже переходов нет");
    return;
  }
  state.historyIndex = index;
  const entry = state.history[index];
  if (!entry) return;
  const run = async () => {
    if (entry.root !== state.root) {
      await switchRoot(entry.root, { restore: true, force: true });
    }
    await openFile(entry.path, { restore: true, cursor: { line: entry.line ?? 1, ch: entry.ch ?? 0 }, silentHistory: true });
    placeCaret(state.editor, entry.line ?? 1, entry.ch ?? 0);
  };
  run().catch(showError);
}

async function goToDefinition({ chain, line, ch }) {
  const callee = parseCallee(chain);
  if (!callee) {
    setStatus(`«${chain}» — не вызов метода, переходить некуда`);
    return;
  }
  const current = state.file
    ? { root: state.root, path: state.file.path, line: state.lastCursor?.line ?? line, ch: state.lastCursor?.ch ?? ch }
    : null;
  if (callee.kind === "local") {
    const outline = editorOutline(state.editor);
    const method = outline.methods.find((entry) => entry.name.toLowerCase() === callee.name.toLowerCase());
    if (!method) {
      setStatus(`В модуле ${state.file?.path ?? ""} нет метода ${callee.name}`, true);
      return;
    }
    if (current) pushHistory(current);
    placeCaret(state.editor, method.signatureLine);
    return;
  }
  let result = await callRoot("app_definition", { root: state.root, chain });
  if (!result.found && state.roots.length > 1) {
    // Общий модуль может лежать в другом корне: клик не должен упираться в него.
    result = await callTool("app_definition", { chain });
  }
  if (!result.found) {
    setStatus(describeDefinitionMiss(result), true);
    return;
  }
  if (current) pushHistory(current);
  await openFile(result.path, { pushHistory: false, restore: false, root: result.root });
  placeCaret(state.editor, result.line, 0);
  setStatus(`Определение: ${result.path}:${result.line}`);
}

// --- наблюдение за файлом ---

function startWatch() {
  if (state.timers.watch) clearInterval(state.timers.watch);
  state.timers.watch = setInterval(checkFileChanged, 2500);
}

async function checkFileChanged() {
  if (!state.file || state.watching || !state.booted || state.saving) return;
  state.watching = true;
  try {
    const data = await callRoot("app_file_meta", { root: state.root, path: state.file.path });
    if (!data.exists) {
      showBanner(`Файл удалён или переименован: ${state.file.path}`, { error: true });
      return;
    }
    if (data.hash && data.hash !== state.baseHash) {
      state.pendingChange = { hash: data.hash, mtime: data.mtime };
      if (state.dirty) {
        showBanner("Файл изменился на диске. В редакторе есть несохранённые правки — сохранение спросит о конфликте.");
      } else {
        showBanner("Файл изменился на диске.", {
          actionLabel: "Показать",
          action: () => reloadFile({ showDiff: true }).catch(showError),
        });
      }
      await refreshGitStatus(true);
    }
  } catch {
    // Сбой поллинга не должен засорять статус: следующая попытка повторит.
  } finally {
    state.watching = false;
  }
}

function showBanner(message, { actionLabel = "", action = null, error = false } = {}) {
  ui.banner.classList.remove("hidden");
  ui.banner.classList.toggle("error", error);
  ui.banner.querySelectorAll("button").forEach((button) => button.remove());
  ui.bannerText.textContent = message;
  if (actionLabel && action) {
    const button = document.createElement("button");
    button.textContent = actionLabel;
    button.addEventListener("click", action);
    ui.banner.append(button);
  }
  const close = document.createElement("button");
  close.className = "icon";
  close.textContent = "×";
  close.addEventListener("click", closeBanner);
  ui.banner.append(close);
}

function closeBanner() {
  ui.banner.classList.add("hidden");
  ui.banner.querySelectorAll("button").forEach((button) => button.remove());
  state.pendingChange = null;
}

// --- состояние вида ---

function scheduleViewState() {
  if (!state.booted) return;
  if (state.timers.view) clearTimeout(state.timers.view);
  state.timers.view = setTimeout(() => flushViewState().catch(() => {}), 800);
}

async function flushViewState() {
  if (!state.root) return;
  const payload = {
    openPath: state.file?.path ?? null,
    expanded: [...state.expanded],
    cursor: state.lastCursor,
    scrollTop: state.scrollTop,
    outlineVisible: state.outlineVisible,
    outlineShare: state.outlineShare,
    dirty: state.dirty && state.file && state.editor
      ? { path: state.file.path, text: editorText(state.editor), baseHash: state.baseHash }
      : null,
  };
  await callTool("app_state_set", { root: state.root, state: payload });
}

let reportTimer = null;

function scheduleReportView() {
  if (reportTimer) clearTimeout(reportTimer);
  reportTimer = setTimeout(() => {
    if (!state.file) return;
    const selection = state.editor ? currentSelection(state.editor) : null;
    callRoot("app_report_view", {
      root: state.root,
      path: state.file.path,
      startLine: selection && !selection.empty ? selection.startLine : null,
      endLine: selection && !selection.empty ? selection.endLine : null,
      text: selection && !selection.empty ? selection.text.slice(0, 2000) : "",
      cursor: selection?.cursor ?? null,
    }).catch(() => {});
  }, 300);
}

// --- меню и модальные окна ---

function showMenu(x, y, items) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "menu";
  for (const item of items) {
    if (item.separator) {
      const line = document.createElement("div");
      line.className = "sep";
      menu.append(line);
      continue;
    }
    const button = document.createElement("button");
    button.textContent = item.label;
    button.disabled = item.disabled === true;
    button.addEventListener("click", () => {
      closeMenu();
      item.action();
    });
    menu.append(button);
  }
  ui.menu.append(menu);
  menu.style.left = `${Math.min(x, window.innerWidth - 250)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - menu.offsetHeight - 12)}px`;
  requestAnimationFrame(() => {
    menu.style.top = `${Math.min(y, window.innerHeight - menu.offsetHeight - 12)}px`;
  });
}

function closeMenu() {
  ui.menu.textContent = "";
}

function showSelectionMenu(x, y) {
  const target = computeTarget();
  showMenu(x, y, [
    { label: "Запрос по фрагменту…", action: openQueryDialog, disabled: Boolean(target.error) },
    { label: "Добавить в чат", action: addToChat, disabled: Boolean(target.error) },
    { label: "Копировать фрагмент", action: () => copyText(currentSelection(state.editor).text) },
    {
      label: "Выделить весь метод",
      action: () => {
        const selection = currentSelection(state.editor);
        const method = methodAtLine(editorOutline(state.editor), selection.cursor.line);
        if (!method) {
          setStatus("На этой строке не найден метод", true);
          return;
        }
        state.pickedMethod = method.closed ? method : null;
        selectLines(state.editor, method.startLine, method.endLine);
        updateTarget();
      },
    },
  ]);
}

function openModal({ title, body, actions = [], wide = false, onClose = null }) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const modal = document.createElement("div");
  modal.className = "modal";
  if (wide) modal.style.width = "min(1100px, 96vw)";
  const header = document.createElement("header");
  const titleElement = document.createElement("span");
  titleElement.textContent = title;
  titleElement.style.fontWeight = "600";
  const grow = document.createElement("span");
  grow.className = "grow";
  const close = document.createElement("button");
  close.className = "icon";
  close.textContent = "×";
  header.append(titleElement, grow, close);
  const bodyElement = document.createElement("div");
  bodyElement.className = "body";
  const footer = document.createElement("div");
  footer.className = "actions";
  modal.append(header, bodyElement, footer);
  backdrop.append(modal);
  ui.modal.append(backdrop);

  let closed = false;
  const instance = {
    element: modal,
    body: bodyElement,
    close() {
      if (closed) return;
      closed = true;
      backdrop.remove();
      document.removeEventListener("keydown", onKey);
      onClose?.();
    },
  };
  close.addEventListener("click", instance.close);
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      instance.close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  if (typeof body === "function") body(bodyElement);
  else if (typeof body === "string") bodyElement.append(note(body));
  for (const action of actions) {
    const button = document.createElement("button");
    button.textContent = action.label;
    if (action.primary) button.className = "primary";
    button.addEventListener("click", action.action);
    footer.append(button);
  }
  return instance;
}

function askDirty() {
  return new Promise((resolve) => {
    const modal = openModal({
      title: "Есть несохранённые правки",
      body: "Файл изменён в редакторе. Сохранить перед переходом?",
      onClose: () => resolve("cancel"),
      actions: [
        { label: "Сохранить", primary: true, action: () => { modal.close(); resolve("save"); } },
        { label: "Не сохранять", action: () => { modal.close(); resolve("discard"); } },
        { label: "Отмена", action: () => { modal.close(); resolve("cancel"); } },
      ],
    });
  });
}

function askConflict() {
  return new Promise((resolve) => {
    const modal = openModal({
      title: "Файл изменился на диске",
      body: "Пока модуль был открыт, его изменил кто-то другой (агент, git или другой редактор). "
        + "«Перечитать» потеряет ваши несохранённые правки. «Сохранить поверх» перезапишет чужую версию.",
      onClose: () => resolve("cancel"),
      actions: [
        { label: "Перечитать", action: () => { modal.close(); resolve("reload"); } },
        { label: "Сохранить поверх", primary: true, action: () => { modal.close(); resolve("force"); } },
        { label: "Отмена", action: () => { modal.close(); resolve("cancel"); } },
      ],
    });
  });
}

async function showSettings() {
  const form = {};
  const modal = openModal({
    title: "Настройки 1C Explorer",
    body: (body) => {
      const rootsLabel = document.createElement("label");
      rootsLabel.textContent = "Корни кодовой базы (по одному в строке; пусто — <workspace>/src, затем workspace)";
      const roots = document.createElement("textarea");
      roots.rows = 4;
      roots.value = (state.config.roots ?? []).join("\n");
      const enforcementFieldLabel = document.createElement("label");
      enforcementFieldLabel.textContent = "Режим правок для новых фрагментов (смена режима снимает текущую область)";
      const enforcement = document.createElement("select");
      for (const value of ["strict", "soft", "free"]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value === "strict"
          ? "strict — только bsl_edit с границами"
          : value === "soft"
            ? "soft — штатный Edit, границы в протоколе"
            : "free — без границ, фрагмент как контекст";
        option.selected = state.config.enforcement === value;
        enforcement.append(option);
      }
      const paletteLabel = document.createElement("label");
      paletteLabel.textContent = "Тема";
      const palette = document.createElement("select");
      for (const [value, label] of [
        ["zcode", "как в ZCode (тема приложения)"],
        ["light", "VS Code Light+"],
        ["contrast", "контрастная"],
        ["vscode-dark", "VS Code Dark+"],
        ["edt-dark", "1C:EDT Dark"],
        ["edt-light", "1C:EDT Light"],
      ]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = state.config.palette === value;
        palette.append(option);
      }
      body.append(rootsLabel, roots, enforcementFieldLabel, enforcement, paletteLabel, palette);
      form.roots = roots;
      form.enforcement = enforcement;
      form.palette = palette;
    },
    actions: [
      {
        label: "Сохранить",
        primary: true,
        action: async () => {
          try {
            const rootsValue = form.roots.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            const data = await callTool("app_config_set", {
              config: {
                roots: rootsValue,
                enforcement: form.enforcement.value,
                palette: form.palette.value,
              },
            });
            state.config = data.config;
            state.roots = data.roots ?? state.roots;
            state.scopes = data.scope?.scopes ?? state.scopes;
            applyPalette(state.config.palette);
            syncRootSelect();
            syncScopeUi();
            modal.close();
            if (!state.roots.some((root) => root.path === state.root)) {
              await switchRoot(state.roots[0]?.path ?? "", { restore: true });
            }
            const clearedSuffix = data.clearedScopes?.length > 0 ? ", текущая область снята" : "";
            setStatus(`Настройки сохранены: ${state.config.enforcement}, ${state.config.palette}${clearedSuffix}`);
          } catch (error) {
            showError(error);
          }
        },
      },
      { label: "Отмена", action: () => modal.close() },
    ],
  });
}

// --- копирование ---

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  setStatus("Фрагмент скопирован.");
}

// --- клавиатура и события ---

function cssEscape(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return String(value).replace(/["\\]/g, "\\$&");
}

document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("#menu")) closeMenu();
}, true);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeMenu();
    if (ui.banner.querySelector("button")) closeBanner();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    if (state.dirty) {
      event.preventDefault();
      saveFile().catch(showError);
    }
  }
  // Ctrl+Enter вне поля комментария открывает окно запроса по фрагменту;
  // в самом поле и в окне Ctrl+Enter отправляет сообщение.
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.target.closest("textarea")) {
    event.preventDefault();
    openQueryDialog();
  }
  if (event.altKey && event.key === "ArrowLeft" && !event.target.closest(".cm-editor")) {
    event.preventDefault();
    navigateHistory(-1);
  }
  if (event.altKey && event.key === "ArrowRight" && !event.target.closest(".cm-editor")) {
    event.preventDefault();
    navigateHistory(1);
  }
});

ui.filter.addEventListener("input", () => debounceSearch());
ui.searchMode.addEventListener("change", () => {
  ui.filter.placeholder = SEARCH_PLACEHOLDERS[ui.searchMode.value] ?? SEARCH_PLACEHOLDERS.modules;
  runSearch().catch(showError);
});
ui.regex.addEventListener("change", () => runSearch().catch(showError));
ui.add.addEventListener("click", () => addToChat());
ui.queryOpen.addEventListener("click", openQueryDialog);
ui.save.addEventListener("click", () => saveFile().catch(showError));
ui.reload.addEventListener("click", () => reloadFile().catch(showError));
ui.diff.addEventListener("click", () => {
  if (state.sidebarHidden) toggleSidebar();
  setSidebarMode("changes");
  renderChanges();
});
ui.settings.addEventListener("click", showSettings);
ui.scopeChip.addEventListener("click", () => clearScope());
ui.toggleTree.addEventListener("click", showTree);
ui.sidebarBack.addEventListener("click", showTree);
ui.sidebarClose.addEventListener("click", toggleSidebar);
ui.toggleMethods.addEventListener("click", () => {
  if (!state.file) return;
  state.outlineVisible = !state.outlineVisible;
  updateOutlineVisibility();
  scheduleViewState();
});
ui.outlineClose.addEventListener("click", () => {
  state.outlineVisible = false;
  updateOutlineVisibility();
  scheduleViewState();
});
ui.rootSelect.addEventListener("change", () => switchRoot(ui.rootSelect.value).catch(showError));
ui.comment.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    addToChat();
  }
});

function syncTreeButton() {
  const treeActive = !state.sidebarHidden && state.sidebarMode === "tree";
  ui.toggleTree.classList.toggle("active", treeActive);
  ui.toggleTree.setAttribute("aria-pressed", treeActive ? "true" : "false");
  ui.toggleTree.title = treeActive ? "Дерево кодовой базы открыто" : "Показать дерево кодовой базы";
  ui.sidebarBack.classList.toggle("hidden", state.sidebarMode === "tree");
}

function showTree() {
  state.sidebarHidden = false;
  ui.sidebar.classList.remove("hidden");
  ui.filter.value = "";
  state.sidebarMode = "tree";
  syncTreeButton();
  renderTree().catch(showError);
}

function toggleSidebar() {
  state.sidebarHidden = !state.sidebarHidden;
  ui.sidebar.classList.toggle("hidden", state.sidebarHidden);
  syncTreeButton();
}

// Перегородка методов: доля 0.22…0.7, двойной клик — 0.44.
let splitDragging = false;

ui.outlineSplit.addEventListener("pointerdown", (event) => {
  splitDragging = true;
  ui.outlineSplit.classList.add("dragging");
  ui.outlineSplit.setPointerCapture(event.pointerId);
  event.preventDefault();
});

ui.outlineSplit.addEventListener("pointermove", (event) => {
  if (!splitDragging) return;
  const area = ui.outlineSplit.parentElement.getBoundingClientRect();
  const share = clampShare((event.clientX - area.left) / Math.max(1, area.width));
  state.outlineShare = share;
  updateOutlineVisibility();
});

ui.outlineSplit.addEventListener("pointerup", (event) => {
  splitDragging = false;
  ui.outlineSplit.classList.remove("dragging");
  ui.outlineSplit.releasePointerCapture?.(event.pointerId);
  scheduleViewState();
});

ui.outlineSplit.addEventListener("dblclick", () => {
  state.outlineShare = 0.44;
  updateOutlineVisibility();
  scheduleViewState();
});

// --- события хоста ---

async function handleHostResult(data) {
  if (!data?.path) return;
  if (data.root && data.root !== state.root) {
    await switchRoot(data.root, { restore: true, force: true });
  }
  if (!state.booted) return;
  await openFile(data.path, { restore: true });
  if (Array.isArray(data.targets)) {
    const first = data.targets[0];
    if (first) {
      selectLines(state.editor, first.startLine, first.endLine ?? first.startLine);
      if (data.note) setStatus(data.note);
    }
  }
}

app.ontoolresult = async (params) => {
  const data = params?.structuredContent;
  if (!data?.path) return;
  if (!state.booted || state.switching) {
    // Панель ещё восстанавливает корень/файл. Результат инструмента не должен
    // проиграть гонку bootstrap и открыть чужой корень.
    state.pendingHostResult = data;
    return;
  }
  try {
    await handleHostResult(data);
  } catch (error) {
    showError(error);
  }
};

app.onhostcontextchanged = (context) => {
  if (context?.theme) applyTheme(context.theme);
};

app.onteardown = async () => {
  try {
    await flushViewState();
  } catch {
    // Панель уже уходит: последний снимок вида не критичен.
  }
  try {
    await callTool("app_close_scope", {});
  } catch {
    // Область истечёт по TTL.
  }
  return {};
};

// --- запуск ---

async function bootstrap() {
  applyTheme(app.getHostContext()?.theme);
  await app.connect(new PostMessageTransport(window.parent, window.parent));
  applyTheme(app.getHostContext()?.theme);
  const data = await callTool("app_bootstrap", {});
  state.workspace = data.workspace;
  state.roots = data.roots ?? [];
  state.config = data.config ?? state.config;
  state.scopes = data.scope?.scopes ?? [];
  state.root = state.roots[0]?.path ?? "";
  syncRootSelect();
  applyPalette(state.config.palette);
  syncScopeUi();
  state.booted = false;
  await switchRoot(state.root, { restore: true, force: true });
  state.booted = true;
  if (state.pendingHostResult) {
    const pendingResult = state.pendingHostResult;
    state.pendingHostResult = null;
    await handleHostResult(pendingResult).catch(showError);
  }
  const pending = await callTool("app_take_targets", {}).catch(() => ({ items: [] }));
  const first = pending.items?.[0];
  if (first?.path && first?.root) {
    if (first.root !== state.root) {
      state.root = first.root;
      syncRootSelect();
    }
    await openFile(first.path, { restore: true });
    const target = first.targets?.[0];
    if (target) {
      selectLines(state.editor, target.startLine, target.endLine ?? target.startLine);
      if (first.note) setStatus(first.note);
    }
  }
}

bootstrap().catch((error) => {
  showError(error);
  showEmpty(`Панель не смогла загрузиться: ${error.message}`);
});
