# План імплементації: code-cleanup-and-bugfix

## Огляд

План повторює порядок шарів із дизайну: shared helpers → обробка помилок → таймери web → мертвий код, винесення модулів і перегляд → форматування, lint і залежності (окремо, останнім). Мова реалізації: TypeScript (як у дизайні). Кожен шар закінчується прогоном `pnpm -r typecheck` і `pnpm -r test` та записом у `findings.md`. Public_Contract не змінюється.

## Tasks

- [x] 1. Шар 1: Shared helpers (`sleep`, `delay`, `errorMessage`)
  - [x] 1.1 Створити скелет `findings.md`
    - Створити `.kiro/specs/code-cleanup-and-bugfix/findings.md` з таблицею `Пакет | Файл | Категорія | Опис | Стан | Причина/посилання`
    - Додати розділи для `core`, `agent`, `web`, розділ «Swallowed_Error: класифікація», розділ «Перегляд модулів» і розділ «Розбіжності .env.example»
    - Категорії: `баг`, `неправильне рішення`, `оптимізація`, `форматування`, `мертвий код`. Стани: `виправлено`, `відкладено`, `відхилено`
    - _Requirements: 2.1, 2.4_

  - [x] 1.2 Створити спільні модулі `shared/errors.ts` і `shared/timing.ts`
    - `apps/agent/src/shared/errors.ts`: `errorMessage(e: unknown): string` = `e instanceof Error ? e.message : String(e)`
    - `apps/agent/src/shared/timing.ts`: `sleep(ms)` і `export const delay = sleep`
    - _Requirements: 4.1, 4.2_

  - [x] 1.3 Замінити локальні `sleep`/`delay` на імпорт зі `shared/timing.ts`
    - Файли: `sandbox/chromeProcess.ts`, `sandbox/manager.ts`, `pipeline/decision/analysis.ts`, `checker/aggregator.ts`, `drivers/mock.ts`
    - У `pipeline/emailCode.ts` зберегти `opts.sleep`; дефолт може посилатися на `shared/timing.ts#sleep`
    - Локальні `sleep` у тестових файлах не чіпати
    - _Requirements: 4.1, 4.5_

  - [x] 1.4 Замінити `errMsg` та вираз `e instanceof Error ? e.message : String(e)` на `errorMessage`
    - Файли: `server.ts`, `drivers/debug.ts`, `pipeline/decision/planner.ts`, `pipeline/decision/pipeline.ts`, `pipeline/decision/analysis.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/diagnosticStore.ts` та інші місця, знайдені пошуком по `apps/agent/src`
    - Видалити локальний `errMsg` у `manager.ts` і `analysis.ts`
    - Залишити локальні `log`/`warn` з префіксом `[sandbox]` без змін формату
    - _Requirements: 4.2, 4.3, 4.6_

  - [x]* 1.5 Написати property-тест для `errorMessage`
    - Файл `apps/agent/src/shared/errors.prop.test.ts`, fast-check, не менше 100 ітерацій
    - Генератори: `Error` і підкласи, рядки, числа, булеві, `null`, `undefined`, об'єкти, масиви
    - Над `fc.assert` додати тег `// Feature: code-cleanup-and-bugfix, Property 1: errorMessage еквівалентна наявному шаблону перетворення помилки`
    - **Property 1: `errorMessage` еквівалентна наявному шаблону перетворення помилки**
    - **Validates: Requirements 4.4, 12.1, 12.4**

  - [x]* 1.6 Написати unit-тести для `shared/timing.ts` і префікса `[sandbox]`
    - `sleep(0)` і `sleep(10)` з `vi.useFakeTimers()`, перевірка `delay === sleep`
    - Приклади `errorMessage` для `Error`, рядка, числа, `null`, `undefined`, об'єкта
    - Тест, що `log('x')` у `sandbox/manager.ts` виводить рядок з префіксом `[sandbox] x`
    - Підтвердити, що наявний `emailCode.test.ts` з підміною `opts.sleep` проходить без змін очікувань
    - _Requirements: 4.5, 4.6, 12.1_

  - [x] 1.7 Оновити `findings.md` для шару 1
    - Записати об'єднання `sleep`/`delay`/`errMsg`/`errorMessage` з посиланнями на `shared/timing.ts#sleep` і `shared/errors.ts#errorMessage`
    - Записати тестові `sleep`, залишені навмисно, якщо вони викликали сумніви
    - _Requirements: 2.1, 2.2, 2.3_

- [x] 2. Checkpoint: шар 1
  - Запустити `pnpm -r typecheck` і `pnpm -r test` (одноразово, без watch). Порівняти з Baseline: 47 + 517 + 440 тестів. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.1, 1.2_

- [x] 3. Шар 2: Обробка помилок
  - [x] 3.1 Відправляти подію `error` при відхиленні `driver.handle` у `server.ts`
    - У гілці `pipelineSync`/`pipelineControl`/`pipelineReorder`/`pipelineStartNode` (біля рядка 402) замінити `.catch(() => undefined)` на `.catch` з `send({ type: 'error', taskId, reason: errorMessage(err) })`
    - `taskId` береться з `msg.taskId`, інакше `'unknown'`
    - `parseCommand` не змінювати: некоректний JSON і невідомий тип команди ігноруються без розриву з'єднання
    - _Requirements: 5.1, 5.5_

  - [x] 3.2 Класифікувати `Swallowed_Error` і додати логування
    - Знайти всі `.catch(() => undefined)` та порожні `catch {}` у `apps/agent/src` (зокрема `server.ts`, `sandbox/browserSandbox.ts`, `sandbox/manager.ts`, `sandbox/screencast.ts`, `pipeline/emailCode.ts`)
    - Група «прибирання ресурсів»: залишити без змін, за потреби додати короткий коментар
    - Група «неприпустиме приховування збою»: логувати через наявний `log`/`warn`/trace модуля з назвою операції, без зміни потоку керування
    - Записати таблицю (файл, рядок, група, дія) у розділ «Swallowed_Error: класифікація» у `findings.md` на наступному кроці 3.6
    - _Requirements: 5.2, 5.3, 5.4_

  - [x]* 3.3 Написати property-тест для події `error` при відмові `driver.handle`
    - Файл `apps/agent/src/server.prop.errorEvent.test.ts`
    - Мок `AgentDriver.handle` повертає `Promise.reject(err)` для згенерованого `unknown`; повідомлення з/без `taskId` для гілок `pipelineSync`, `pipelineControl` та загальної
    - Перевірити рівно один виклик `send` з `type: 'error'`, очікуваним `taskId` і `reason === errorMessage(err)`
    - Тег: `// Feature: code-cleanup-and-bugfix, Property 2: Відмова driver.handle у будь-якій гілці server.ts завжди породжує подію error з коректним taskId`
    - **Property 2: Відмова `driver.handle` у будь-якій гілці `server.ts` завжди породжує подію `error` з коректним `taskId`**
    - **Validates: Requirements 5.1, 12.2**

  - [x]* 3.4 Написати property-тест для `parseCommand`
    - Файл `apps/agent/src/server.prop.parseCommand.test.ts`
    - Генератори: довільні рядки, обрізаний JSON, валідний JSON із примітивами, масивами та об'єктами з відсутнім/невідомим `type`
    - Перевірити, що виклик не кидає виняток і повертає `null` для всього поза множиною валідних команд
    - Тег: `// Feature: code-cleanup-and-bugfix, Property 3: parseCommand ніколи не кидає виняток і повертає null для невалідного JSON, обрізаного JSON, JSON-примітивів/масивів, об'єктів без `type` або з нерядковим `type`, та нерядкового входу`
    - **Property 3: `parseCommand` ніколи не кидає виняток і повертає `null` для невалідного JSON, обрізаного JSON, JSON-примітивів/масивів, об'єктів без `type` або з нерядковим `type`, та нерядкового входу** (невідомий рядковий `type` поза властивістю: його ігнорує обробник повідомлень)
    - **Validates: Requirements 5.5**

  - [x]* 3.5 Написати unit-тести для гілок `server.ts`
    - Файл `apps/agent/src/server.branches.test.ts`
    - Для `startBrandSetup`, групи `pipelineSync`, `suggestHandles` і загальної гілки: успішний та відхилений шлях, перевірка формату вихідного повідомлення
    - Перевірити, що `socket.on('message')` з некоректним JSON не закриває з'єднання
    - _Requirements: 5.1, 5.5, 12.2_

  - [x] 3.6 Оновити `findings.md` для шару 2
    - Записати виправлення `server.ts:402` і таблицю класифікації `Swallowed_Error` з кроку 3.2
    - _Requirements: 2.1, 2.2, 5.2_

- [x] 4. Checkpoint: шар 2
  - Запустити `pnpm -r typecheck` і `pnpm -r test`. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.1, 1.2_

- [x] 5. Шар 3: Життєвий цикл таймерів у `apps/web`
  - [x] 5.1 Скасовувати таймер фокусу в `ChatSidebar.tsx`
    - У `useEffect` (біля рядка 70) зберегти id `setTimeout(..., 240)` і повернути cleanup з `clearTimeout`
    - _Requirements: 6.1_

  - [x]* 5.2 Написати тест очищення таймера в `ChatSidebar`
    - `@testing-library/react` + `vi.useFakeTimers()`: розмонтування та зміна `open` до 240 мс не викликають `focus()`
    - _Requirements: 6.1, 6.6_

  - [x]* 5.3 Написати тест очищення `shutTimer` у `RegistryPage`
    - Розмонтування до спрацювання таймера: відкладена дія `setShut` не виконується
    - _Requirements: 6.2, 6.6_

  - [x]* 5.4 Написати тест розмонтування `AgentProvider`
    - Після unmount таймер повторного підключення скасований, сокет закритий, новий `connect()` не викликається
    - _Requirements: 6.3, 6.6_

  - [x]* 5.5 Написати тести очищення інтервалів у `SandboxView` і `LaunchPage`
    - Розмонтування зупиняє інтервали повторних спроб; після unmount відкладені виклики (`send`) не відбуваються
    - _Requirements: 6.4, 6.6_

  - [x]* 5.6 Написати тест `socket.on('close')` у `server.ts`
    - Кілька відкритих `openSandboxView` для різних `ServiceId`, потім `close`: усі watchdog зупинені, `views` порожній, `screencasts.dispose()` викликано
    - Файл `apps/agent/src/server.close.test.ts`
    - _Requirements: 6.5_

  - [x] 5.7 Оновити `findings.md` для шару 3
    - `ChatSidebar`: виправлено (відсутній `clearTimeout`)
    - `RegistryPage`, `AgentProvider`, `SandboxView`, `LaunchPage`, `server.ts` `socket.on('close')`: підтверджено, що очищення вже гарантоване (з посиланням на тест або рядок коду), якщо відповідні тести пропущено
    - _Requirements: 2.1, 2.2, 6.6_

- [x] 6. Checkpoint: шар 3
  - Запустити `pnpm -r typecheck` і `pnpm -r test`. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.1, 1.2_

- [x] 7. Шар 4: Мертвий код, винесення модулів, цілеспрямований перегляд
  - [x] 7.1 Прибрати мертвий код в `apps/agent`
    - `pipeline/orchestrator.ts`: параметр `handle` у `urlForNode`, змінна `service` (~1026), параметр `node` у `createBrandAgent` (префікс `_` або видалення), змінна `target` (~2257)
    - `sandbox/manager.bug.test.ts`: `logSpy` (~104) видалити або використати в `expect` без зміни результату тесту
    - Якщо місце залишено навмисно, зафіксувати це в `findings.md` на кроці 7.12
    - _Requirements: 3.2, 3.4_

  - [x] 7.2 Прибрати мертвий код в `apps/web`
    - `pages/SearchPage.tsx`: видалити імпорти `AvailabilityState` та `EXAMPLE_PROMPTS`
    - _Requirements: 3.3_

  - [x] 7.3 Увімкнути `noUnusedLocals`/`noUnusedParameters` і прибрати невикористані експорти
    - Спочатку знайти невикористані експорти крос-пошуком `export` проти імпортів у кожному пакеті; видалити ті, що не входять у Public_Contract і не використовуються тестами; решту позначити навмисними
    - Додати `noUnusedLocals` і `noUnusedParameters` до `tsconfig.base.json`
    - Виправити всі нові помилки у Source_File та тестах (або зафіксувати навмисні випадки, наприклад параметри інтерфейсів)
    - Перевірити `pnpm -r typecheck` з цими прапорцями
    - _Requirements: 3.1, 3.5, 3.6_

  - [x] 7.4 Звірити каталог сервісів і рейтинг у `packages/core`
    - У `catalog/services.ts` звірити множину `id` із `SERVICE_CATALOG` і ключі `POPULARITY` в обидва боки та унікальність `id`
    - Виправити розбіжності, якщо вони є (рядок рейтингу форматується окремо на кроці 9.4)
    - _Requirements: 7.4, 7.5_

  - [x]* 7.5 Написати unit-тест узгодженості каталогу
    - Файл у `packages/core/src/catalog/` (поруч з наявними тестами)
    - Множина `id` каталогу дорівнює множині ключів `POPULARITY`; `SERVICE_CATALOG.map(s => s.id)` не містить дублікатів
    - _Requirements: 7.4, 7.5, 12.3_

  - [x] 7.6 Звірити `.env.example` з кодом
    - Зібрати змінні з `process.env.*` в `apps/agent/src` і `import.meta.env.*` в `apps/web/src`, порівняти з `.env.example`
    - Додати відсутні змінні або коментарі; значення наявних змінних не змінювати
    - Розбіжності записати в `findings.md` на кроці 7.12
    - _Requirements: 7.6, 1.3_

  - [x] 7.7 Винести чисті функції й типи з `pipeline/orchestrator.ts` у `pipeline/orchestratorRules.ts`
    - Блок рядків 1–474 (`resolveEmailGoal`, `toAddress`, `resolveAccountEmail`, `isAccountCreationPage`, `planCorrection`, `isAccountMissingText`, `decideAccountCreation`, `mailFailureText`, `mapOutcomeToNodeUpdate`, `decideAccountUsable`, `checkAccountUsable`, типи `NodeUpdate`, `UsableResult`, константи `DEFAULT_WORKSPACE`, `MAX_CORRECTION_ATTEMPTS`, `ACCOUNT_QUESTION_TIMEOUT_MS`, `MAX_MAILBOX_ROUNDS`)
    - Повторно експортувати символи з `orchestrator.ts` (`export * from './orchestratorRules.js'`), сигнатури `Orchestrator` не змінювати
    - Якщо блок залежить від спільного змінюваного стану, позначити групу «відкладено»
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

  - [x] 7.8 Винести чисті функції й типи з `sandbox/manager.ts` у `sandbox/managerEnvironment.ts`
    - `readChromeProcess`, `killOrphanChrome`, `clearStaleProfileLocks`, `buildBrowserEnv`, `startXvfb`, `defaultEgressFetch`, типи `SandboxManagerOptions`, `EgressTrigger`, `SessionOpenKind`, `SandboxSessionEvent`, `DisplayMode`, `DisplaySelection`, константи `LAUNCH_TIMEOUT_MS`, `EGRESS_UNKNOWN_MESSAGE`, `RESTORE_WARNING`
    - Повторний експорт з `manager.ts`, сигнатури `SandboxManager` не змінювати
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

  - [x] 7.9 Винести чисті функції й типи з `sandbox/browserSandbox.ts` у `sandbox/browserSandboxTypes.ts`
    - `parseStorageState`, `uploadAvatarFile`, `newSessionId`, `isValidGotoUrl`, типи `NavResult`, `Interactable`, `InteractableSnapshot`, `FormActionCmd`
    - Повторний експорт з `browserSandbox.ts`, сигнатури `BrowserSandbox` не змінювати
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

  - [x] 7.10 Цілеспрямований перегляд модулів і виправлення знайдених помилок
    - Переглянути `pipeline/orchestrator.ts` (і `orchestratorRules.ts`), `pipeline/decision/pipeline.ts`, `pipeline/emailCode.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/screencast.ts`, `server.ts`, `checker/*`, `suggest/*`, `packages/core/src/*`
    - Кожну відтворювану помилку без зміни Public_Contract виправити і додати регресійний тест, що падає на старому коді й проходить на новому
    - Помилки, що вимагають зміни Public_Contract, не виправляти, а позначити «відкладено»
    - Потенційні помилки без тесту описати в `findings.md` (сценарій і ризик)
    - Результат перегляду кожного модуля (навіть без дефектів) записати на кроці 7.12
    - _Requirements: 7.1, 7.2, 7.3, 1.4, 1.5_

  - [x] 7.11 Безпечні оптимізації
    - Винести з гарячих шляхів (цикл повідомлень, кадри screencast, рендер списків у web) обчислення, що не залежать від ітерації
    - Стабілізувати функції й об'єкти через `useCallback`/`useMemo` там, де вони передаються в мемоїзовані дочірні компоненти чи залежності хуків
    - Оптимізації, що змінюють порядок побічних ефектів або видимий результат, не виконувати, а позначити «відхилено»
    - Перевірити `pnpm --filter @pmh/web budget`, якщо ця перевірка проходила в Baseline
    - _Requirements: 11.1, 11.2, 11.4, 11.5_

  - [x] 7.12 Оновити `findings.md` для шару 4
    - Записати мертвий код (виправлено/навмисно), винесені модулі та відкладені групи, розбіжності `.env.example`, оптимізації (яку зайву роботу усунуто), результат перегляду кожного модуля зі списку Req 7.1
    - Переконатися, що звіт охоплює `core`, `agent` і `web`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 7.1, 11.3_

- [x] 8. Checkpoint: шар 4
  - Запустити `pnpm -r typecheck` (з `noUnusedLocals`/`noUnusedParameters`) і `pnpm -r test`; для web також `pnpm --filter @pmh/web budget`. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.1, 1.2, 3.5, 8.4_

- [x] 9. Шар 5: Форматування, lint, залежності (окремою зміною, останнім)
  - [x] 9.1 Додати конфігурацію Prettier, `.editorconfig`, скрипти `lint` і `format`
    - Корінь: `.prettierrc.json` (`singleQuote: true`, `semi: true`, `printWidth: 100`, `trailingComma: "all"`), `.prettierignore` (`.pmh/`, `dist/`, `node_modules/`, `*.tsbuildinfo`, `pnpm-lock.yaml`), `.editorconfig`
    - `prettier` додати лише як `devDependency`; жодних нових `dependencies`
    - У `packages/core`, `apps/agent`, `apps/web`: скрипт `"lint": "prettier --check ."`; у корені: `"format": "prettier --write ."`
    - _Requirements: 9.1, 9.2, 9.3, 9.8, 10.3_

  - [x] 9.2 Узгодити версії `vitest` і `fast-check`
    - Вирівняти `vitest` до `^3.2.7` і `fast-check` до `^3.23.2` у `packages/core` та `apps/agent`; оновити `pnpm-lock.yaml`
    - Якщо оновлення ламає `vitest.config.ts` чи тести, залишити розбіжність і записати причину у `findings.md`
    - Перевірити `pnpm -r test`
    - _Requirements: 10.1, 10.2_

  - [x] 9.3 Перевірити `.gitignore` і відстежувані артефакти
    - Підтвердити, що `.gitignore` охоплює `dist/`, `*.tsbuildinfo`, `.pmh/`
    - Через `git ls-files` знайти відстежувані файли під цими шаблонами (зокрема `apps/web/tsconfig.tsbuildinfo`) і вилучити з індексу через `git rm --cached`
    - _Requirements: 10.4, 10.5_

  - [x] 9.4 Застосувати форматування окремою зміною
    - Запустити `pnpm format` у корені; не змішувати з змістовними правками
    - Рядок рейтингу в `packages/core/src/catalog/services.ts` привести до одного запису на рядок; якщо Prettier не розкладе, виправити вручну
    - Перевірити `pnpm -r lint` (код 0), `pnpm -r typecheck`, `pnpm -r test` без змін результатів Baseline
    - _Requirements: 9.4, 9.5, 9.6, 9.7_

  - [x] 9.5 Фіналізувати `findings.md`
    - Додати записи про форматування, узгодження залежностей, `.gitignore`/відстежувані файли
    - Переконатися, що кожен запис має пакет, файл, категорію, опис, стан і причину або посилання на місце виправлення
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 10.1_

- [x] 10. Фінальний checkpoint
  - Запустити за один прохід `pnpm -r typecheck`, `pnpm -r lint` і `pnpm -r test`. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.1, 1.2, 12.5_

## Notes

- Підзавдання з `*` необов'язкові й можуть бути пропущені для швидшого MVP. Для Req 6.6 пропущені тести таймерів замінюються записом у `findings.md`.
- Кожне завдання посилається на конкретні вимоги для відстеження.
- Форматування (шар 5) виконується останнім і окремо, щоб diff змістовних змін залишався придатним до перегляду.
- Property-тести перевіряють універсальні властивості (Properties 1–3); unit-тести перевіряють конкретні приклади й межові випадки.
- Тести не змінюють перевірену поведінку; редагування наявних тестів обмежуються форматуванням, імпортами або помилками в самому тесті (Req 1.4).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["1.5", "1.6", "1.7", "3.1", "5.1"] },
    { "id": 4, "tasks": ["3.2", "3.3", "3.4", "3.5", "5.2", "5.3", "5.4", "5.5", "5.6"] },
    { "id": 5, "tasks": ["3.6", "7.1", "7.2", "7.4", "7.6"] },
    { "id": 6, "tasks": ["5.7", "7.3", "7.5"] },
    { "id": 7, "tasks": ["7.7", "7.8", "7.9"] },
    { "id": 8, "tasks": ["7.10"] },
    { "id": 9, "tasks": ["7.11"] },
    { "id": 10, "tasks": ["7.12"] },
    { "id": 11, "tasks": ["9.1", "9.3"] },
    { "id": 12, "tasks": ["9.2"] },
    { "id": 13, "tasks": ["9.4"] },
    { "id": 14, "tasks": ["9.5"] }
  ]
}
```
