# Requirements Document

## Introduction

Цей spec описує ревізію та зачистку коду monorepo `pick-my-handle` (`packages/core`, `apps/agent`, `apps/web`): пошук і виправлення помилок, усунення неправильно зроблених місць, дрібні оптимізації та уніфікація форматування. Робота не змінює зовнішню поведінку продукту: протоколи WebSocket, формати файлів у `.pmh/`, публічні експорти `@pmh/core`, UI-потоки та логіка рішень пайплайну залишаються сумісними.

### Результати первинного огляду (стан на момент написання)

Базова лінія, відносно якої вимірюється результат:

- `pnpm -r typecheck` проходить без помилок у всіх трьох пакетах.
- Тести проходять: `packages/core` (47), `apps/agent` (517 у 90 файлах, включно з інтеграційними тестами реального Chrome), `apps/web` (440 у 54 файлах).
- У `package.json` кореня та пакетів є скрипт `lint` лише в кореневому `pnpm -r lint`, але жоден пакет не визначає скрипт `lint`. Конфігурації ESLint, Prettier чи `.editorconfig` у репозиторії немає.
- `tsc` із `--noUnusedLocals --noUnusedParameters` повідомляє про мертвий код:
  - `apps/web/src/pages/SearchPage.tsx`: невикористані імпорти `AvailabilityState` та `EXAMPLE_PROMPTS`.
  - `apps/agent/src/pipeline/orchestrator.ts`: невикористаний параметр `handle` у `urlForNode` (рядок 573), невикористана змінна `service` (1026), невикористаний параметр `node` у `createBrandAgent` (2032), невикористана змінна `target` (2257).
  - `apps/agent/src/sandbox/manager.bug.test.ts`: невикористана змінна `logSpy` (104).
- Дублювання допоміжних функцій: `sleep` оголошено окремо у `sandbox/chromeProcess.ts`, `sandbox/manager.ts`, `pipeline/decision/analysis.ts`; `delay` у `checker/aggregator.ts` і `drivers/mock.ts`; `errMsg` у `sandbox/manager.ts` та `pipeline/decision/analysis.ts`. Вираз `e instanceof Error ? e.message : String(e)` повторюється понад 20 разів у `server.ts`, `drivers/debug.ts`, `pipeline/decision/planner.ts`, `pipeline/decision/pipeline.ts`, `sandbox/browserSandbox.ts`, `sandbox/diagnosticStore.ts`.
- Масове ковтання помилок через `.catch(() => undefined)` (наприклад, `server.ts:402` для `driver.handle` без жодного логування, а також `browserSandbox.ts`, `manager.ts`, `screencast.ts`, `emailCode.ts`). Частина випадків виправдана (прибирання ресурсів), а `server.ts:402` ховає збої обробки команд.
- Дуже великі файли: `pipeline/orchestrator.ts` (2665 рядків), `sandbox/manager.ts` (1316), `sandbox/browserSandbox.ts` (1115), `pipeline/decision/pipeline.ts` (978).
- У `apps/web` кілька таймерів і слухачів створюються без гарантованого очищення (`ChatSidebar.tsx:70` викликає `setTimeout` без `clearTimeout`; `RegistryPage.tsx:120` зберігає таймер у ref, але потрібно перевірити очищення при розмонтуванні).
- `packages/core/package.json` та `apps/web/package.json` розходяться у версіях `vitest` (`^2.1.8` проти `^3.2.7`) і `fast-check` (`^3.23.1` проти `^3.23.2`).
- У `packages/core/src/catalog/services.ts` рядок рейтингу (`x: 96, instagram: 98, ...`) містить кілька записів в одному рядку, що відрізняється від решти файлу.

Перелік вище є відправною точкою: кожне місце слід підтвердити під час виконання і зафіксувати результат перегляду.

## Glossary

- **Monorepo**: репозиторій `pick-my-handle` із пакетами `packages/core`, `apps/agent`, `apps/web`.
- **Core_Package**: пакет `@pmh/core` у `packages/core`.
- **Agent_Package**: пакет `@pmh/agent` у `apps/agent`.
- **Web_Package**: пакет `@pmh/web` у `apps/web`.
- **Source_File**: файл `.ts`, `.tsx`, `.css` або `.mjs` у `src/` чи `scripts/` будь-якого пакета Monorepo.
- **Baseline**: результати `pnpm -r typecheck` та `pnpm -r test` до початку змін (усі перевірки проходять, 47 + 517 + 440 тестів).
- **Public_Contract**: сукупність зовнішньо видимої поведінки: публічні експорти `Core_Package`, типи повідомлень WebSocket між `Agent_Package` і `Web_Package`, формат файлів у `.pmh/`, змінні середовища з `.env.example`, поведінка CLI-скриптів `package.json`.
- **Dead_Code**: невикористані імпорти, локальні змінні, параметри, функції та експорти, які не читаються жодним Source_File чи тестом.
- **Shared_Helper**: допоміжна функція, оголошена в одному місці й імпортована всіма споживачами (наприклад, `sleep`, `errorMessage`).
- **Swallowed_Error**: помилка, перехоплена порожнім обробником (`catch {}` або `.catch(() => undefined)`) без логування чи повернення стану.
- **Findings_Report**: файл `.kiro/specs/code-cleanup-and-bugfix/findings.md`, що перелічує знайдені проблеми, їхній стан (виправлено, відкладено, відхилено) і причину.
- **Formatter_Config**: конфігурація форматування, що застосовується до всіх Source_File Monorepo.
- **Lint_Script**: скрипт `lint` у `package.json` пакета.

## Requirements

### Requirement 1

**User Story:** Як розробник, я хочу зберегти поточну поведінку продукту під час зачистки, щоб рефакторинг не зламав наявні сценарії.

#### Acceptance Criteria

1. WHEN будь-яка зміна із цього spec завершена, THE Monorepo SHALL проходити `pnpm -r typecheck` без помилок.
2. WHEN будь-яка зміна із цього spec завершена, THE Monorepo SHALL проходити `pnpm -r test` без падінь тестів, що проходили в Baseline.
3. THE Monorepo SHALL зберігати Public_Contract без змін протягом усіх змін із цього spec.
4. IF зміна вимагає редагування наявного тесту, THEN THE Monorepo SHALL зберігати перевірену цим тестом поведінку, а редагування обмежується форматуванням, імпортами або виправленням помилки в самому тесті.
5. WHEN виявлена помилка вимагає зміни Public_Contract, THE Findings_Report SHALL позначити її як «відкладено» з описом причини, і така зміна не виконується в межах цього spec.

### Requirement 2

**User Story:** Як розробник, я хочу мати задокументований перелік знайдених проблем, щоб бачити, що саме змінилося і що навмисно залишено.

#### Acceptance Criteria

1. THE Findings_Report SHALL містити для кожної проблеми: пакет і файл, категорію (баг, неправильне рішення, оптимізація, форматування, мертвий код), опис і стан (виправлено, відкладено, відхилено).
2. WHEN проблема виправлена, THE Findings_Report SHALL посилатися на файл і функцію, де внесено зміну.
3. WHEN проблему відкладено або відхилено, THE Findings_Report SHALL містити причину в одному реченні.
4. THE Findings_Report SHALL охоплювати Core_Package, Agent_Package і Web_Package.

### Requirement 3

**User Story:** Як розробник, я хочу прибрати мертвий код, щоб кодова база була меншою й зрозумілішою.

#### Acceptance Criteria

1. WHEN компілятор TypeScript запускається з прапорцями `--noUnusedLocals --noUnusedParameters` для Core_Package, Agent_Package чи Web_Package, THE Monorepo SHALL завершувати перевірку без помилок у Source_File, що не є тестами.
2. THE Agent_Package SHALL не містити невикористаного параметра `handle` у `Orchestrator.urlForNode`, невикористаної змінної `service` у `orchestrator.ts` біля рядка 1026, невикористаного параметра `node` у `createBrandAgent` та невикористаної змінної `target` біля рядка 2257, або ці місця SHALL бути обґрунтовано відмічені у Findings_Report як навмисні.
3. THE Web_Package SHALL не містити невикористаних імпортів `AvailabilityState` та `EXAMPLE_PROMPTS` у `SearchPage.tsx`.
4. WHEN невикористана змінна `logSpy` присутня в `manager.bug.test.ts`, THE Agent_Package SHALL видалити її або використати в перевірці без зміни результату тесту.
5. IF прапорці `noUnusedLocals` та `noUnusedParameters` додаються до `tsconfig.base.json`, THEN THE Monorepo SHALL проходити `pnpm -r typecheck` з цими прапорцями для всіх Source_File, включно з тестами.
6. WHEN експорт Source_File не імпортується жодним іншим Source_File чи тестом і не входить до Public_Contract, THE Monorepo SHALL видалити цей експорт або позначити його в Findings_Report як навмисний.

### Requirement 4

**User Story:** Як розробник, я хочу прибрати дублювання допоміжних функцій, щоб поведінка була однаковою в усіх модулях і її можна було змінювати в одному місці.

#### Acceptance Criteria

1. THE Agent_Package SHALL мати один Shared_Helper `sleep(ms)` і один Shared_Helper `delay(ms)` або єдиний замінник для обох, імпортований у `sandbox/chromeProcess.ts`, `sandbox/manager.ts`, `pipeline/decision/analysis.ts`, `checker/aggregator.ts` та `drivers/mock.ts`.
2. THE Agent_Package SHALL мати один Shared_Helper `errorMessage(e: unknown): string`, що повертає `e.message` для екземплярів `Error` і `String(e)` для решти значень.
3. WHEN код в Agent_Package перетворює `unknown`-помилку на рядок за шаблоном `e instanceof Error ? e.message : String(e)`, THE Agent_Package SHALL викликати `errorMessage`.
4. FOR ALL значень `e` типу `unknown`, `errorMessage(e)` SHALL повертати значення, що дорівнює результату попереднього виразу `e instanceof Error ? e.message : String(e)` (збереження поведінки).
5. WHERE тест підміняє `sleep` через опції (наприклад, `opts.sleep` у `emailCode.ts`), THE Agent_Package SHALL зберігати цю точку ін'єкції.
6. THE Agent_Package SHALL зберігати локальні `log` та `warn`-обгортки з префіксом `[sandbox]` без зміни формату виводу.

### Requirement 5

**User Story:** Як розробник, я хочу, щоб збої не зникали непомітно, щоб проблеми можна було діагностувати.

#### Acceptance Criteria

1. WHEN `driver.handle(msg, send)` у `server.ts` (гілка загальної обробки команд, біля рядка 402) завершується відхиленням, THE Agent_Package SHALL відправити UI подію `error` з `taskId` команди (або `'unknown'`, якщо команда не має `taskId`) і `reason`, отриманим через `errorMessage`.
2. THE Agent_Package SHALL розділити кожен Swallowed_Error у Source_File на дві групи: виправдане прибирання ресурсів (закриття сторінки, видалення тимчасового файлу, звільнення замка) і неприпустиме приховування збою, та зафіксувати розділення у Findings_Report.
3. IF Swallowed_Error належить до групи «неприпустиме приховування збою», THEN THE Agent_Package SHALL записати помилку через наявний механізм логування модуля (`log`/`warn` або trace) із назвою операції.
4. WHERE Swallowed_Error належить до групи «виправдане прибирання ресурсів», THE Agent_Package SHALL залишити поведінку без змін і додати коротке пояснення в коментарі, якщо причина неочевидна.
5. WHEN `parseCommand` у `server.ts` отримує некоректний JSON або невідомий тип команди, THE Agent_Package SHALL ігнорувати повідомлення, не завершуючи з'єднання, як і до змін. (`parseCommand` відсіює лише невалідну форму: невалідний JSON, не-об'єкт, відсутній або нерядковий `type`; невідомий рядковий `type` ігнорується обробником повідомлень.)

### Requirement 6

**User Story:** Як розробник, я хочу переглянути життєвий цикл таймерів, слухачів і ресурсів, щоб уникнути витоків і виконання коду після розмонтування.

#### Acceptance Criteria

1. WHEN компонент `ChatSidebar` розмонтовується або `open` змінюється до спрацювання таймера фокусу (240 мс), THE Web_Package SHALL скасувати цей таймер.
2. WHEN компонент `RegistryPage` розмонтовується, THE Web_Package SHALL скасувати таймер `shutTimer`.
3. WHEN компонент `AgentProvider` розмонтовується, THE Web_Package SHALL скасувати таймер повторного підключення й закрити сокет, і не планувати нових спроб підключення після цього.
4. WHEN `SandboxView` або `LaunchPage` розмонтовується, THE Web_Package SHALL зупинити відповідні інтервали повторних спроб.
5. WHEN `socket.on('close')` спрацьовує для з'єднання в `server.ts`, THE Agent_Package SHALL зупинити всі watchdog-и, скинути карту `views` і звільнити screencast-и цього з'єднання.
6. THE Web_Package SHALL мати для кожного змінюваного в 1–4 таймера принаймні один тест, що перевіряє очищення при розмонтуванні, або запис у Findings_Report, що очищення вже гарантовано.

### Requirement 7

**User Story:** Як розробник, я хочу провести цілеспрямований пошук помилок у найскладніших модулях, щоб виправити приховані дефекти.

#### Acceptance Criteria

1. THE Findings_Report SHALL містити результат перегляду кожного з модулів: `pipeline/orchestrator.ts`, `pipeline/decision/pipeline.ts`, `pipeline/emailCode.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/screencast.ts`, `server.ts`, `checker/*`, `suggest/*`, `packages/core/src/*`.
2. WHEN під час перегляду знайдено помилку без зміни Public_Contract, THE Monorepo SHALL виправити її і додати регресійний тест, що падає на старому коді й проходить на новому.
3. WHEN під час перегляду знайдено потенційну помилку, яку неможливо відтворити тестом, THE Findings_Report SHALL описати сценарій і ризик.
4. THE Core_Package SHALL перевірити, що кожний запис каталогу сервісів у `catalog/services.ts` має відповідний запис у таблиці рейтингу та навпаки, і виправити розбіжності.
5. WHEN дані каталогу читаються з `packages/core/src/catalog/services.ts`, THE Core_Package SHALL повертати унікальні `id` сервісів.
6. IF у `.env.example` є змінна, яку жоден Source_File не читає, або Source_File читає змінну, відсутню в `.env.example`, THEN THE Findings_Report SHALL перелічити розбіжність, а `.env.example` SHALL бути оновлено, щоб відповідати коду.

### Requirement 8

**User Story:** Як розробник, я хочу розбити надмірно великі файли без зміни поведінки, щоб код було легше читати й тестувати.

#### Acceptance Criteria

1. WHERE файл перевищує 1000 рядків (`orchestrator.ts`, `manager.ts`, `browserSandbox.ts`), THE Agent_Package SHALL винести щонайменше одну самодостатню групу чистих функцій чи типів у окремий модуль у тій самій директорії.
2. WHEN модуль винесено з великого файлу, THE Agent_Package SHALL зберегти публічні імпорти цього файлу, повторно експортувавши винесені символи, якщо на них посилаються інші файли чи тести.
3. THE Agent_Package SHALL не змінювати сигнатури публічних методів `Orchestrator`, `SandboxManager` та `BrowserSandbox` під час винесення.
4. WHEN модуль винесено, THE Agent_Package SHALL проходити всі тести з Baseline без змін їхніх очікувань.
5. IF винесення групи функцій потребує зміни порядку ініціалізації або спільного змінюваного стану, THEN THE Findings_Report SHALL позначити цю групу як «відкладено».

### Requirement 9

**User Story:** Як розробник, я хочу єдине форматування й працюючий `lint`, щоб стиль коду був послідовним, а кореневий `pnpm lint` не був порожнім.

#### Acceptance Criteria

1. THE Monorepo SHALL мати Formatter_Config у корені (Prettier та `.editorconfig`), що відповідає наявному стилю: одинарні лапки, крапки з комою, ширина рядка не менше 100 символів, кінцеві коми.
2. THE Monorepo SHALL мати Lint_Script у кожному з Core_Package, Agent_Package і Web_Package, що виконує перевірку форматування без внесення змін.
3. THE Monorepo SHALL мати скрипт `format` у корені, що застосовує Formatter_Config до всіх Source_File.
4. WHEN `pnpm -r lint` запускається, THE Monorepo SHALL завершуватися кодом 0 після застосування форматування.
5. WHEN форматування застосовано, THE Monorepo SHALL проходити `pnpm -r typecheck` і `pnpm -r test` без змін результатів Baseline.
6. THE Monorepo SHALL виконати форматування окремою зміною від змістовних виправлень, щоб diff змістовних змін був придатний до перегляду.
7. THE Core_Package SHALL привести форматування рядка рейтингу в `catalog/services.ts` (кілька записів в одному рядку) до єдиного вигляду з рештою файлу.
8. WHERE каталог `.pmh/` містить дані виконання, THE Monorepo SHALL виключити його з форматування та перевірки lint.

### Requirement 10

**User Story:** Як розробник, я хочу узгодити залежності й конфігурацію, щоб пакети збиралися й тестувалися однаково.

#### Acceptance Criteria

1. THE Monorepo SHALL використовувати одну версію `vitest` і одну версію `fast-check` у Core_Package, Agent_Package та Web_Package, або Findings_Report SHALL пояснити, чому розбіжність необхідна.
2. WHEN версії узгоджуються, THE Monorepo SHALL оновити `pnpm-lock.yaml` і проходити `pnpm -r test` без падінь.
3. THE Monorepo SHALL не додавати нових залежностей виконання (`dependencies`) у межах цього spec; нові `devDependencies` дозволені лише для форматування й lint.
4. THE Monorepo SHALL мати `.gitignore`, що охоплює `dist/`, `*.tsbuildinfo` та `.pmh/`, і жоден із цих шляхів SHALL бути відстежуваним у git.
5. IF `apps/web/tsconfig.tsbuildinfo` присутній у робочому дереві, THEN THE Monorepo SHALL не відстежувати його у git.

### Requirement 11

**User Story:** Як розробник, я хочу невеликі безпечні оптимізації, щоб прибрати зайву роботу без ризику для поведінки.

#### Acceptance Criteria

1. WHEN Source_File повторно обчислює однакове значення в гарячому шляху (цикл обробки повідомлень, кадри screencast, рендер списків у Web_Package), THE Monorepo SHALL винести обчислення за межі повторення, якщо результат не залежить від ітерації.
2. WHEN React-компонент у Web_Package створює нові функції чи об'єкти на кожному рендері й передає їх у мемоїзовані дочірні компоненти чи залежності хуків, THE Web_Package SHALL стабілізувати їх через `useCallback` або `useMemo`.
3. THE Findings_Report SHALL для кожної оптимізації вказувати, яку саме зайву роботу усунуто.
4. IF оптимізація змінює порядок побічних ефектів або видимий результат, THEN THE Findings_Report SHALL позначити її як «відхилено».
5. THE Web_Package SHALL проходити `pnpm --filter @pmh/web budget` без перевищення порогів `budget-baseline.json`, якщо ця перевірка проходила в Baseline.

### Requirement 12

**User Story:** Як розробник, я хочу перевіряти зачистку автоматично, щоб регресії не повернулися.

#### Acceptance Criteria

1. THE Agent_Package SHALL мати тести для `errorMessage` і Shared_Helper затримки, що перевіряють поведінку на значеннях `Error`, рядках, числах, `null`, `undefined` та об'єктах.
2. THE Agent_Package SHALL мати тест, що перевіряє відправку події `error` у відповідь на відхилення `driver.handle` для загальної гілки команд у `server.ts`.
3. THE Monorepo SHALL мати тест у Core_Package, що перевіряє узгодженість каталогу сервісів і таблиці рейтингу та унікальність `id`.
4. FOR ALL значень `e` типу `unknown`, `errorMessage(e)` SHALL повертати значення типу `string` (інваріант типу).
5. WHEN завершується весь spec, THE Monorepo SHALL проходити `pnpm -r typecheck`, `pnpm -r lint` та `pnpm -r test` за один запуск.
