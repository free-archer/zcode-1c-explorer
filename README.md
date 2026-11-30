# 1C Explorer для ZCode

Плагин ZCode: кодовая база 1С в панели и **адресные правки** — по выделенному
фрагменту или методу, с техническими границами для модели.

- Панель **1C Explorer** (CodeMirror 6): ленивое дерево и несколько корней,
  подсветка BSL, оглавление и панель методов, поиск по коду, фильтр объектов,
  ручная правка с сохранением, git-обзор, переход по коду.
- Модель получает файл, метод, диапазон, версию, код и правила; правка вне
  цели отклоняется `bsl_edit` и хуком нативных инструментов.
- Инструменты для агента: `bsl_outline`, `bsl_read`, `bsl_find`, `bsl_edit`
  (плюс совместимые `list_modules`/`open_document`/`get_view`/`show_in_viewer`).
- Режимы `strict`/`soft`, палитры подсветки, память вида по корню.

Подробности: [plugins/1c-explorer/README.md](./plugins/1c-explorer/README.md).
Передача коллеге: [plugins/1c-explorer/INSTALL.md](./plugins/1c-explorer/INSTALL.md).
Требования и план: [СПЕЦИФИКАЦИЯ-И-ПЛАН.md](./СПЕЦИФИКАЦИЯ-И-ПЛАН.md).

## Установка из GitHub

В ZCode: **Plugin Marketplace → Add → Add Plugin Marketplace** и вставить
один из вариантов:

```text
free-archer/zcode-1c-explorer        # ветка по умолчанию
free-archer/zcode-1c-explorer#main   # конкретная ветка или тег
https://github.com/free-archer/zcode-1c-explorer
```

Затем **Personal → 1c-explorer-market → 1C Explorer → Install** и новый сеанс
ZCode. Никаких `npm install`: MCP-сервер поставляется собранным
(`server/server.bundle.mjs`), нужен только Node.js 20+ в `PATH`.

Если репозиторий приватный, ZCode должен иметь доступ к нему (токен/SSH —
по настройкам клиента).

## Установка из локального каталога

```text
/path/to/this/repo
```

Каталог `marketplace.json` лежит в корне репозитория, плагин — в
`plugins/1c-explorer`.

## Структура

```text
marketplace.json                 каталог плагинов для ZCode
plugins/1c-explorer/
  .zcode-plugin/plugin.json      манифест: skills, hooks, MCP, панель
  hooks/                         UserPromptSubmit/PreToolUse/PostToolUse
  lib/                           лексер, outline, diff, navigation, guarded-edit,
                                 paths/codebase, git, config, view-state, контекст
  server/                        MCP-сервер (main.mjs) и собранный server.bundle.mjs
  ui/                            панель (CodeMirror), редактор, сборка одного panel.html
  tests/                         110 автотестов
```

## Обновление установленной копии без UI

Каталог локального маркетплейса кэшируется, поэтому кнопка обновления не
всегда появляется. Синхронизировать установленную копию можно скриптом:

```bash
node tools/sync-plugin.mjs            # план: что и куда скопируется
node tools/sync-plugin.mjs --apply    # копия в кэш + installed_plugins.json + каталог
node tools/sync-plugin.mjs --apply --prune   # и удалить старые версии из кэша
```

`server/node_modules` в кэш не копируется: сервер работает из
`server.bundle.mjs`. После синхронизации закройте и откройте ZCode.

## Разработка

```bash
cd plugins/1c-explorer
node --test "tests/*.test.mjs"

cd server
npm install                 # dev-зависимости: SDK, esbuild, CodeMirror
npm run build               # пересобрать server.bundle.mjs
cd ..
node ui/build-panel.mjs     # пересобрать ui/panel.html (один файл)
cd server
ZCE_SERVER=server.bundle.mjs node smoke.mjs
```

Собранный `server.bundle.mjs` коммитится: так плагин работает из чистого
клона без установки зависимостей.

## Ограничения

- Подсветка — собственный лексер, не TextMate; язык запросов внутри строк
  размечается, но семантики и разбора выражений нет.
- Выделение привязано к строкам: частичная строка расширяется до всей.
- Гарантия границ — внутри `bsl_edit`; `PreToolUse` не видит MCP-вызовы и
  внешние процессы. В `soft` `bsl_edit` отвечает `ENFORCEMENT_SOFT`, а не
  исчезает из списка (MCP SDK 1.32).
- Git сравнивает с `HEAD`; отдельного diff staged/unstaged нет.
- Панель работает в ZCode Desktop с локальной рабочей областью; интерфейс
  русский.
- Матрица паритета и известные хвосты:
  [plugins/1c-explorer/ПАРИТЕТ.md](./plugins/1c-explorer/ПАРИТЕТ.md).

## Лицензия

MIT, см. [LICENSE](./LICENSE).
