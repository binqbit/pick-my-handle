# Implementation Plan: browser-session-reliability

## Overview

Мова реалізації: TypeScript (`apps/agent`, vitest + fast-check, `numRuns: 100`). План іде від чистих будівельних блоків (типи, Redactor, лог, Profile_Lock, Launch_Config) до інтеграції в `SandboxManager`, далі Egress, збереження сесії, Input_Forwarder, guard повторної відправки та Diagnostic_Matrix. Кожна property-перевірка з розділу Correctness Properties оформлена окремою sub-задачею, розміщеною поруч з реалізацією. Нові файли йдуть у `apps/agent/src/sandbox/`, property-тести називаються `*.prop.test.ts`, перед кожним `fc.assert` стоїть коментар `// Feature: browser-session-reliability, Property N: ...`.

Поза обсягом цього плану (не кодові або окремі компоненти): ручні прогони Diagnostic_Matrix проти живих Gmail/Instagram (Req 11.7), звіт оцінки драйверів/транспортів (Req 12.3–12.9), Gmail API OAuth (Req 13, окремий компонент згідно з design.md).

## Tasks

- [x] 1. Фундамент: типи, Redactor, діагностичний лог
  - [x] 1.1 Розширити `sandbox/types.ts`
    - Додати `WorkspaceId`, `capturedAt` у `SandboxSnapshot`, `ProfileMeta`, `DiagnosticRecord`, `EgressCheck`
    - _Requirements: 3.5, 11.8, 12.10, 14.1_

  - [x] 1.2 Реалізувати `sandbox/redactor.ts`
    - `redactText`, `redactLaunchArgs` (значення маскуються, імена аргументів лишаються), `redactScreenshot` з таймаутом 5 с
    - Фіксований плейсхолдер `[REDACTED]`; fail-closed: `ok: false` без повернення оригіналу
    - _Requirements: 11.9, 11.10, 14.3, 14.4, 14.5, 14.6_

  - [x]* 1.3 Property-тест для Redactor
    - **Property 21: Redactor ніколи не пропускає секрет і завжди fail-closed**
    - **Validates: Requirements 11.9, 11.10, 14.3, 14.4, 14.5, 14.6**

  - [x] 1.4 Реалізувати `sandbox/diagLog.ts`
    - `diagLog(entry)` пропускає всі текстові поля через `redactText`; при `ok: false` відкидає запис і пише окремий запис "redaction failed" з id сесії без вмісту
    - Хелпер форматування діагностичних полів: значення або `unavailable`/`unknown`, ніколи порожній рядок
    - Конструктор запису старту сесії (workspaceId, pid, profile path, версія Chrome, драйвер, Launch_Args, Egress_IP або `unavailable`)
    - _Requirements: 4.8, 12.11, 14.1, 14.2, 14.3, 14.6_

  - [x]* 1.5 Property-тест діагностичних полів
    - **Property 19 (друга частина): діагностичні поля ніколи не порожні**
    - **Validates: Requirements 4.7, 4.8, 12.10, 12.11**

- [x] 2. Profile_Lock
  - [x] 2.1 Реалізувати `sandbox/profileLock.ts`
    - `ProfileLockRegistry.acquire/isLocked`, `LockHeldError`, ідемпотентний `release()`
    - In-memory карта + файл `<profileDir>/.pmh-profile.lock` (PID, hostname)
    - Винести `isPidAlive(hostname, pid)` зі `clearStaleProfileLocks` у `manager.ts` і використати в обох місцях
    - Застарілий lock знімається з одним записом у лог; живий відхиляється
    - _Requirements: 1.5, 1.6, 1.7, 1.8, 1.9_

  - [x]* 2.2 Property-тест застарілого lock
    - **Property 6: Застарілий lock звільняється лише коли власник мертвий**
    - **Validates: Requirements 1.7**

  - [x]* 2.3 Property-тест взаємного виключення
    - **Property 3: Profile_Lock — взаємне виключення**
    - **Validates: Requirements 1.5, 1.6**

- [x] 3. Control_Config і запобіжники запуску
  - [x] 3.1 Реалізувати `sandbox/launchConfig.ts`
    - `buildLaunchArgs(mode)` із закритого набору (вікно, display backend, first-run, рендер-бекенд без GPU), без `--no-sandbox`, без UA/lang
    - Опції запуску: `channel: 'chrome'` (bundled Chromium лише з явним тестовим прапорцем), `chromiumSandbox: true`, `headless: false`, `viewport: null`
    - `assertNotRoot(uid, user)` із помилкою про заборону root
    - Читання версій Chrome/Playwright і фактичних `spawnargs` із маркером `unavailable`
    - _Requirements: 1.2, 4.1, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 10.1, 10.2, 10.3, 10.4_

  - [x]* 3.2 Property-тест Launch_Args
    - **Property 10: Launch_Args завжди підмножина дозволеного закритого набору**
    - **Validates: Requirements 4.3, 4.4, 10.2**

  - [x]* 3.3 Property-тест guard-а root
    - **Property 22: Guard проти запуску з root ніколи не пропускає UID 0**
    - **Validates: Requirements 10.4**

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. SandboxManager: Workspace-профілі, Reconnect/Restore
  - [x] 5.1 Перевести `manager.ts` на `workspaceId`
    - `profileDir(workspaceId)` лише від ідентифікатора Workspace (існуюча санітизація), мапа `sandboxes` за `workspaceId`
    - `openTransient` лишається на власному `profileKey`
    - _Requirements: 1.1, 1.4, 1.10, 4.2_

  - [x] 5.2 Інтегрувати запобіжники в `launchProfile`
    - Порядок: перевірка UID, `ProfileLockRegistry.acquire`, `launchPersistentContext` з опціями з `launchConfig`
    - `finally` звільняє lock при помилці; без повтору з вимкненим sandbox, відмова за ≤ 30 с; помилки називають Workspace
    - Звільнення lock при `exit`/`close` процесу (≤ 5 с), видалення запису з `sandboxes`
    - Лог старту сесії (Launch_Args з реального процесу, версії, sandbox-статус, UID/user), лог про 0 interception routes до першої навігації і warning при пізній реєстрації route
    - _Requirements: 1.5, 1.6, 1.8, 1.9, 9.6, 9.7, 10.1, 10.3, 10.4, 10.5, 10.6, 10.7, 14.1_

  - [x] 5.3 Реалізувати `reconnectOrRestore(workspaceId, restoreFrom?)`
    - Живий процес: `kind: 'reconnect'` і той самий `BrowserSandbox`; інакше `kind: 'restore'` з lock і запуском рівно один раз
    - `getOrCreate` стає тонкою обгорткою
    - Подія/сигнал для UI про Restore із попередженням, що вкладки могли не зберегтись
    - _Requirements: 1.3, 2.1, 2.2, 2.7, 2.8, 2.10_

  - [x]* 5.4 Property-тест адреси профілю
    - **Property 1: Детермінована й ін'єктивна адреса профілю**
    - **Validates: Requirements 1.1, 1.10, 4.2**

  - [x]* 5.5 Property-тест вибору Reconnect/Restore
    - **Property 4: `reconnectOrRestore` вибирає Reconnect тоді й лише тоді, коли сесія жива**
    - **Validates: Requirements 2.2, 2.7**

  - [x]* 5.6 Property-тест відмов запуску
    - **Property 5: Lock і профіль переживають будь-яку відмову запуску незмінними**
    - **Validates: Requirements 1.8, 1.9, 2.10**

  - [x]* 5.7 Property-тест незмінності профілю при Stream_Connection
    - **Property 2: Операції зі Stream_Connection не змінюють Workspace_Profile**
    - **Validates: Requirements 1.3, 2.1**

  - [x] 5.8 Оновити виклики в `pipeline/orchestrator.ts` і `server.ts`
    - Передавати `workspaceId` замість `viewKey` вузла, використовувати `reconnectOrRestore`
    - Додати `workspaceId` у конфігурацію запуску/`Handle`
    - _Requirements: 1.1, 1.10, 2.2_

- [x] 6. Egress_Policy і узгоджене середовище
  - [x] 6.1 Реалізувати `sandbox/egress.ts`
    - `detectEgressIp(fetchImpl, { timeoutMs: 10000, retries: 2 })`: до 3 спроб, зупинка на першому успіху, валідація відповіді
    - `didEgressChange(prev, next)` як чиста функція
    - _Requirements: 7.2, 7.3, 7.5_

  - [x]* 6.2 Property-тест повторів Egress
    - **Property 18: Перевірка Egress_IP — не більше 3 спроб, зупинка на першому успіху**
    - **Validates: Requirements 7.3**

  - [x]* 6.3 Property-тест виявлення зміни IP
    - **Property 19 (перша частина): зміна Egress_IP виявляється точно**
    - **Validates: Requirements 7.5**

  - [x] 6.4 Підключити Egress і середовище в `SandboxManager`
    - Перевірка IP при запуску, Reconnect і Restore; лог із workspaceId; при невдачі лог, UI-нотифікація "Egress IP unknown", сесія працює
    - При зміні IP: лог старого/нового значення і нотифікація ≤ 5 с
    - Одна Egress_Policy на Workspace; seam `proxyForWorkspace` (проксі застосовується до першого запиту після Restore, при збої без запитів)
    - Locale/timezone за країною Egress_IP, якщо задано для Workspace; невизначений регіон скасовує запуск; лог UA/Client Hints/OS/WebGL/viewport/locale/timezone ≤ 5 с після готовності; без override значень середовища
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 14.2_

- [x] 7. Збереження сесії і storageState
  - [x] 7.1 Арбітраж `storageState` у `browserSandbox.ts`
    - `snapshot()` додає `capturedAt` (UTC ISO 8601)
    - `ProfileMeta` у `<profileDir>/.pmh-session-meta.json` (читання/запис)
    - `open()` пропускає відновлення, якщо профіль новіший (лог з обома мітками); `forceRestore` обходить порівняння; логує мітку знімка і причину відновлення ≤ 1 с
    - Помилка читання/парсингу знімка: лог причини, профіль не змінюється, sessionStorage не зберігається
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.11_

  - [x]* 7.2 Property-тест рішення restore/skip
    - **Property 7: Рішення restore/skip для `storageState` коректне і завжди логується**
    - **Validates: Requirements 3.3, 3.4, 3.11**

  - [x]* 7.3 Property-тест мітки часу знімка
    - **Property 8: Знятий знімок завжди має валідну позначку часу**
    - **Validates: Requirements 3.5**

  - [x] 7.4 Реалізувати `sandbox/authProbe.ts`
    - `probeAuthenticated(page, { timeoutMs })` з результатом `preserved | lost | timeout` без побічних записів
    - Винести евристику селекторів із `orchestrator.ts` у спільну функцію, `reconcileNode` використовує її
    - _Requirements: 3.7, 3.8, 3.9, 3.10_

  - [x]* 7.5 Property-тест перевірки автентифікації
    - **Property 9: Перевірка автентифікації завжди дає один з трьох результатів і не має побічних ефектів**
    - **Validates: Requirements 3.7, 3.8, 3.9, 3.10**

  - [x] 7.6 Підключити перевірку автентифікації після Reconnect/Restore
    - Виклик probe ≤ 10 с, лог результату; при `lost` лог із step, Launch_Args, Egress_IP; профіль і снапшот не змінюються; `timeout` не вважається `preserved`
    - _Requirements: 3.7, 3.8, 3.9, 3.10_

  - [x] 7.7 Стійкість навігації в `browserSandbox.run`
    - Помилка `page.goto` (мережа, DNS, таймаут 30 с) повертає `{ ok: false, error }`, контекст лишається відкритим для повтору
    - _Requirements: 6.5_

  - [x]* 7.8 Property-тест невдалої навігації
    - **Property 16: Невдала навігація не закриває сесію**
    - **Validates: Requirements 6.5**

- [x] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Input_Forwarder і Stream_Connection
  - [x] 9.1 Доопрацювати `sandbox/screencast.ts`
    - Ліміт 10 000 символів для `Input.insertText`: при перевищенні CDP не викликається, повертається помилка `text-too-long`
    - Явно зафіксувати відсутність буфера подій (discard без replay); без `element.click()`/`dispatchEvent`
    - Зупинка screencast і input-слухачів ≤ 2 с після закриття з'єднання
    - _Requirements: 2.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.8, 5.9, 5.10_

  - [x] 9.2 Транспорт помилок і подій у `server.ts` та `@pmh/core`
    - Нова подія `sandboxInputError` в `AgentToUi`; індикатор втрати з'єднання ≤ 2 с
    - Закриття `Stream_Connection` не зупиняє `BrowserSandbox`; новий кадр ≤ 2 с після Reconnect
    - Помилка приєднання: закрити нове з'єднання, `sandboxViewOpened { ok: false, reason }`, профіль не змінюється
    - Сповіщення про розрив кадрового потоку ≤ 5 с без закриття контексту
    - Повідомлення про Restore з 5.3
    - _Requirements: 2.1, 2.5, 2.6, 2.8, 2.10, 5.6, 5.9, 6.2, 6.3, 6.6_

  - [x]* 9.3 Property-тест клавіатури
    - **Property 11: Клавіатурний ввід — рівно keydown+keyup у порядку, з тими самими даними**
    - **Validates: Requirements 5.1, 5.8**

  - [x]* 9.4 Property-тест миші та скролу
    - **Property 12: Клік/скрол/рух миші передаються без трансформації координат**
    - **Validates: Requirements 5.2, 5.3, 5.8**

  - [x]* 9.5 Property-тест драгу
    - **Property 13: Драг — точна послідовність подій без втрати чи дублювання**
    - **Validates: Requirements 5.4, 5.8**

  - [x]* 9.6 Property-тест вставки тексту
    - **Property 14: Вставка тексту — ідентичність до 10 000 символів, повна відмова після**
    - **Validates: Requirements 5.5, 5.6**

  - [x]* 9.7 Property-тест відсутності replay
    - **Property 15: Події вводу не буферизуються для replay після розриву**
    - **Validates: Requirements 5.9**

- [x] 10. Guard повторної відправки форми
  - [x] 10.1 Реалізувати `sandbox/submitGuard.ts`
    - Машина станів: `submit`, `reconnect`, результат `accepted | rejected | undetermined` (таймаут 30 с)
    - Повторний submit до результату відхиляється; після `undetermined` авто-повтору немає, запит підтвердження користувачу
    - Перед повторною відправкою повідомляється поточний стан сторінки (URL активної вкладки і кадр)
    - _Requirements: 2.9, 5.11, 5.12_

  - [x]* 10.2 Property-тест guard-а
    - **Property 17: Охоронець повторної відправки форми — машина станів з трьома результатами**
    - **Validates: Requirements 2.9, 5.11, 5.12**

  - [x] 10.3 Підключити guard в `orchestrator.ts` і `server.ts`
    - _Requirements: 2.9, 5.11, 5.12_

- [x] 11. Diagnostic_Matrix і Driver_Candidate
  - [x] 11.1 Реалізувати `sandbox/diagnosticMatrix.ts`
    - Визначення сценаріїв A–F; `compareScenarios(a, b)` дозволяє порівняння лише при рівно одній відмінності з шести факторів, інакше помилка з усіма відмінними факторами
    - Результати CreepJS/Rebrowser Bot Detector позначаються як diagnostic-only і не рахуються як pass логіну
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.11, 11.12, 11.13_

  - [x]* 11.2 Property-тест порівняння сценаріїв і назв драйверів
    - **Property 20: Порівняння сценаріїв Diagnostic_Matrix дозволене лише за рівно одну відмінність**
    - **Validates: Requirements 11.11, 11.12, 12.2**

  - [x] 11.3 Вибір Driver_Candidate у `drivers/`
    - Реєстр підтримуваних драйверів (playwright за замовчуванням, patchright, rebrowser-playwright), вибір через конфігурацію; невідома назва відмовляє зі збереженням попереднього драйвера
    - Без JS stealth-плагінів; зміни лише в конфігурації та модулі драйвера
    - _Requirements: 12.1, 12.2, 12.5_

  - [x] 11.4 Сховище `DiagnosticRecord`
    - Запис при збої логіну (версії браузера й драйвера, Launch_Args, profileId, pid, Egress_IP, крок, текст помилки, редагований скриншот), зберігається після завершення прогону
    - Усе через Redactor; при невдалому редагуванні запис відкидається і повертається помилка
    - Драйвер: назва й версія непорожні, версія `unknown` якщо невідома
    - _Requirements: 11.8, 11.9, 11.10, 12.10, 12.11_

- [x] 12. Статичний аудит та інтеграційні тести
  - [x]* 12.1 Статичний аудит коду `apps/agent/src`
    - Відсутні `--no-sandbox`, `element.click()`/`dispatchEvent` для ручного вводу, `route.fulfill`, `browser.newContext()` для Workspace, iframe цільових сайтів, проксі/переписування HTML
    - _Requirements: 1.4, 5.10, 6.4, 9.2, 9.3, 10.2_

  - [x]* 12.2 Інтеграційний тест Reconnect/Restore
    - Реальний `launchPersistentContext` на тимчасовому `userDataDir`: вкладки, активна вкладка, профіль, Egress_IP зберігаються при Reconnect; Restore повідомляє UI
    - _Requirements: 2.2, 2.3, 2.4, 2.7, 2.8_

  - [x]* 12.3 Інтеграційний тест origin, кадрів і мережі
    - Локальний HTTP-сервер: власний origin цільової сторінки, потік кадрів ≥ 5 fps і ≤ 500 мс, 0 зареєстрованих route, redirect-ланцюг до 20 кроків
    - Smoke: `chromiumSandbox: true`, ненульовий UID
    - _Requirements: 6.1, 6.2, 6.3, 9.1, 9.5, 9.6, 10.1, 10.3_

- [x] 13. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Sub-задачі з `*` опційні (тести) і можуть бути пропущені для швидшого MVP.
- Кожна задача посилається на конкретні вимоги для відстеження.
- Property-тести перевіряють універсальні властивості, unit/integration-тести перевіряють приклади й межові випадки.
- Gmail API OAuth (Requirement 13) і оцінка транспортів Neko/KasmVNC та Camoufox (Requirement 12.3–12.9) не входять у цей план: вони окремі компоненти або ручна робота.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4", "2.1", "3.1", "6.1", "7.1", "9.1", "10.1", "11.1", "11.3"] },
    { "id": 2, "tasks": ["1.5", "2.2", "2.3", "3.2", "3.3", "5.1", "6.2", "6.3", "7.2", "7.3", "7.4", "7.7", "9.3", "9.4", "9.5", "9.6", "9.7", "10.2", "11.2", "11.4"] },
    { "id": 3, "tasks": ["5.2", "7.5", "7.8"] },
    { "id": 4, "tasks": ["5.3"] },
    { "id": 5, "tasks": ["5.4", "5.5", "5.6", "5.7", "5.8", "6.4"] },
    { "id": 6, "tasks": ["7.6", "9.2"] },
    { "id": 7, "tasks": ["10.3"] },
    { "id": 8, "tasks": ["12.1", "12.2", "12.3"] }
  ]
}
```
