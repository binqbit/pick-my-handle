# Implementation Plan: Assist Mode

## Overview

План реалізує режим `assist` (користувач сам заповнює форму у Default_Browser за допомогою Assist_Card), вибір Driving_Mode для кожного сервісу, чесний запуск браузера в режимі `agent` і Pacing_Policy (один Agent_Signup_Slot, Signup_Gap, Attempt_Cap). Мова реалізації: TypeScript. Тести: `vitest run` + `fast-check` (≥ 100 ітерацій на властивість). Кожен property-тест має тег у форматі `Feature: assist-mode, Property {N}: {текст властивості}`.

Порядок роботи: core-каталог і валідатори → поля SessionRegistry → SystemOpener → AgentSignupSlot, парсери конфігу й Attempt_Cap → SandboxManager → assist-гілка Orchestrator і pacing → повідомлення Control_Channel і обмеження доступу до пароля → Web_UI → Registry_Export → статичний compliance-тест.

## Жорстке обмеження: жодного обходу виявлення ботів

Жодна задача цього плану НЕ додає Evasion_Measure. Заборонено:

- підміну fingerprint, `userAgent` чи `navigator`, init-скрипти, що змінюють `navigator` або WebGL;
- stealth-плагіни чи драйвери (`patchright` тощо);
- приховування `navigator.webdriver` чи `--enable-automation`, параметр `ignoreDefaultArgs`, аргумент `--disable-blink-features=AutomationControlled`;
- імітацію людського темпу, випадкові паузи чи траєкторії миші (`Math.random()` у pacing заборонено, затримки лише фіксовані з конфігурації);
- параметр `proxy`, ротацію проксі чи IP;
- автоматичні розв'язувачі CAPTCHA;
- будь-яку зміну WebGL vendor/renderer (GPU-перевірка лише читає WebGL-контекст).

Якщо задачу неможливо виконати без порушення цього обмеження, зупинитися й запитати користувача. Статичний compliance-тест (задача 12) перевіряє це обмеження автоматично.

## Tasks

- [ ] 1. Core: Service_Catalog і валідатори
  - [ ] 1.1 Додати тип `DrivingMode` і валідатор Signup_Url
    - У `packages/core/src/types.ts` додати `export type DrivingMode = "agent" | "assist"` і необов'язкові поля `defaultDrivingMode`, `banProne`, `signupUrl` у `ServiceDescriptor`
    - Створити `packages/core/src/catalog/signupUrl.ts` з `SignupUrlError`, `validateSignupUrl(url: unknown)` і `isValidSignupUrl(url: unknown): url is string` (рядок, довжина ≤ 2048, `new URL` у `try/catch`, схема `https`, непорожній хост, без `username`/`password`, без символів 0x00–0x20 і 0x7F)
    - Експортувати нове з `packages/core/src/index.ts`
    - _Requirements: 1.3, 3.4_

  - [ ] 1.2 Написати property-тест для валідатора Signup_Url
    - Файл `packages/core/src/catalog/signupUrl.prop.test.ts`
    - **Property 1: Signup_Url validation is exactly the five rules**
    - **Validates: Requirements 1.3, 3.4**

  - [ ] 1.3 Реалізувати перевірку цілісності каталогу
    - Створити `packages/core/src/catalog/validate.ts` з `CatalogViolation`, `findCatalogViolations(catalog)` і `assertCatalogValid(catalog)`; повідомлення помилки містить `serviceId` і назву поля
    - Перевіряти лише Browser_Service (`capability: "browser"`): `defaultDrivingMode ∈ {agent, assist}`, `signupUrl` проходить `isValidSignupUrl`
    - _Requirements: 1.1, 1.5_

  - [ ] 1.4 Заповнити Service_Catalog полями Driving_Mode і Signup_Url
    - У `packages/core/src/catalog/services.ts` задати `defaultDrivingMode` і `signupUrl` для кожного Browser_Service; значення Signup_Url перенести з `SERVICE_URLS[*].signup` у `apps/agent/src/pipeline/orchestrator.ts`
    - Позначити `x`, `instagram`, `facebook`, `linkedin`, `reddit`, `tiktok` (ті, що є в каталозі) як `banProne: true` з `defaultDrivingMode: "assist"`
    - Сервіси `manual-app` і `api` лишити без цих полів
    - Додати тест `packages/core/src/catalog/services.integrity.test.ts`: `assertCatalogValid(SERVICES)` не кидає, кожен Ban_Prone_Service має `assist`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [ ] 1.5 Написати property-тест для перевірки цілісності каталогу
    - Файл `packages/core/src/catalog/validate.prop.test.ts`
    - **Property 2: Catalog integrity names the offending service and field**
    - **Validates: Requirements 1.1, 1.5**

  - [ ]* 1.6 Написати unit-тести для крайових випадків Signup_Url
    - Приклади: `http://`, `https://user:pw@host`, URL з пробілом, з `\n`, 2049 символів, відносний шлях, не-рядок
    - _Requirements: 1.3, 3.4_

- [ ] 2. SessionRegistry: нові поля NodeSession
  - [ ] 2.1 Розширити `NodeSession` і додати резолвінг Driving_Mode
    - У `apps/agent/src/pipeline/sessionRegistry.ts` додати поля `drivingMode`, `assistChecklist` (п'ять `boolean`), `completion` (`{ action: "didIt" | "notPossible"; reason?; at }`), `attemptCount`
    - Додати чисту функцію `resolveDrivingMode(stored, catalogDefault) → { mode, wasInvalid }`
    - Додати методи з негайним persist: `setDrivingMode`, `setChecklistStep`, `setCompletion`, `setAttemptCount`; кожен повертає помилку запису, а не ковтає її
    - _Requirements: 2.4, 2.5, 2.6, 2.7, 6.2, 6.3, 7.2, 7.3, 17.7, 18.5_

  - [ ] 2.2 Написати property-тест для `resolveDrivingMode`
    - **Property 4: Driving_Mode resolution — persisted-valid wins, else catalog default**
    - **Validates: Requirements 2.5, 2.7**

  - [ ] 2.3 Написати property-тест round-trip серіалізації NodeSession
    - **Property 5: NodeSession serialization round-trip**
    - **Validates: Requirements 2.6, 6.3, 7.7, 17.7**

  - [ ]* 2.4 Написати unit-тести для старих записів NodeSession
    - Запис без `drivingMode` отримує значення каталогу; недопустиме значення дає попередження в лог
    - _Requirements: 2.7_

- [ ] 3. SystemOpener
  - [ ] 3.1 Реалізувати `apps/agent/src/system/opener.ts`
    - `OpenerPlatform`, `OpenCommand`, `buildOpenCommand(platform, url)`: `linux → xdg-open`, `darwin → open`, `win32 → explorer.exe`; URL рівно одним елементом `args`; ніколи `cmd`/`start`
    - `openInDefaultBrowser(url, deps)`: спершу `isValidSignupUrl` (недопустимий URL → `{ ok:false, reason }` без запуску процесу), далі `execFile(file, args, { shell:false, windowsVerbatimArguments:false, timeout:10_000 })`; `ENOENT`, ненульовий код і тайм-аут → `{ ok:false, reason }`
    - `exec` і `platform` інжектуються для тестів
    - _Requirements: 3.1, 3.3, 3.4, 3.6_

  - [ ] 3.2 Написати property-тест для `buildOpenCommand`
    - **Property 6: Open command is shell-free and passes the URL as one argument**
    - **Validates: Requirements 3.3**

  - [ ] 3.3 Написати property-тест для недопустимої Signup_Url
    - **Property 7: Invalid Signup_Url never launches the Opener**
    - **Validates: Requirements 3.4**

  - [ ]* 3.4 Написати unit-тести для помилок Opener
    - `ENOENT`, ненульовий код, тайм-аут 10 с, рівно один `exec` на виклик
    - _Requirements: 3.1, 3.6_

- [ ] 4. AgentSignupSlot, парсери конфігу й Attempt_Cap
  - [ ] 4.1 Реалізувати `apps/agent/src/pipeline/signupSlot.ts`
    - Інтерфейс `Clock` і клас `AgentSignupSlot` (`enqueue`, `release`, `remove`, `cancel`, `holder`, `queued`, `secondsUntilNextGrant`)
    - Не більше одного holder; FIFO у порядку плану; перший grant у Run без очікування; наступні через `clock.setTimeout(gapSeconds)`; `gap = 0` → негайно
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.6, 15.3, 15.4, 15.5_

  - [ ] 4.2 Написати property-тест для інваріантів слоту
    - **Property 29: At most one Agent_Signup_Slot holder; queued agent nodes don't drive; FIFO grant**
    - **Validates: Requirements 14.1, 14.2, 14.3**

  - [ ] 4.3 Написати property-тест для вікна Signup_Gap
    - Використати фейковий `Clock`
    - **Property 31: Signup_Gap timing window**
    - **Validates: Requirements 15.3, 15.4, 15.5**

  - [ ] 4.4 Реалізувати `apps/agent/src/pipeline/pacing.ts`
    - `parseSignupGapSeconds(raw)` (ціле 0..3600, інакше 60 + `usedDefault`), `parseAttemptCap(raw)` (ціле 1..10, інакше 1 + `usedDefault`)
    - `pacingDelayMs(cfg)`: повертає лише значення конфігурації, без RNG
    - `AttemptLedger` (модель Attempt_Cap): `tryStartAttempt(nodeId, service)` збільшує лічильник лише при справжньому новому Registration_Attempt і відхиляє запит, коли сума по сервісу дорівнює cap; `resume(nodeId)` лічильник не змінює; `reset()` для нового Run
    - _Requirements: 13.4, 15.1, 15.2, 16.1, 16.5, 16.7, 17.1, 17.2, 17.3, 17.4, 17.5_

  - [ ] 4.5 Написати property-тест для `parseSignupGapSeconds`
    - **Property 32: Signup_Gap parsing**
    - **Validates: Requirements 15.2**

  - [ ] 4.6 Написати property-тест для `parseAttemptCap`
    - **Property 33: Attempt_Cap parsing**
    - **Validates: Requirements 17.2**

  - [ ] 4.7 Написати property-тест для `pacingDelayMs`
    - **Property 28: Pacing delay is deterministic and config-only**
    - **Validates: Requirements 13.4**

  - [ ] 4.8 Написати property-тест для лічильника спроб
    - **Property 34: Attempt counter increments only on a genuine new attempt**
    - **Validates: Requirements 16.7, 17.3**

  - [ ] 4.9 Написати property-тест для суми спроб по сервісу
    - **Property 35: Per-service attempt sum never exceeds Attempt_Cap**
    - **Validates: Requirements 16.1, 16.5, 17.4, 17.5**

- [ ] 5. Checkpoint: усі тести проходять
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 6. SandboxManager: вибір браузера, опції запуску, GPU-перезапуск
  - [ ] 6.1 Створити `apps/agent/src/sandbox/browser.ts`
    - `BrowserChoice`, `KNOWN_BROWSER_PATHS` (фіксований порядок для `linux`, `darwin`, `win32`)
    - `resolveBrowser(env, fs, platform, knownPaths?)`: валідний `AGENT_BROWSER_PATH` → перший існуючий виконуваний шлях із Known_Browser_Paths → `bundled`; невалідний override дає `warning { path, reason }`
    - `buildLaunchOptions({ xvfbMode, executablePath?, swiftShader })`: без `userAgent`, `ignoreDefaultArgs`, `proxy`, `AutomationControlled`; `swiftShader:true` додає рівно `--use-angle=swiftshader` і `--enable-unsafe-swiftshader`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.6, 10.5, 13.1, 13.2, 13.5_

  - [ ] 6.2 Написати property-тест для `resolveBrowser`
    - **Property 22: Browser resolution follows the documented precedence**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4**

  - [ ] 6.3 Написати property-тест для `buildLaunchOptions`
    - **Property 23: Launch options carry no Evasion_Measure and differ only by executablePath**
    - **Validates: Requirements 9.6, 13.1, 13.2, 13.3, 13.5**

  - [ ] 6.4 Написати property-тест для SwiftShader-перезапуску
    - **Property 24: SwiftShader relaunch adds only the two flags**
    - **Validates: Requirements 10.5**

  - [ ] 6.5 Підключити вибір браузера й GPU-перезапуск у `apps/agent/src/sandbox/manager.ts`
    - `launchProfile` використовує `resolveBrowser` і `buildLaunchOptions`; попередження про невалідний override пишеться в лог
    - Перший запуск без SwiftShader_Flags; `detectGpuInitFailure(context, { timeoutMs: 15_000 })` відкриває `about:blank` і лише читає `getContext('webgl'|'webgl2')`; при збої закрити браузер і один раз перезапустити з `swiftShader:true` на тому самому Node_Profile; друга невдача → типізована помилка для `NEEDS_HUMAN`
    - Xvfb_Mode, якщо Xvfb стартує за 10 с; інакше Headless_Fallback з тими самими опціями і причиною (`Xvfb not installed` / `Xvfb failed to start` / `browser failed to start in Xvfb`); збій Headless_Fallback → типізована помилка
    - System_Chrome не стартує → спроба Bundled_Chromium; обидва невдалі → типізована помилка
    - Публікувати `BrowserInfo { kind, executablePath, softwareRendering, headlessReason? }` для Web_UI
    - _Requirements: 9.5, 9.7, 10.1, 10.2, 10.3, 10.4, 11.1, 11.2, 11.3, 11.5_

  - [ ] 6.6 Зробити Node_Profile стабільним і безпечним у `apps/agent/src/sandbox/manager.ts`
    - Додати чисту функцію `profileKeyFor(service, handle)`: санітизована частина плюс короткий хеш від точної пари (сервіс, хендл), щоб різні пари давали різні ключі
    - `profileDir` перевіряє, що `resolve` лишається всередині `<dataDir>/profiles`, для хендлів із `/`, `\`, `..`
    - Повторні запуски того самого Node не видаляють і не очищають профіль
    - Якщо профіль уже використовує живий процес браузера → типізована помилка `profile-busy` без другого запуску (наявний `clearStaleProfileLocks` прибирає лише застарілі lock-файли)
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_

  - [ ] 6.7 Написати property-тест стабільності Node_Profile
    - **Property 25: Node_Profile path is a stable function of (service, handle)**
    - **Validates: Requirements 12.1**

  - [ ] 6.8 Написати property-тест унікальності Node_Profile
    - **Property 26: Distinct nodes get distinct Node_Profiles**
    - **Validates: Requirements 12.3**

  - [ ] 6.9 Написати property-тест розміщення Node_Profile
    - **Property 27: Node_Profile stays inside the profiles root**
    - **Validates: Requirements 12.4**

  - [ ]* 6.10 Написати mock-тести послідовності запуску
    - Перший запуск без SwiftShader, рівно один перезапуск, друга невдача без нових спроб, причини Headless_Fallback, `profile-busy`, профіль не очищується
    - _Requirements: 10.1, 10.2, 10.4, 11.2, 11.5, 12.2, 12.5_

- [ ] 7. Orchestrator: assist-гілка й інтеграція pacing
  - [ ] 7.1 Створити чисті хелпери `apps/agent/src/pipeline/assist.ts`
    - `completionResult(action, reasonText)`: `didIt → done/user-confirmed`; `notPossible → failed` з обрізаною причиною до 500 символів або `"user reported not possible"`
    - `assistRegistrationStatus(completion, externalProbe)`: без Completion_Action завжди `unverified`
    - `preparedValuesFor(brand, handle, …)`: username, display name, email, bio, links через ті самі деривації, що й режим `agent` (`resolveNameForForm`, `existingEmail`, `BrandProfile`)
    - `switchToAssistSession(session)`: `drivingMode = "assist"`, Registration_Status `unverified`, `password`, `attemptCount` і ключ профілю без змін
    - _Requirements: 4.6, 7.1, 7.2, 7.3, 7.4, 8.4, 8.7_

  - [ ] 7.2 Написати property-тест для `completionResult`
    - **Property 20: Completion mapping is total and correct**
    - **Validates: Requirements 7.2, 7.3, 7.4**

  - [ ] 7.3 Написати property-тест для статусу assist-вузла
    - **Property 19: Assist node stays unverified until a Completion_Action**
    - **Validates: Requirements 7.1, 8.7**

  - [ ] 7.4 Написати property-тест для Prepared_Values
    - **Property 11: Assist Prepared_Values equal the agent's fill values**
    - **Validates: Requirements 4.6**

  - [ ] 7.5 Написати property-тест для `switchToAssistSession`
    - **Property 21: Switch to assist preserves password, counter and profile**
    - **Validates: Requirements 8.4**

  - [ ] 7.6 Додати assist-гілку в `apps/agent/src/pipeline/orchestrator.ts`
    - Signup_Url читати з Service_Catalog замість `SERVICE_URLS[*].signup`
    - На підтвердження плану записати Driving_Mode кожного вузла в Session_Registry до виконання першого вузла; при відновленні брати режим через `resolveDrivingMode`
    - Вузол `assist`: без Sandbox_Manager, Playwright і CDP; стан Assist_Card; Registration_Status через `assistRegistrationStatus`; інші вузли продовжуються без очікування
    - Обробники `openSignup(nodeId)` (через `openInDefaultBrowser`, статус і режим не змінюються), `setChecklist` (статус не змінюється), `complete(nodeId, action, reason)` (через `completionResult`, persist, далі стадії бренду, безпеки й звіту як у режимі `agent`)
    - `manual-app` і `api` обробляються як раніше, без Driving_Mode
    - Перевірка доступності повертає один із чотирьох станів незалежно від режиму
    - Persist режиму, статусу, лічильника й чеклиста до надсилання події в Web_UI
    - _Requirements: 1.4, 2.4, 2.5, 2.7, 3.1, 3.2, 3.4, 6.4, 7.1, 7.2, 7.3, 7.5, 7.6, 14.7, 18.4, 18.5_

  - [ ] 7.7 Інтегрувати Pacing_Policy і switch-to-assist у `apps/agent/src/pipeline/orchestrator.ts`
    - На початку Run один раз прочитати `PMH_AGENT_SIGNUP_GAP_SECONDS` і `PMH_AGENT_MAX_ATTEMPTS_PER_SERVICE` через парсери з `pacing.ts`; при `usedDefault` писати попередження з отриманим і використаним значенням
    - Вузли `agent` ставити в `AgentSignupSlot.enqueue`; drive стартує лише в `onGrant`; `AttemptLedger.tryStartAttempt` і persist `attemptCount` до першої дії; resume після Hand_Off / Stop/Continue знову в чергу без збільшення лічильника; новий Run обнуляє лічильники
    - Звільняти слот при `NEEDS_HUMAN`, кінцевому статусі, зупинці, помилці спроби, switch-to-assist; скасування Run викликає `cancel()`
    - Platform_Refusal і Rate_Limit_Signal завершують спробу без повтору; Rate_Limit_Signal пише `unverified` з backoff (ціле ≥ 0); ручний повтор відхиляється до кінця backoff або при вичерпаному Attempt_Cap; Platform_Challenge → Hand_Off без завершення спроби
    - `switchToAssist(nodeId)`: зупинити дії Playwright на сторінці вузла, звільнити слот, записати через `switchToAssistSession`; помилка запису лишає вузол у попередньому стані `agent`
    - Типізовані помилки Sandbox_Manager (браузер не стартує, повторний GPU_Init_Failure, збій Headless_Fallback, `profile-busy`) → `NEEDS_HUMAN` з причиною простою мовою і прапорцем `offerAssist`
    - Публікувати стан черги: `queued`, сервіс holder'а, `secondsUntilNextGrant`
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.7, 8.8, 9.7, 10.4, 11.5, 12.5, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 15.1, 15.2, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 17.1, 17.3, 17.5, 17.7, 18.1, 18.2_

  - [ ] 7.8 Написати property-тест ізоляції assist-вузлів від автоматизації
    - Orchestrator з mock Sandbox_Manager; довільні послідовності команд для assist-вузла
    - **Property 8: Assist nodes never touch the browser automation**
    - **Validates: Requirements 3.2, 8.3**

  - [ ] 7.9 Написати property-тест для позначок чеклиста
    - **Property 18: Checklist marks never change Registration_Status**
    - **Validates: Requirements 6.4**

  - [ ] 7.10 Написати property-тест обходу слоту assist-вузлами
    - **Property 30: Assist nodes bypass the slot and the queue**
    - **Validates: Requirements 14.7**

  - [ ] 7.11 Написати property-тест для станів доступності
    - **Property 36: Availability returns exactly one of four states regardless of Driving_Mode**
    - **Validates: Requirements 18.4**

  - [ ]* 7.12 Написати unit-тести для Orchestrator
    - Persist режиму до першого вузла, неблокуюче виконання assist-вузлів, продовження стадій після `done`, помилка запису при switch-to-assist, скасування Run очищує чергу, Hand_Off і Consent_Gate збережено
    - _Requirements: 2.4, 7.5, 7.6, 8.8, 14.6, 18.1, 18.2_

- [ ] 8. Checkpoint: усі тести проходять
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 9. Control_Channel: повідомлення й обмеження доступу до пароля
  - [ ] 9.1 Розширити `UiToAgent`, `AgentToUi` і `LaunchPlan` у `packages/core/src/types.ts`
    - `LaunchPlan.drivingModes: Record<ServiceId, DrivingMode>`
    - UI → Agent: `assistOpenSignup { nodeId }`, `assistPasswordRequest { nodeId, purpose: "reveal" | "copy" }`, `assistChecklistSet { nodeId, index, value }`, `assistCompletion { nodeId, action, reason? }`, `switchToAssist { nodeId }`
    - Agent → UI: адресна `assistPassword { nodeId, password }`; без пароля: `assistOpenResult`, `assistState` (режим, чеклист, completion, статус, `consentSubmitted`, Prepared_Values без пароля), `assistAck` з помилкою, `queueState`, `browserInfo`, `offerAssist`
    - _Requirements: 2.4, 3.1, 3.5, 3.6, 5.4, 6.2, 7.8, 8.5, 8.6, 9.5, 10.3, 11.3, 14.5_

  - [ ] 9.2 Додати `passwordFor(nodeId)` у `apps/agent/src/pipeline/sessionRegistry.ts`
    - Якщо пароля немає, згенерувати через `generatePassword` і записати до повернення; далі повертати той самий пароль, у тому числі після переходу `agent → assist`
    - _Requirements: 5.6, 5.7_

  - [ ] 9.3 Написати property-тест стабільності пароля
    - **Property 16: Password is generated once and stays stable**
    - **Validates: Requirements 5.6, 5.7**

  - [ ] 9.4 Обробити assist-команди в Control_Channel
    - Створити чистий обробник `apps/agent/src/pipeline/assistChannel.ts`: `handleAssistCommand(msg, deps) → { reply?, broadcast? }`; `assistPassword` лише в `reply` для пароля запитаного `nodeId`
    - У `apps/agent/src/server.ts` надсилати `reply` лише з'єднанню, що зробило запит; `broadcast` і trace-записи проходять через `redactSecrets`
    - Помилки запису чеклиста, Completion_Action і switch-to-assist повертаються як `assistAck` з помилкою
    - _Requirements: 3.1, 3.3, 5.4, 5.5, 6.5, 7.8, 8.8, 18.3_

  - [ ] 9.5 Написати property-тест адресності відповіді з паролем
    - **Property 14: Password response is node-scoped and never broadcast**
    - **Validates: Requirements 5.4**

  - [ ] 9.6 Написати property-тест виключення пароля з логів і подій
    - **Property 15: Password is excluded from logs, traces, broadcasts and exports**
    - **Validates: Requirements 5.5, 18.3**

  - [ ]* 9.7 Написати unit-тести для `assistChannel`
    - Невідомий `nodeId`, помилка запису, `assistOpenSignup` з недопустимою URL
    - _Requirements: 3.4, 6.5, 7.8_

- [ ] 10. Web_UI: перемикач у PlanPage, Assist_Card, switch-to-assist
  - [ ] 10.1 Налаштувати тести в `apps/web` і створити `apps/web/src/components/assist.ts`
    - Додати `vitest` і `fast-check` у `apps/web/package.json` і скрипт `test: vitest run`
    - Чисті хелпери: `clipboardValue(s)`, `isPrepared(s)`, `maskPassword(pw)` (стала довжина), `setDrivingMode(plan, service, mode)`, `setChecklistStep(state, i, v)`, `revealReducer(state, action)` (copy не змінює reveal), `shouldOfferSwitchToAssist(node)`
    - _Requirements: 2.2, 4.3, 4.4, 5.1, 5.3, 6.2, 8.1, 8.2, 11.4, 17.6_

  - [ ] 10.2 Написати property-тест для `setDrivingMode`
    - Файл `apps/web/src/components/assist.drivingMode.prop.test.ts`
    - **Property 3: Driving_Mode edit is local to one service**
    - **Validates: Requirements 2.2**

  - [ ] 10.3 Написати property-тест для `clipboardValue`
    - Файл `apps/web/src/components/assist.clipboard.prop.test.ts`
    - **Property 9: Copy writes the value trimmed only at the edges**
    - **Validates: Requirements 4.3**

  - [ ] 10.4 Написати property-тест для `isPrepared`
    - Файл `apps/web/src/components/assist.prepared.prop.test.ts`
    - **Property 10: Prepared-value presence classification**
    - **Validates: Requirements 4.4**

  - [ ] 10.5 Написати property-тест для `maskPassword`
    - Файл `apps/web/src/components/assist.mask.prop.test.ts`
    - **Property 12: Password mask hides length and content**
    - **Validates: Requirements 5.1**

  - [ ] 10.6 Написати property-тест для `revealReducer`
    - Файл `apps/web/src/components/assist.reveal.prop.test.ts`
    - **Property 13: Copy does not change reveal state**
    - **Validates: Requirements 5.3**

  - [ ] 10.7 Написати property-тест для `setChecklistStep`
    - Файл `apps/web/src/components/assist.checklist.prop.test.ts`
    - **Property 17: Checklist toggle is independent per step**
    - **Validates: Requirements 6.2**

  - [ ] 10.8 Додати перемикач Driving_Mode у Plan_Preview
    - `apps/web/src/state/LaunchContext.tsx`: поле `drivingModes` (у localStorage, без секретів), початково з Default_Driving_Mode каталогу; передається в `start` через `LaunchPlan`
    - `apps/web/src/pages/PlanPage.tsx`: перемикач `agent`/`assist` лише для Browser_Service; зміна через `setDrivingMode`; недоступний під час Run
    - _Requirements: 1.4, 2.1, 2.2, 2.3, 2.4_

  - [ ] 10.9 Створити компонент `apps/web/src/components/AssistCard.tsx`
    - «Open signup page» + Signup_Url з Copy_Action і підказкою; помилка Opener поруч, кнопка лишається активною
    - Prepared_Values з окремим Copy_Action для кожного поля й кожного посилання; «not prepared» для порожніх; при збої буфера обміну помилка і значення для ручного виділення
    - Пароль: маска, Reveal/Hide, Copy через `assistPasswordRequest`; тайм-аут 5 с або помилка → пароль прихований, буфер не змінюється, повідомлення
    - Чекліст із п'яти кроків; при помилці збереження крок повертається до збереженого стану
    - Completion_Action «I did it» / «Not possible» (поле причини); тайм-аут 10 с або помилка → кнопки доступні, повідомлення; після запису кнопки недоступні й показано статус
    - Попередження «акаунт може вже існувати», якщо `consentSubmitted`
    - _Requirements: 3.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5, 5.1, 5.2, 5.3, 5.8, 5.9, 6.1, 6.2, 6.3, 6.5, 7.7, 7.8, 8.6_

  - [ ] 10.10 Підключити Assist_Card і стани pacing у `apps/web/src/pages/LaunchPage.tsx`
    - Вузли `assist`: лише Assist_Card і Registration_Status, без станів черги чи слоту; стан Password_Reveal зберігається при переході `agent → assist`
    - Вузли `agent`: стан «queued» з сервісом holder'а і зворотним відліком (оновлення ≥ раз на 1 с); тип і шлях браузера; бейджі «software rendering» і «headless fallback» з причиною; причина помилки й повтор із секундами до кінця backoff; повтор недоступний при вичерпаному Attempt_Cap
    - Дія «Switch to assist mode» за `shouldOfferSwitchToAssist`; помилка перемикання показується, дія лишається доступною
    - _Requirements: 5.8, 8.1, 8.2, 8.5, 8.8, 9.5, 9.7, 10.3, 10.4, 11.3, 11.4, 11.5, 14.5, 14.8, 16.3, 16.6, 17.6_

  - [ ]* 10.11 Написати unit-тести для `shouldOfferSwitchToAssist` і рендеру
    - Platform_Challenge, Rate_Limit_Signal, Platform_Refusal, headless fallback, вичерпаний cap, `done` приховує дію; п'ять кроків чеклиста в порядку
    - _Requirements: 6.1, 8.1, 8.2, 11.4, 17.6_

- [ ] 11. Registry_Export з Driving_Mode
  - [ ] 11.1 Додати `drivingMode` в експорт і імпорт
    - `packages/core/src/types.ts`: `AccountEntry.drivingMode` і поле в `RegistryExport.accounts[*]`
    - `packages/core/src/registry.ts`: `exportRegistry` пише `drivingMode` і далі без секретів; `importRegistry` без `drivingMode` підставляє Default_Driving_Mode сервісу з каталогу без помилки
    - _Requirements: 18.6, 18.7, 18.8_

  - [ ] 11.2 Написати property-тест round-trip Registry_Export
    - **Property 37: Registry_Export round-trip preserves Driving_Mode and excludes secrets**
    - **Validates: Requirements 18.6, 18.7, 18.8**

  - [ ] 11.3 Показати Driving_Mode у реєстрі
    - Agent заповнює `AccountEntry.drivingMode` з Session_Registry; `apps/web/src/pages/RegistryPage.tsx` показує колонку Driving_Mode
    - _Requirements: 18.6_

- [ ] 12. Розширити статичний compliance-тест
  - [ ] 12.1 Доповнити `apps/agent/src/compliance.static.test.ts`
    - У `apps/agent/src` немає `userAgent:` у опціях запуску чи контексту, `ignoreDefaultArgs`, `proxy:`, `AutomationControlled`, override WebGL vendor/renderer, `addInitScript`, що змінює `navigator`
    - `pacing.ts` і `signupSlot.ts` не містять `Math.random()`
    - `system/opener.ts` не містить `shell: true`, `cmd`, `/c`, `start`
    - _Requirements: 3.3, 9.6, 10.5, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

- [ ] 13. Final checkpoint: усі тести проходять
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Задачі з `*` (unit- і mock-тести) необов'язкові. Усі property-тести обов'язкові.
- Кожна задача посилається на конкретні критерії вимог.
- Property-тести використовують `fast-check` з ≥ 100 ітерацій і тег `Feature: assist-mode, Property {N}: {текст}`.
- `AttemptLedger` і `resolveBrowser` виділено в чисті модулі, щоб Properties 22, 34 і 35 перевірялися без реального браузера.
- `profileKeyFor` додає хеш до санітизованого ключа, бо поточна заміна `[^A-Za-z0-9._-]+ → _` не дає різних шляхів для різних хендлів (Property 26).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "4.1", "4.4"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1", "3.1", "4.2", "4.3", "4.5", "4.6", "4.7", "4.8", "4.9"] },
    { "id": 2, "tasks": ["1.4", "1.5", "2.2", "2.3", "3.2", "3.3", "3.4", "6.1", "7.1", "9.1", "9.2"] },
    { "id": 3, "tasks": ["1.6", "2.4", "6.2", "6.3", "6.4", "6.5", "7.2", "7.3", "7.4", "7.5", "7.6", "9.3"] },
    { "id": 4, "tasks": ["6.6", "7.7"] },
    { "id": 5, "tasks": ["6.7", "6.8", "6.9", "6.10", "7.8", "7.9", "7.10", "7.11", "7.12", "9.4", "10.1"] },
    { "id": 6, "tasks": ["9.5", "9.6", "9.7", "10.2", "10.3", "10.4", "10.5", "10.6", "10.7", "10.8", "11.1"] },
    { "id": 7, "tasks": ["10.9", "11.2", "11.3"] },
    { "id": 8, "tasks": ["10.10"] },
    { "id": 9, "tasks": ["10.11", "12.1"] }
  ]
}
```
