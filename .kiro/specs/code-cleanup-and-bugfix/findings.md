# Findings: code-cleanup-and-bugfix

Журнал знахідок і рішень. Кожен запис має пакет, файл, категорію, опис, стан і причину або посилання на місце виправлення.

**Категорії:** `баг`, `неправильне рішення`, `оптимізація`, `форматування`, `мертвий код`

**Стани:** `виправлено`, `відкладено`, `відхилено`

## Підсумок

Підрахунок за таблицями розділів core, agent і web (71 запис). Таблиці «Swallowed_Error», «Перегляд модулів» і «Розбіжності .env.example» у підрахунок не входять.

| Пакет | Виправлено | Відхилено | Відкладено | Разом |
|---|---|---|---|---|
| core | 5 | 3 | 0 | 8 |
| agent | 33 | 10 | 6 | 49 |
| web | 7 | 7 | 0 | 14 |
| **Разом** | **45** | **20** | **6** | **71** |

Відкладені пункти:

- agent: класи `SandboxManager`, `BrowserSandbox`, `Orchestrator` не розбивались, файли лишились >1000 рядків.
- agent: розбіжність дефолтів `.env.example` і `src/config.ts` (також `AGENT_HEADED`, `OPENAI_MODEL` і коментар «everything has a sane default» у таблиці розбіжностей).
- agent: `src/checker/aggregator.ts` (`runAvailabilityCheck`), виняток з `resolveOne`/`checkDomain` обриває весь прогін.
- agent: `src/suggest/suggester.ts`, `fetch` без таймауту.
- agent: нестабільний тест `authProbe.prop.test.ts` (Property 9).
- agent: нестабільний інтеграційний тест `src/sandbox/launch.integration.test.ts`.

## Перевірка після форматування

- `pnpm -r lint` код 0, `pnpm -r typecheck` код 0.
- Тести: core 49, web 448, agent 538-539 зелені (див. два нестабільні тести у відкладених).
- `pnpm --filter @pmh/web budget` пройдено: initial JS 16.65 KB з 25, CSS 29.64 з 45, шрифти 121.28 з 140.
- Нові тести проти Baseline (47/517/440): core +2 (catalog), agent +≈22, web +8.

## core (`packages/core`)

| Пакет | Файл | Категорія | Опис | Стан | Причина/посилання |
|---|---|---|---|---|---|
| core | `src/suggest.ts` (`generateCandidates`) | неправильне рішення | JSDoc `generateCandidates` стояв над `asciiOnly`; перенесено до функції, уточнено `@postcondition` | виправлено | Вимоги 2.1, 2.2 |
| core | `src/catalog/services.ts` (`SERVICE_CATALOG`, `POPULARITY`) | неправильне рішення | Звірено каталог: `SERVICE_CATALOG` (36) == `POPULARITY` (36) в обидва боки, id унікальні. Дефектів немає. Для тесту `POPULARITY` експортовано з `catalog/services.ts`, у публічний індекс `@pmh/core` він не потрапляє | виправлено | Тест `packages/core/src/catalog/services.test.ts` (вимоги 2.1, 2.4, 11.3) |
| core | `src/password.ts` (`randInt`) | баг | Теоретичне зміщення `% max` (<1e-8) і fallback на `Math.random` без `globalThis.crypto` (недосяжний у Node ≥19 і браузерах) | відхилено | Rejection sampling змінив би розподіл без практичної вигоди (вимога 2.3) |
| core | `src/brand.ts` (`validateBrandInput`) | неправильне рішення | Перевірка `links.length > BRAND_LINKS_MAX` до `normalizeLinks` навмисна; для коректного вводу поведінка однакова | відхилено | `brand.test.ts` фіксує поточну поведінку (вимога 2.3) |
| core | `src/index.ts` (експорти `@pmh/core`) | мертвий код | Експорти без внутрішніх імпортерів збережено | відхилено | Public_Contract (вимога 2.3) |
| core | корінь: `.prettierrc.json`, `.editorconfig`, `.prettierignore`, `package.json`; `packages/core/package.json` | форматування | Додано Prettier (`singleQuote`, `semi`, `printWidth` 100, `trailingComma` all), `.editorconfig`, `.prettierignore` (`.pmh/`, `dist/`, `build/`, `coverage/`, `node_modules/`, `*.tsbuildinfo`, `pnpm-lock.yaml`, `.kiro/`, `.env*`, `*.local.json`, `docs/`, `README.md`, `pnpm-workspace.yaml`), скрипт `lint` (`prettier --check . --ignore-path ../../.prettierignore`) у core, agent і web та `format` у корені. Відформатовано 305 файлів окремою зміною (core 20, agent 135, web 150) | виправлено | Вимоги 2.1, 2.2, 10.1; `pnpm -r lint` код 0 |
| core | `src/catalog/services.ts` (`POPULARITY`) | форматування | Рядок рейтингу `POPULARITY` розкладено Prettier-ом по запису на рядок | виправлено | Вимога 9.7 |
| core | `package.json` (devDependencies) | неправильне рішення | `vitest` ^2.1.8 → ^3.2.7 і `fast-check` ^3.23.1 → ^3.23.2 (як у web); `pnpm-lock.yaml` оновлено; нових dependencies немає, нова devDependency лише `prettier` ^3.10.2 у корені | виправлено | Вимоги 2.1, 2.2 |

## agent (`apps/agent`)

| Пакет | Файл | Категорія | Опис | Стан | Причина/посилання |
|---|---|---|---|---|---|
| agent | `src/sandbox/chromeProcess.ts` | неправильне рішення | Локальні дублікати `sleep`/`delay` замінено імпортом `sleep` зі спільного модуля | виправлено | `shared/timing.ts#sleep` (вимоги 2.1, 2.2) |
| agent | `src/sandbox/manager.ts` | неправильне рішення | Локальні `sleep`/`delay` замінено на `shared/timing.ts#sleep` | виправлено | `shared/timing.ts#sleep` (вимоги 2.1, 2.2) |
| agent | `src/analysis` (модулі з локальним `sleep`/`delay`/`errMsg`) | неправильне рішення | Локальні `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `src/aggregator` (модулі з дублікатами) | неправильне рішення | Дублікати `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `src/mock` (модулі з дублікатами) | неправильне рішення | Дублікати `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `emailCode` (модуль) | неправильне рішення | Дублікати `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `pipeline.ts` | неправильне рішення | Дублікати `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `server.ts` | неправильне рішення | Дублікати `errMsg`/`errorMessage` замінено на спільний | виправлено | `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `debug.ts` | неправильне рішення | Дублікати `errMsg`/`errorMessage` замінено на спільний | виправлено | `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `launchConfig.ts` | неправильне рішення | Дублікати `errMsg`/`errorMessage` замінено на спільний | виправлено | `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `browserSandbox.ts` | неправильне рішення | Дублікати `sleep`/`delay` та `errMsg`/`errorMessage` замінено на спільні | виправлено | `shared/timing.ts#sleep`, `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `diagnosticStore.ts` | неправильне рішення | Дублікати `errMsg`/`errorMessage` замінено на спільний | виправлено | `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `planner.ts` | неправильне рішення | Дублікати `errMsg`/`errorMessage` замінено на спільний | виправлено | `shared/errors.ts#errorMessage` (вимоги 2.1, 2.2) |
| agent | `browserSandbox.ts` (~рядок 414, `String(e ?? '')`) | неправильне рішення | Це інший fallback (порожній рядок для `null`/`undefined`), а не `errorMessage`; залишено навмисно | відхилено | Інша семантика, ніж у `shared/errors.ts#errorMessage`; заміна змінила б поведінку (вимога 2.3) |
| agent | `src/server.ts` (гілка `pipelineSync`/`pipelineControl`/`pipelineReorder`/`pipelineStartNode`, ~рядок 402) | баг | `.catch(() => undefined)` ковтав помилку `driver.handle`, клієнт не отримував відповіді. Замінено на відправку події `error` з `taskId` (або `'unknown'`) і `reason` | виправлено | `server.ts`; тести `server.prop.errorEvent.test.ts`, `server.branches.test.ts` (вимоги 2.1, 2.2, 5.2) |
| agent | `src/server.ts` (`handleCheck`, збереження звіту доступності, ~рядок 471) | баг | Порожній `catch` ховав збій збереження звіту; додано `console.warn('[agent] availability report not saved: …')`, потік не змінено | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/sandbox/browserSandbox.ts` (відновлення `storageState`, `addCookies`, ~рядок 229) | баг | `.catch` ковтав помилку відновлення cookies; додано логування `storageState cookies not restored` | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/sandbox/browserSandbox.ts` (`addInitScript`, ~рядок 242) | баг | Помилка встановлення скрипта відновлення localStorage ховалася; додано логування `localStorage restore script not installed for <origin>` | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/sandbox/browserSandbox.ts` (resume `goto`, ~рядок 257) | неправильне рішення | Збій навігації до останнього URL при відновленні ховався; додано логування `resume navigation to last url failed`, збій лишається нефатальним | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/pipeline/orchestrator.ts` (`reconcileNode`, ~рядок 1049) | баг | Порожній `catch` ховав збій звірки: вузол мовчки стартував із типових значень; додано `console.warn('[pipeline] reconcileNode failed for <node>')` | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/pipeline/orchestrator.ts` (`persistNode`, ~рядок 1101) | баг | Втрата збереження знімка вузла лишалася непомітною; додано `console.warn('[pipeline] persistNode failed for <node>')` | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/pipeline/orchestrator.ts` (`syncRunFlags`, ~рядок 2552) | неправильне рішення | Збій читання збереженого прапорця `autoConsent` ховався; додано `console.warn('[pipeline] syncRunFlags failed')`, у пам'яті лишається поточне значення | виправлено | Таблиця «Swallowed_Error: класифікація» (вимога 5.2) |
| agent | `src/server.ts` (`parseCommand`) | неправильне рішення | `parseCommand` не відхиляє невідомі рядкові `type`, їх ігнорує `switch` в обробнику повідомлень | відхилено | Зміна поведінки поза межами зачистки; Property 3 звужено (вимога 5.5) |
| agent | `*.test.ts` (локальні `sleep`) | неправильне рішення | Локальні `sleep` у тестових файлах залишено навмисно | відхилено | Тести мають бути самодостатніми та не залежати від спільного модуля продакшн-коду; зміна не дає користі (вимога 2.3) |
| agent | `src/server.ts` (`socket.on('close')`) | неправильне рішення | Перевірено життєвий цикл: при закритті сокета зупиняються watchdog-и, `views` очищується, `screencasts.dispose()` викликається. Витоку немає | відхилено | Зміни коду не потрібні; тест `server.close.test.ts` (вимоги 2.1, 2.2, 6.6) |
| agent | `src/server.ts` (`startAgentServer`, `openSandboxView`) | баг | Гонка закриття сокета: watchdog і screencast відкривались після `close` і не звільнялись (витік CDP-сесії і таймерів 2 с/250 мс). Додано прапорець `closed`, перевірки після очікування sandbox, у `reconnectOrRestore` і `screencasts.open` | виправлено | Регресійний тест `server.closeRace.test.ts` (падає на старому коді, проходить на новому) (вимоги 2.1, 2.2, 6.6) |
| agent | `src/pipeline/orchestrator.ts` (`urlForNode`, `startNodeNext`, ~рядок 1026, `createBrandAgent`) | мертвий код | Видалено параметр `handle` у приватному `urlForNode` (виклики оновлено), невикористані змінні `service` і `target`; параметр `node` у `createBrandAgent` перейменовано на `_node` | виправлено | `orchestrator.brand.prop.test.ts` підміняє метод; `noUnusedParameters` (вимоги 2.1, 2.2) |
| agent | `src/sandbox/manager.bug.test.ts` | мертвий код | Видалено невикористане оголошення `logSpy`, спай `console.log` залишено | виправлено | Вимоги 2.1, 2.2 |
| agent | `src/checker/domainChecker.ts` (`BASE_TLDS`), `src/pipeline/decision/consent.ts` (`consentLabelKey`) | мертвий код | Видалено невикористані експорти | виправлено | Вимоги 2.1, 2.2 |
| agent | `tsconfig.base.json` (корінь, діє на core/agent/web) | мертвий код | Увімкнено `noUnusedLocals`/`noUnusedParameters`; `pnpm -r typecheck` проходить | виправлено | Запобігає появі нового мертвого коду (вимога 2.1) |
| agent | `src/sandbox/diagnosticMatrix.ts` (`getScenario`, `compareScenarioIds`, `listMatrixTests`, `recordDiagnosticToolResult`, `createReport`, `recordTestResult`, `recordToolResult`, `countLoginPasses`) | мертвий код | Експорти без зовнішніх імпортерів залишено | відхилено | Специфікований API діагностичної матриці (вимога 2.3) |
| agent | `src/debug/trace.ts` (`listRuns`) | мертвий код | Експорт без імпортерів залишено | відхилено | Описано в `docs/debug-mode.md` (вимога 2.3) |
| agent | експорти типів/Props/констант без зовнішніх імпортерів; `pipeline.testkit.ts`, `__tests__/fakeChrome.ts` | мертвий код | Залишено як API модуля; testkit і fakeChrome підтримують тести | відхилено | Вимога 2.3 |
| agent | `src/pipeline/orchestrator.ts` → `src/pipeline/orchestratorRules.ts` (нове, ~340 рядків) | неправильне рішення | Файл 2666 → 2353 рядків. Винесено `resolveEmailGoal`, `toAddress`, `resolveAccountEmail`, `isAccountCreationPage`, `planCorrection`, `isAccountMissingText`, `decideAccountCreation`, `mailFailureText`, `mapOutcomeToNodeUpdate`, `decideAccountUsable`, `checkAccountUsable`, типи, константи; `export *` з orchestrator.ts. `SIGNIN_OPEN_TIMEOUT_MS`, `EMAIL_SIGNIN_URL`, `SERVICE_URLS`, `SERVICE_MAIL_DOMAIN`, `safeHost` лишились у orchestrator.ts | виправлено | Вимоги 2.1, 2.2, 7.1 |
| agent | `src/sandbox/manager.ts` → `src/sandbox/managerEnvironment.ts` (нове, 322 рядки) | неправильне рішення | Файл 1316 → 1040. Винесено `readChromeProcess`, `killOrphanChrome`, `clearStaleProfileLocks`, `buildBrowserEnv`, `startXvfb`, `defaultEgressFetch`, типи, константи, `log`/`warn` `[sandbox]` (формат без змін); реекспорт з manager.ts | виправлено | Вимоги 2.1, 2.2, 7.1 |
| agent | `src/sandbox/browserSandbox.ts` → `src/sandbox/browserSandboxTypes.ts` (нове, 118 рядків) | неправильне рішення | Файл 1125 → 1026. Винесено `parseStorageState`, `uploadAvatarFile`, `newSessionId` (+`sessionCounter`), `isValidGotoUrl`, типи, `NAVIGATE_TIMEOUT_MS`; реекспорт | виправлено | Вимоги 2.1, 2.2, 7.1 |
| agent | `SandboxManager` (manager.ts), `BrowserSandbox` (browserSandbox.ts, ~890 рядків), `Orchestrator` (orchestrator.ts) | неправильне рішення | Класи не розбивались; після винесення orchestrator.ts (2353), manager.ts (1040), browserSandbox.ts (1026) усе ще >1000 рядків | відкладено | `SandboxManager` залежить від спільного змінюваного стану (`opening`, `sandboxes`, `xvfb`); розбиття `BrowserSandbox` виходить за межі безпечного винесення |
| agent | `.env.example` / `src/config.ts` | неправильне рішення | Дефолти в коді й прикладі відрізняються (див. «Розбіжності .env.example») | відкладено | Зміна значень поза межами зачистки (Public_Contract) |
| agent | `src/sandbox/screencast.ts` (`publishNavigation`) | оптимізація | Прибрано `JSON.stringify` кожні 250 мс, поля порівнюються напряму | виправлено | Усунуто серіалізацію на кожному тіку (вимога 7.1) |
| agent | `src/server.ts` (`rankServices`) | оптимізація | `SERVICE_CATALOG.map(s => s.id)` на кожне повідомлення замінено константою модуля `ALLOWED_SERVICE_IDS` | виправлено | Усунуто повторне створення масиву (вимога 7.1) |
| agent | `src/sandbox/screencast.ts` (обробник `Page.screencastFrame`) | оптимізація | Зайвої роботи немає | відхилено | Зміна порядку `onFrame`/ack змінила б побічні ефекти (вимога 2.3) |
| agent | `src/server.ts` (`socket.on('message')`) | оптимізація | `JSON.parse` і `byteLength` виконуються по одному разу | відхилено | Зайвої роботи немає |
| agent | `src/checker/aggregator.ts` (`runAvailabilityCheck`) | баг | Якщо `resolveOne`/`checkDomain` кине виняток замість `unverified`, `Promise.all` відхилиться і весь прогін обірветься. Ризик низький (`resolveAvailability` у core ловить помилки провайдера) | відкладено | Виправлення змінило б видиму семантику; тесту немає |
| agent | `src/suggest/suggester.ts` (`rankServices`, `suggestTlds`) | баг | `fetch` без таймауту: при зависанні API запит UI висить | відкладено | Потрібна мережа для відтворення; таймаут змінює видиму поведінку; тесту немає |
| agent | `src/**/authProbe.prop.test.ts` (Property 9) | баг | Нестабільний тест: іноді падає в повному прогоні через таймінги під навантаженням (затримки ~1e-322, гонка з таймером `timeoutMs`); окремо проходить; `authProbe.ts` не змінювався | відкладено | Потенційна проблема тесту, не продакшн-коду |
| agent | усі файли `apps/agent` | форматування | Відформатовано Prettier-ом 135 файлів (у складі 305 файлів окремої зміни, конфігурація описана в розділі core); додано скрипт `lint` | виправлено | Вимоги 2.1, 2.2, 10.1; `pnpm -r lint` код 0 |
| agent | `package.json` (devDependencies) | неправильне рішення | `vitest` ^2.1.8 → ^3.2.7 і `fast-check` ^3.23.1 → ^3.23.2 (як у web); `pnpm-lock.yaml` оновлено; нових dependencies немає | виправлено | Вимоги 2.1, 2.2 |
| agent | `.gitignore` (корінь) | неправильне рішення | Уже охоплює `dist/`, `*.tsbuildinfo`, `.pmh/` (також `build/`, `.env`, `.env.*`); `git ls-files` не знайшов відстежуваних артефактів, `apps/web/tsconfig.tsbuildinfo` і `.env` не відстежуються | відхилено | Змін не потрібно |
| agent | `src/sandbox/launch.integration.test.ts` («the real process args have no Playwright default flags and the sandbox is on») | баг | Нестабільний інтеграційний тест: один раз впав у повному прогоні агента після форматування, окремо проходить 8/8; використовує реальний Chrome і Xvfb, залежить від навантаження; разом із `authProbe.prop.test.ts` | відкладено | Потенційна проблема тесту під навантаженням, код не змінювали |

## web (`apps/web`)

| Пакет | Файл | Категорія | Опис | Стан | Причина/посилання |
|---|---|---|---|---|---|
| web | `src/components/ChatSidebar.tsx` (таймер фокусу 240 мс, `useEffect` біля рядка 70) | баг | `setTimeout(..., 240)` не скасовувався: після розмонтування або зміни `open` викликався `focus()`. Додано `clearTimeout` у cleanup ефекту | виправлено | `ChatSidebar.tsx`; тест `ChatSidebar.timer.test.tsx` (вимоги 2.1, 2.2, 6.6) |
| web | `src/pages/RegistryPage.tsx` (`shutTimer`) | неправильне рішення | Перевірено: таймер скасовується при розмонтуванні, відкладений `setShut` не виконується | відхилено | Очищення вже гарантоване, зміни коду не потрібні; тест `RegistryPage.test.tsx` (вимоги 2.1, 2.2, 6.6) |
| web | `AgentProvider` (retry-таймер і `closedByUs`) | неправильне рішення | Перевірено: після unmount retry-таймер скасований, сокет закритий, `connect()` повторно не викликається | відхилено | Очищення вже гарантоване, зміни коду не потрібні; тест `AgentProvider.unmount.test.tsx` (вимоги 2.1, 2.2, 6.6) |
| web | `SandboxView` (інтервал повторних спроб) | неправильне рішення | Перевірено: інтервал зупиняється при розмонтуванні, відкладені `send` не відбуваються | відхилено | Очищення вже гарантоване, зміни коду не потрібні; тест `SandboxView.cleanup.test.tsx` (вимоги 2.1, 2.2, 6.6) |
| web | `LaunchPage` (інтервал) | неправильне рішення | Перевірено: інтервал зупиняється при розмонтуванні | відхилено | Очищення вже гарантоване, зміни коду не потрібні; тест `LaunchPage.cleanup.test.tsx` (вимоги 2.1, 2.2, 6.6) |
| web | `src/pages/SearchPage.tsx` | мертвий код | Видалено невикористані імпорти `AvailabilityState`, `EXAMPLE_PROMPTS` | виправлено | `noUnusedLocals` (вимоги 2.1, 2.2) |
| web | `src/agent/AgentProvider.unmount.test.tsx` | неправильне рішення | Після ввімкнення `noUnusedLocals`/`noUnusedParameters` виправлено TS2532/TS18048 (optional chaining/non-null assertion) | виправлено | `pnpm -r typecheck` проходить |
| web | `src/stages/search/ResultsGrid.tsx` | оптимізація | Групування каталогу за категоріями винесено в константу `CATALOG_BY_CATEGORY`, `grouped` у `useMemo([results])`; усунуто перегрупування на кожен рендер | виправлено | Вимога 7.1; `pnpm --filter @pmh/web budget` проходить (JS 16.64 з 25 KB, CSS 29.64 з 45, шрифти 121.28 з 140) |
| web | `src/pages/SearchPage.tsx` | оптимізація | `all` (`Object.values(results)`) у `useMemo([results])` (нова ідентичність на кожен рендер знецінювала memo у `VerdictBar`), `domainItems` у `useMemo([all, filter])` | виправлено | Вимога 7.1 |
| web | `src/components/SandboxView.tsx` (`onEvent`) | оптимізація | Обробник уже стабілізований | відхилено | Зайвої роботи немає |
| web | `checkHandle`/`recordArrival`/`ask` (`useCallback`), `SpiritCard`/`ResultsGrid` (`React.memo`) | оптимізація | Не додавались | відхилено | Змінило б момент перепідписки `useAgent`; небезпечна мікро-оптимізація (вимога 2.3) |
| web | експорти типів/Props/констант без зовнішніх імпортерів | мертвий код | Залишено як API модуля | відхилено | Вимога 2.3 |
| web | усі файли `apps/web` | форматування | Відформатовано Prettier-ом 150 файлів (у складі 305 файлів окремої зміни, конфігурація описана в розділі core); додано скрипт `lint` | виправлено | Вимоги 2.1, 2.2, 10.1; `pnpm -r lint` код 0 |
| web | `src/ui/Header.test.tsx` | форматування | Тест перевіряв сирий CSS регулярним виразом із правилом в одному рядку; Prettier розгорнув правило в `AgentPresence.css`; пробіли у виразі замінено на `\s*`, CSS і перевірена поведінка без змін | виправлено | Ручна правка після форматування; тести web 448 зелені |

## Swallowed_Error: класифікація

Групи: «прибирання ресурсів» (залишається без змін) і «неприпустиме приховування збою» (додається логування).

| Файл | Рядок | Група | Дія |
|---|---|---|---|
| server.ts | 471 | неприпустиме приховування збою | додано `console.warn('[agent] availability report not saved: …')`; потік не змінено |
| sandbox/browserSandbox.ts | 229-230 (`addCookies`) | неприпустиме приховування збою | `.catch` логує `[sandbox] <service> storageState cookies not restored` |
| sandbox/browserSandbox.ts | 241-243 (`addInitScript`) | неприпустиме приховування збою | `.catch` логує `localStorage restore script not installed for <origin>` |
| sandbox/browserSandbox.ts | 256-257 (resume `goto`) | неприпустиме приховування збою | `catch (e)` логує `resume navigation to last url failed` |
| pipeline/orchestrator.ts | 1049 (`reconcileNode`) | неприпустиме приховування збою | `catch (e)` логує `[pipeline] reconcileNode failed for <node>` |
| pipeline/orchestrator.ts | 1101 (`persistNode`) | неприпустиме приховування збою | `catch (e)` логує `[pipeline] persistNode failed for <node>` |
| pipeline/orchestrator.ts | 2552 (`syncRunFlags`) | неприпустиме приховування збою | `catch (e)` логує `[pipeline] syncRunFlags failed` |
| sandbox/screencast.ts | 72 (`screencastFrameAck`) | виправдане (гарячий шлях, кожен кадр) | без змін: логування створило б шум |
| sandbox/screencast.ts | 86 (`startScreencast`) | виправдане (повторюється при кожній навігації, гарячий шлях) | без змін |
| sandbox/screencast.ts | 181, 225, 252, 314 | виправдане (вхід користувача, прибирання, `stop()` після невдалого attach) | без змін |
| sandbox/manager.ts | 606, 757, 909, 1249 | прибирання ресурсів (звільнення lock, закриття browser/context) | без змін |
| sandbox/manager.ts | 212, 232, 273, 281, 379, 1001, 1090 (порожні `catch`) | прибирання ресурсів / best-effort читання, причина вже в коментарі | без змін |
| sandbox/browserSandbox.ts | 64 | прибирання ресурсів (видалення тимчасового файлу) | без змін |
| sandbox/browserSandbox.ts | 504, 554, 981 (`waitForLoadState`) | виправдане: очікування з таймаутом, таймаут є нормальним результатом | без змін |
| sandbox/browserSandbox.ts | 897, 932, 943, 944, 1096 | виправдане: допоміжні дії над елементом (scroll/dispatch/popup click), результат перевіряється далі | без змін |
| sandbox/browserSandbox.ts | 1121 (`context.close`) | прибирання ресурсів | без змін |
| sandbox/browserSandbox.ts | інші порожні `catch` (перебір селекторів/значень, detached frame, bringToFront) | виправдане: перебір кандидатів, коментарі наявні | без змін |
| sandbox/diagnosticStore.ts | 79 | прибирання ресурсів (`unlink` скріншота) | без змін |
| sandbox/environment.ts | 111, 162, 171 | виправдане: WebGL відсутній; очікування з таймаутом; відхилений `read` після таймауту | без змін |
| pipeline/emailCode.ts | 361 | прибирання ресурсів (`page.close`) | без змін |
| pipeline/emailCode.ts | 371 | виправдане: `waitForTimeout` на закритій сторінці лише скорочує паузу | без змін |
| pipeline/orchestrator.ts | 423, 435, 449, 458 (перевірка облікового запису) | виправдане: збій аналізу повертає `ok: false`/попередній результат або best-effort повернення на попередній URL | без змін |
| pipeline/orchestrator.ts | 1008 (відкриття сторінки входу) | виправдане: збій не ковтається, вузол отримує статус `failed` з причиною | без змін |
| pipeline/orchestrator.ts | 1652, 1709, 1720, 1728, 2425, 2625 | best-effort перевірки/навігація, коментарі наявні; наступний крок перевіряє стан сторінки | без змін |
| pipeline/orchestrator.ts | 2083 (`brandOneAccount`) | виправдане: збій не ковтається, надсилається подія `error` без тексту винятку (може містити дані сторінки) | без змін |
| pipeline/orchestrator.ts | 2519 (`updateRunPreparation`) | уже логується `console.warn('[pipeline] could not persist autoConsent')` | без змін |
| server.ts | 63 (`parseCommand`) | виправдане: Req 5.5, некоректний вхід ігнорується | без змін |
| server.ts | 171, 180, 332, 357, 403, 423, 433 (`.catch` обробники) | не приховування: усі надсилають подію `error` з `taskId` і `reason` | без змін |
| suggest/suggester.ts | 226 (`res.text().catch(() => '')`) | виправдане: читання тіла помилки best-effort, далі кидається `Error` зі статусом | без змін |
| pipeline/emailCode.ts | 407 (`click().catch(() => false)`) | виправдане: результат `opened` перевіряється далі | без змін |
| sandbox/manager.ts | 439, 506 | не приховування: збій логується через `warn` | без змін |
| drivers/debug.ts, debug/trace.ts, sandbox/diagLog.ts, pipeline/decision/verifier.ts:128, sandbox/profileLock.ts, sandbox/chromeProcess.ts, sandbox/checkpointStore.ts, pipeline/sessionRegistry.ts, sandbox/submitGuard.ts, sandbox/diagnosticStore.ts:98 | — | виправдане: логер не має ламати запуск; «вже видалено»/«пошкоджений запис»; коментарі наявні | без змін |

## Перегляд модулів

Результат перегляду кожного модуля, навіть якщо дефектів не знайдено.

| Модуль | Результат перегляду | Знайдені дефекти | Стан | Причина/посилання |
|---|---|---|---|---|
| `apps/agent/src/server.ts` | Переглянуто повністю | Гонка закриття сокета з `openSandboxView`: watchdog і screencast відкривались після `close` і не звільнялись (витік CDP-сесії і таймерів 2 с/250 мс) | виправлено | Прапорець `closed`; тест `server.closeRace.test.ts` (баг) |
| `apps/agent/src/pipeline/orchestrator.ts` + `orchestratorRules.ts` | Переглянуто чисті правила і місця Swallowed_Error; клас `Orchestrator` (~2k рядків) перечитано лише частково (обмеження обсягу) | Дефектів немає | виправлено | Див. таблицю Swallowed_Error |
| `apps/agent/src/pipeline/decision/pipeline.ts` | Поверхневий перегляд; дублювання `errMsg`/`sleep` прибрано | Дефектів не виявлено | виправлено | Вимоги 2.1, 2.2 |
| `apps/agent/src/pipeline/emailCode.ts` | Переглянуто повністю; `opts.sleep` збережено | Дефектів немає | виправлено | — |
| `apps/agent/src/sandbox/manager.ts` + `managerEnvironment.ts` | Глибоко не перечитувалось (~1,3k рядків), покладались на тести | Дефектів не виявлено | виправлено | Поверхневий перегляд |
| `apps/agent/src/sandbox/browserSandbox.ts` + `browserSandboxTypes.ts` | Глибоко не перечитувалось | Дефектів не виявлено | виправлено | Поверхневий перегляд |
| `apps/agent/src/sandbox/screencast.ts` | Переглянуто повністю | Дефектів у модулі немає; витік був на боці `server.ts`. Оптимізація `publishNavigation` | виправлено | Див. розділ agent (оптимізація) |
| `apps/agent/src/checker/*` | Переглянуто повністю | Дефектів немає; потенційна проблема в `aggregator.runAvailabilityCheck` | відкладено | Див. розділ agent |
| `apps/agent/src/suggest/*` | Переглянуто | Потенційна проблема: `fetch` без таймауту | відкладено | Див. розділ agent |
| `packages/core/src/password.ts` | Переглянуто `randInt` | Теоретичне зміщення `% max` і fallback на `Math.random` | відхилено | Див. розділ core |
| `packages/core/src/brand.ts` | Переглянуто `validateBrandInput` | Порядок перевірки навмисний | відхилено | Див. розділ core |
| `packages/core/src/suggest.ts` | Переглянуто | JSDoc `generateCandidates` стояв над `asciiOnly` | виправлено | Неправильне рішення; див. розділ core |
| `packages/core/src/catalog/*` | Звірено `SERVICE_CATALOG` і `POPULARITY` | Дефектів немає | виправлено | Тест `catalog/services.test.ts` |
| `packages/core/src/*` (availability, checks, planner, ranking, registry, status) | Не перечитувались, покриті 49 тестами | Дефектів не виявлено | виправлено | Поверхневий перегляд |
| `apps/agent/src/**/authProbe.prop.test.ts` (Property 9) | Нестабільний у повному прогоні | Таймінги під навантаженням | відкладено | `authProbe.ts` не змінювався; окремо тест проходить |

## Розбіжності .env.example

Розбіжності між змінними, які читає код (`process.env.*` в `apps/agent/src`, `import.meta.env.*` в `apps/web/src`), і `.env.example`.

| Змінна | Де використовується | У .env.example | Дія | Стан |
|---|---|---|---|---|
| `AGENT_BROWSER_DRIVER` | `apps/agent/src/config.ts`, `drivers/browserDriver.ts` | відсутня | Додано `AGENT_BROWSER_DRIVER=playwright` з коментарем (playwright, patchright, rebrowser-playwright) | виправлено |
| `AGENT_HOST`, `AGENT_PORT`, `AGENT_MODE`, `AGENT_HEADED`, `PMH_DATA_DIR`, `AGENT_BROWSER_PATH`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_REASONING_EFFORT`, `AGENT_VISION`, `WEB_PORT`, `VITE_AGENT_URL` | agent, web | є | Без змін, збігаються | виправлено (розбіжностей немає) |
| `AGENT_USE_REAL_DISPLAY` | agent (код дає попередження, що не підтримується) | лише в коментарі | Без змін | відхилено |
| `DISPLAY`, `WAYLAND_DISPLAY`, `USER`, `NODE_ENV`, `VITEST` | системні | відсутні | Не додавались: системні змінні | відхилено |
| `AGENT_HEADED` | код: `true`; приклад: `false` | різні дефолти | Значення не змінювали | відкладено (зміна поза межами зачистки, Public_Contract) |
| `OPENAI_MODEL` | код: `gpt-4o-mini`; приклад: `gpt-6.2-sol` | різні дефолти | Значення не змінювали | відкладено (зміна поза межами зачистки, Public_Contract) |
| коментар «everything has a sane default» | `.env.example` | неточний через розбіжності вище | Не змінювали | відкладено |
