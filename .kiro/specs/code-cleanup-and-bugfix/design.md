# Документ дизайну

## Overview

Це рефакторинг без зміни зовнішньої поведінки трьох пакетів monorepo `pick-my-handle`: `packages/core` (`@pmh/core`), `apps/agent` (`@pmh/agent`), `apps/web` (`@pmh/web`). Мета — усунути дублювання допоміжних функцій, приховані збої, мертвий код, надмірно великі файли та неузгоджене форматування/залежності, зафіксувавши кожне рішення у `findings.md`.

Дизайн не вводить нових фіч і не змінює `Public_Contract`: типи повідомлень WebSocket між `Agent_Package` і `Web_Package`, формат файлів `.pmh/`, публічні експорти `@pmh/core`, поведінку CLI-скриптів. Усі зміни — це або (а) виділення нового спільного коду без зміни викликів, (б) додавання логування там, де раніше помилка мовчки ковталась, (в) розбиття файлу на модулі з повторним експортом, (г) конфігураційні файли форматування/lint, (д) вирівнювання версій залежностей.

Робота виконується інкрементально й перевіряється на кожному кроці проти Baseline (`pnpm -r typecheck`, `pnpm -r test`): 47 тестів у `packages/core`, 517 у `apps/agent`, 440 у `apps/web`.

## Architecture

### Загальний підхід

Зміни групуються у п'ять незалежних шарів, які виконуються в такому порядку (кожен наступний шар не ламає перевірки попереднього):

1. **Shared_Helper-шар** (Req 4, 12.1) — нові модулі `sleep`/`delay`/`errorMessage` в `apps/agent/src/`, заміна всіх локальних копій на імпорт.
2. **Обробка помилок** (Req 5) — класифікація `Swallowed_Error`, додавання логування у «неприпустимих» випадках, подія `error` для `driver.handle` у загальній гілці `server.ts`.
3. **Життєвий цикл ресурсів у Web** (Req 6) — очищення таймерів/інтервалів при розмонтуванні React-компонентів, перевірка `socket.on('close')` у `server.ts` (вже існує — підтвердження + тест).
4. **Структурний рефакторинг** (Req 8, 3, 7) — винесення чистих функцій/типів із великих файлів у окремі модулі з повторним експортом; видалення мертвого коду; цілеспрямований перегляд складних модулів.
5. **Форматування, lint, залежності** (Req 9, 10) — окрема, суто механічна зміна наприкінці, щоб не змішувати її зі змістовними правками.

Кожен шар завершується прогоном `pnpm -r typecheck && pnpm -r test` і записом у `findings.md`.

### Чому саме такий порядок

- Shared helpers створюються першими, бо обробка помилок (шар 2) і структурний рефакторинг (шар 4) будуть на них посилатися.
- Форматування виконується останнім окремим кроком (Req 9.6), щоб diff кожного змістовного шару залишався читабельним і не змішувався з перестановкою пробілів.
- Розбиття великих файлів (шар 4) виконується після виправлення помилок (шар 2–3) у цих самих файлах, щоб не редагувати код, який ще буде пересунуто в інший модуль.

```mermaid
flowchart TD
    A[1. Shared helpers: sleep, delay, errorMessage] --> B[2. Обробка помилок: server.ts, Swallowed_Error]
    B --> C[3. Життєвий цикл таймерів/ресурсів у web]
    C --> D[4. Структурний рефакторинг: винесення модулів, мертвий код, цілеспрямований перегляд]
    D --> E[5. Форматування, lint, узгодження залежностей]
    E --> F[findings.md фіналізація]
```

## Components and Interfaces

### 1. `apps/agent/src/shared/errors.ts` (новий файл)

Єдине джерело перетворення `unknown` у рядок помилки.

```ts
/** e.message for Error instances, String(e) otherwise. Preserves the existing
 *  `e instanceof Error ? e.message : String(e)` behavior used across the agent. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
```

Споживачі (заміна локальних `errMsg` / інлайн-виразу): `server.ts`, `drivers/debug.ts`, `pipeline/decision/planner.ts`, `pipeline/decision/pipeline.ts`, `pipeline/decision/analysis.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/diagnosticStore.ts` та решта місць із шаблоном `e instanceof Error ? e.message : String(e)`, знайдених під час виконання.

### 2. `apps/agent/src/shared/timing.ts` (новий файл)

```ts
/** Resolves after `ms` milliseconds. Single implementation shared by
 *  sandbox process control, pipeline retries, and checker polling. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Alias kept for call sites that historically used `delay`; identical behavior. */
export const delay = sleep;
```

Споживачі: `sandbox/chromeProcess.ts`, `sandbox/manager.ts`, `pipeline/decision/analysis.ts` (обидва `sleep` і `errMsg` там замінюються на імпорт із `shared/`), `checker/aggregator.ts`, `drivers/mock.ts`.

Точка ін'єкції `opts.sleep` у `pipeline/emailCode.ts` залишається без змін (Req 4.5) — це параметр з умовним дефолтом, а не дублювання реалізації; дефолт може посилатися на `shared/timing.ts#sleep` замість власного інлайн-визначення.

Тестові файли (`*.test.ts`), які визначають власний локальний `sleep` для тестової синхронізації (`launch.integration.test.ts`, `origin.integration.test.ts`, `authProbe.prop.test.ts`, `sandbox.integration.test.ts`), **не** зобов'язані переходити на спільний хелпер — вимога 4.1 стосується коду застосунку, а не тестових утиліт; за потреби такі місця фіксуються у `findings.md` як «залишено навмисно» лише якщо виникне сумнів під час виконання.

### 3. Обробка помилок у `server.ts`

Поточний код (біля рядка 402):

```ts
if (msg.type === 'pipelineSync' || ... ) {
  void driver.handle(msg, send).catch(() => undefined);
  return;
}
```

Інші гілки (рядки 170, 179, 429) уже відправляють `{ type: 'error', taskId, reason }`. Дизайн вирівнює гілку 402 до того самого шаблону:

```ts
if (msg.type === 'pipelineSync' || ... ) {
  void driver.handle(msg, send).catch((err: unknown) => {
    const taskId = 'taskId' in msg ? (msg as { taskId: string }).taskId : 'unknown';
    send({ type: 'error', taskId, reason: errorMessage(err) });
  });
  return;
}
```

Це єдина поведінкова зміна в `server.ts`: раніше відхилення `driver.handle` для `pipelineSync`/`pipelineControl`/`pipelineReorder`/`pipelineStartNode` мовчало, тепер UI отримає подію `error` — без зміни формату повідомлень (`Public_Contract` зберігається, бо тип `error` вже існує і використовується іншими гілками).

`parseCommand` (Req 5.5) не змінюється: некоректний JSON чи невалідна форма команди (немає рядкового `type`) й надалі повертають `null`, і `socket.on('message')` просто завершує обробку (`return`), з'єднання не рветься. Невідомий рядковий `type` `parseCommand` не відхиляє; його ігнорує `switch` в обробнику повідомлень, також без розриву з'єднання.

### 4. Класифікація `Swallowed_Error`

Під час виконання кожен `.catch(() => undefined)` / порожній `catch {}` у Source_File класифікується на:

- **Прибирання ресурсів** (закриття сторінки/контексту Playwright, видалення тимчасового файлу, звільнення `ProfileLock`, закриття WebSocket при dispose) — залишається без змін; якщо причина неочевидна з контексту, додається короткий коментар.
- **Неприпустиме приховування збою** — замінюється на виклик наявного `log`/`warn`/trace-механізму модуля з назвою операції, без зміни типу повернення чи подальшого потоку керування.

Результат класифікації (файл, рядок, група, дія) фіксується у `findings.md`, а не в самому дизайні — конкретні рядки залежать від стану коду на момент виконання.

### 5. Винесення модулів з великих файлів

Для кожного файлу, що перевищує 1000 рядків, виносимо автономний блок чистих функцій/типів, який уже відокремлений від класу в поточному коді (підтверджено читанням файлів):

| Файл (рядків) | Блок, що виноситься | Новий модуль |
|---|---|---|
| `pipeline/orchestrator.ts` (2665) | Чисті функції рядків 1–474: `resolveEmailGoal`, `toAddress`, `resolveAccountEmail`, `isAccountCreationPage`, `planCorrection`, `isAccountMissingText`, `decideAccountCreation`, `mailFailureText`, `mapOutcomeToNodeUpdate`, `decideAccountUsable`, `checkAccountUsable`, типи `NodeUpdate`, `UsableResult`, константи `DEFAULT_WORKSPACE`, `MAX_CORRECTION_ATTEMPTS`, `ACCOUNT_QUESTION_TIMEOUT_MS`, `MAX_MAILBOX_ROUNDS` | `pipeline/orchestratorRules.ts` |
| `sandbox/manager.ts` (1316) | Чисті функції/типи до класу `SandboxManager` (рядок 406): `readChromeProcess`, `killOrphanChrome`, `clearStaleProfileLocks`, `buildBrowserEnv`, `startXvfb`, `defaultEgressFetch`, типи `SandboxManagerOptions`, `EgressTrigger`, `SessionOpenKind`, `SandboxSessionEvent`, `DisplayMode`, `DisplaySelection`, константи `LAUNCH_TIMEOUT_MS`, `EGRESS_UNKNOWN_MESSAGE`, `RESTORE_WARNING` | `sandbox/managerEnvironment.ts` |
| `sandbox/browserSandbox.ts` (1115) | Чисті функції/типи до класу `BrowserSandbox` (рядок 140): `parseStorageState`, `uploadAvatarFile`, `newSessionId`, `isValidGotoUrl`, типи `NavResult`, `Interactable`, `InteractableSnapshot`, `FormActionCmd` | `sandbox/browserSandboxTypes.ts` |

Правила винесення (застосовуються до всіх трьох):

- Оригінальний файл повторно експортує всі символи, на які посилаються інші файли чи тести (`export * from './orchestratorRules.js'` тощо), щоб існуючі `import { X } from './orchestrator.js'` не ламались (Req 8.2).
- Публічні сигнатури `Orchestrator`, `SandboxManager`, `BrowserSandbox` не змінюються (Req 8.3).
- Якщо під час спроби винесення виявиться, що блок читає чи пише спільний модульний стан (наприклад, module-level `let`), який важко розділити без зміни порядку ініціалізації, — така група позначається в `findings.md` як «відкладено» (Req 8.5), а файл залишається в поточному вигляді.
- `pipeline/decision/pipeline.ts` (978 рядків) не перевищує порогу 1000 рядків із Req 8.1, тому формально не підлягає обов'язковому розбиттю; якщо під час перегляду (Req 7.1) там знайдеться природний блок для винесення, це буде додатковим, необов'язковим покращенням, зафіксованим у `findings.md`.

### 6. Мертвий код (Req 3)

Конкретні місця з Baseline-огляду:

- `pipeline/orchestrator.ts`: невикористаний параметр `handle` у `urlForNode` → префікс `_handle` або видалення параметра, якщо викликається без нього; невикористана змінна `service` (~1026) → видалення; невикористаний параметр `node` у `createBrandAgent` → префікс `_node`; невикористана змінна `target` (~2257) → видалення або використання.
- `apps/web/src/pages/SearchPage.tsx`: видалення невикористаних імпортів `AvailabilityState`, `EXAMPLE_PROMPTS`.
- `apps/agent/src/sandbox/manager.bug.test.ts`: `logSpy` (~104) — або використовується в `expect`, або видаляється.
- Для `--noUnusedLocals --noUnusedParameters`, доданих до `tsconfig.base.json` (Req 3.5), перевіряється прохід `pnpm -r typecheck` включно з тестовими файлами; будь-які додаткові знахідки виправляються аналогічно або фіксуються як навмисні (наприклад, параметри інтерфейсу, що зберігаються для сумісності сигнатури).
- Невикористані експорти (Req 3.6) шукаються через перехресний grep усіх `export` символів проти імпортів у кожному пакеті; видаляються, якщо не входять у `Public_Contract` і не використовуються тестами.

### 7. Життєвий цикл таймерів у `apps/web`

| Компонент | Поточний стан | Зміна |
|---|---|---|
| `ChatSidebar.tsx` (рядок ~70) | `setTimeout(() => inputRef.current?.focus(), 240)` всередині `useEffect`, що залежить від `open`, без `clearTimeout` | Зберегти id таймера в змінну ефекту й повертати cleanup-функцію, що викликає `clearTimeout` |
| `RegistryPage.tsx` (рядок ~120) | `shutTimer` зберігається в `useRef`, є окремий cleanup-ефект (рядок 104–108), що чистить `shutTimer.current` при розмонтуванні | Підтвердити, що очищення вже коректне; додати/перевірити unit-тест. Якщо поведінка вже гарантована — зафіксувати в `findings.md` без зміни коду (Req 6.6) |
| `AgentProvider.tsx` | `retry` (`setTimeout`) очищується в cleanup `useEffect` (рядок 77), `closedByUs` прапор запобігає новій спробі після unmount | Підтвердити коректність; додати тест, що після unmount не виникає нового `connect()` |
| `SandboxView.tsx` | `retry` (`setInterval`) очищується в cleanup (рядок 356–358) | Підтвердити коректність, тест на очищення при розмонтуванні |
| `LaunchPage.tsx` | `t` (`setInterval`) очищується в cleanup (рядок 126) | Підтвердити коректність, тест на очищення при розмонтуванні |

Для `ChatSidebar.tsx` — це єдине реальне виправлення (відсутній `clearTimeout`); решта компонентів вже мають механізм очищення в коді, і робота тут — це верифікація тестом плюс запис у `findings.md`, а не правка логіки (відповідає Req 6.6: «тест або запис, що очищення вже гарантовано»).

`server.ts` `socket.on('close')` (рядок 151–157) вже зупиняє всі `watchdogs`, очищує `views` і викликає `screencasts.dispose()` — це підтверджується тестом, а не змінюється (Req 6.5 вже виконано в поточному коді).

### 8. Цілеспрямований перегляд модулів (Req 7)

Кожен з модулів `pipeline/orchestrator.ts`, `pipeline/decision/pipeline.ts`, `pipeline/emailCode.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/screencast.ts`, `server.ts`, `checker/*`, `suggest/*`, `packages/core/src/*` отримує запис у `findings.md` із результатом перегляду, навіть якщо не знайдено дефектів. Будь-яка знайдена і відтворювана помилка виправляється разом із регресійним тестом (падає на старому коді, проходить на новому) — конкретний перелік таких дефектів неможливо визначити до виконання; дизайн фіксує процес, а не наперед визначені баги.

Два відомі з Baseline пункти, що стосуються `packages/core`:

- **Узгодженість каталогу й рейтингу** (Req 7.4): `SERVICE_CATALOG` (36 записів) і `POPULARITY` (36 ключів) наразі збігаються за кількістю; перевірка формалізується тестом, що звіряє множину `id` з `SERVICE_CATALOG` проти множини ключів `POPULARITY` у обидва боки.
- **Унікальність `id`** (Req 7.5): перевіряється тестом, що `SERVICE_CATALOG.map(s => s.id)` не містить дублікатів.

### 9. `.env.example` vs код (Req 7.6)

Під час виконання звіряється список змінних, які читає код (`process.env.*` у `apps/agent/src`, `import.meta.env.*` у `apps/web/src`), проти `.env.example`. Розбіжності документуються в `findings.md`; `.env.example` оновлюється лише додаванням відсутніх змінних або коментарів — без зміни дефолтних значень існуючих змінних (`Public_Contract`, Req 1.3).

### 10. Форматування та lint (Req 9)

Нові конфігураційні файли в корені:

- **`.prettierrc.json`** — одинарні лапки (`singleQuote: true`), крапки з комою (`semi: true`), `printWidth: 100`, кінцеві коми (`trailingComma: "all"`).
- **`.prettierignore`** — виключає `.pmh/`, `dist/`, `node_modules/`, `*.tsbuildinfo`, `pnpm-lock.yaml`.
- **`.editorconfig`** — `indent_style = space`, `indent_size = 2`, `end_of_line = lf`, `charset = utf-8`, `insert_final_newline = true`, `trim_trailing_whitespace = true`.

Кожен пакет (`packages/core`, `apps/agent`, `apps/web`) отримує скрипт `lint` у своєму `package.json`:

```json
"lint": "prettier --check ."
```

а корінь отримує `format`:

```json
"format": "prettier --write ."
```

`pnpm -r lint` після застосування `pnpm format` у корені завершується кодом 0 (Req 9.4). Форматування застосовується окремим комітом/кроком після всіх змістовних правок (Req 9.6), щоб diff форматування (переважно пробіли й лапки) не змішувався зі змінами поведінки.

Рядок `POPULARITY`-таблиці каталогу (`x: 96, instagram: 98, ...` в один рядок, Req 9.7) приводиться до одного запису на рядок через Prettier (`printWidth: 100` для масиву об'єктних пар природно розкладе довгий рядок, якщо Prettier вважатиме його занадто довгим; якщо ні — рядок переноситься вручну до одного ключа на рядок, що відповідає решті файлу).

### 11. Узгодження залежностей (Req 10)

- `vitest`: вирівнюється до `^3.2.7` (версія `apps/web`) у `packages/core` і `apps/agent`, оскільки це найновіша з трьох і вже перевірена в CI `apps/web`.
- `fast-check`: вирівнюється до `^3.23.2` (версія `apps/web`) у `packages/core` і `apps/agent`.
- Якщо під час оновлення `vitest` до `^3.x` у `packages/core` чи `apps/agent` виявиться поведінкова несумісність (наприклад, зміна API конфігурації, що ламає `vitest.config.ts`), розбіжність версій зберігається, а причина фіксується в `findings.md` (дозволено вимогою 10.1).
- Жодна залежність виконання (`dependencies`) не додається; дозволені лише нові `devDependencies` для Prettier (`prettier`).
- `pnpm-lock.yaml` оновлюється разом зі змінами версій.
- `.gitignore` вже покриває `dist/`, `*.tsbuildinfo`, `.pmh/` (підтверджено читанням файлу); якщо `apps/web/tsconfig.tsbuildinfo` чи інший шлях під ці шаблони виявиться відстежуваним у git (`git ls-files`), він вилучається з індексу (`git rm --cached`).

## Data Models

Ця зміна не вводить нових доменних сутностей. Єдині нові «моделі» — сигнатури спільних хелперів:

```ts
// apps/agent/src/shared/errors.ts
function errorMessage(e: unknown): string

// apps/agent/src/shared/timing.ts
function sleep(ms: number): Promise<void>
const delay: typeof sleep
```

`findings.md` має стабільну табличну структуру (не TypeScript-тип, але формалізована як Markdown-таблиця для машинної й людської перевірки):

```markdown
| Пакет | Файл | Категорія | Опис | Стан | Причина/посилання |
|---|---|---|---|---|---|
| agent | sandbox/manager.ts | дублювання | sleep/errMsg винесено в shared/ | виправлено | shared/timing.ts#sleep, shared/errors.ts#errorMessage |
| agent | server.ts:402 | баг | driver.handle без error-події | виправлено | server.ts — гілка pipelineSync/.../pipelineStartNode |
```

Категорії обмежені значеннями з Req 2.1: `баг`, `неправильне рішення`, `оптимізація`, `форматування`, `мертвий код`. Стан обмежений значеннями: `виправлено`, `відкладено`, `відхилено`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Більшість вимог цього spec описують структурні, процесні або конфігураційні факти (склад `findings.md`, наявність скрипта `lint`, узгодження версій залежностей, межі файлів для винесення модулів) і не мають форми «для всіх вхідних даних X виконується властивість P(X)» — вони перевіряються оглядом, компілятором чи Baseline-тестами, а не property-based тестами (детальний розбір — у прероботі вище). Після прероботки й усунення редундантності (властивість «результат завжди `string`» поглинається точнішою властивістю еквівалентності поведінки; тест відправки `error`-події за вимогою 12.2 — це той самий тест, що й Property 2; перевірка каталогу/рейтингу за 7.4/7.5/12.3 — це інваріант одного фіксованого набору даних, а не властивість над варійованим входом, тому реалізується прикладом-тестом, а не PBT) залишаються дві властивості, придатні для property-based тестування чистого коду Agent_Package.

### Property 1: `errorMessage` еквівалентна наявному шаблону перетворення помилки

Для будь-якого значення `e` типу `unknown` (екземпляри `Error` та їх підкласи, довільні рядки, числа, булеві значення, `null`, `undefined`, звичайні об'єкти, масиви), `errorMessage(e)` SHALL повертати те саме значення, що й вираз `e instanceof Error ? e.message : String(e)`.

**Validates: Requirements 4.4, 12.1, 12.4**

### Property 2: Відмова `driver.handle` у будь-якій гілці `server.ts` завжди породжує подію `error` з коректним `taskId`

Для будь-якого вхідного повідомлення `UiToAgent`, що проходить через одну з гілок `socket.on('message')`, які викликають `driver.handle(msg, send)` (включно з гілкою `pipelineSync`/`pipelineControl`/`pipelineReorder`/`pipelineStartNode`), і для будь-якої причини відмови `err: unknown`, якщо `driver.handle` повертає проміс, що відхиляється з `err`, THEN `send` SHALL бути викликаний рівно один раз із повідомленням `{ type: 'error', taskId, reason }`, де `taskId` дорівнює `msg.taskId`, якщо це поле присутнє в `msg`, інакше `'unknown'`, а `reason` дорівнює `errorMessage(err)`.

**Validates: Requirements 5.1, 12.2**

### Property 3: `parseCommand` ніколи не кидає виняток і повертає `null` для невалідного JSON, обрізаного JSON, JSON-примітивів/масивів, об'єктів без `type` або з нерядковим `type`, та нерядкового входу

Для будь-якого входу, що є невалідним або обрізаним JSON, валідним JSON-примітивом (число, рядок, булеве значення, `null`) чи масивом, об'єктом без поля `type` або з нерядковим `type`, а також для нерядкового входу, `parseCommand(data)` SHALL повертати `null` і не SHALL кидати виняток. Невідомий рядковий `type` не входить до цієї властивості: `parseCommand` перевіряє лише форму (`type` є рядком), а невідомі типи ігнорує `switch` в обробнику повідомлень.

**Validates: Requirements 5.5**

## Error Handling

- **Втрачені збої в `server.ts`** (Property 2): кожна гілка, що викликає `driver.handle` чи `handleBrandTask`, обгортає виклик у `.catch`, який формує `{ type: 'error', taskId, reason: errorMessage(err) }`; жодна гілка не залишає `.catch(() => undefined)` для шляхів, що відповідають користувацькій команді (на відміну від dispose-шляхів при закритті з'єднання, де мовчазне ігнорування виправдане, бо немає кому відповідати).
- **Некоректний вхід WebSocket** (Property 3): `parseCommand` обгортає `JSON.parse` у `try/catch` і повертає `null` при будь-якій помилці розбору чи валідації форми; `socket.on('message')` при `null` просто повертає керування без будь-якої відповіді й без закриття з'єднання.
- **`Swallowed_Error` у sandbox/pipeline-коді**: для груп «неприпустиме приховування збою» (визначених під час виконання) помилка SHALL логуватися через існуючий `log`/`warn`/trace-механізм модуля перед поверненням керування; формат і рівень логування не змінюються, лише додається виклик для раніше порожніх catch-блоків.
- **Збереження дефолтної поведінки при помилках форматування/типів `.env.example`**: розбіжності між кодом і `.env.example` не кидають виняток під час рантайму — вони лише документуються і виправляються в самому `.env.example`.

## Testing Strategy

### Підхід

Поєднання unit-тестів (конкретні приклади, межові випадки, інтеграційні сценарії) і property-based тестів (універсальні властивості з розділу вище). Бібліотека PBT для `apps/agent`: **fast-check** (уже використовується в пакеті, версія вирівнюється до `^3.23.2` згідно з Req 10.1) — нова реалізація PBT із нуля не пишеться.

### Property-based тести

- **Property 1 (`errorMessage`)** — `apps/agent/src/shared/errors.prop.test.ts`. Генератори fast-check: `fc.oneof` з екземплярами `Error` (включно з підкласами `TypeError`, кастомна помилка з власним `message`), довільними рядками (`fc.string()`), числами (`fc.float()`, `fc.integer()`), булевими (`fc.boolean()`), `fc.constant(null)`, `fc.constant(undefined)`, довільними plain-об'єктами (`fc.object()`) і масивами (`fc.array(fc.anything())`). Мінімум 100 ітерацій (`numRuns: 100` чи вище — конфігурація fast-check за замовчуванням уже 100). Тег: **Feature: code-cleanup-and-bugfix, Property 1: errorMessage еквівалентна наявному шаблону перетворення помилки**.
- **Property 2 (подія `error` при відмові `driver.handle`)** — `apps/agent/src/server.prop.errorEvent.test.ts`. Мок `AgentDriver`, де `handle` повертає `Promise.reject(err)` для згенерованого `err` (той самий генератор `unknown`-помилок, що й у Property 1), і згенероване вхідне повідомлення одного з типів, що проходять через гілки `driver.handle` (`pipelineSync`, `pipelineControl`, інший тип команди з/без `taskId`). Перевіряється, що мокований `send` отримав рівно один виклик з `type: 'error'`, очікуваним `taskId` і `reason === errorMessage(err)`. Тег: **Feature: code-cleanup-and-bugfix, Property 2: Відмова driver.handle у будь-якій гілці server.ts завжди породжує подію error з коректним taskId**.
- **Property 3 (`parseCommand` стійкий до сміттєвого входу)** — `apps/agent/src/server.prop.parseCommand.test.ts`. Генератори: довільні рядки (`fc.string()`), синтаксично невалідний JSON (обрізані дужки), валідний JSON із `fc.oneof` варіантами — примітиви, масиви, об'єкти без `type` або з нерядковим `type`, а також нерядковий вхід. Перевіряється, що виклик не кидає виняток і результат — `null`. Об'єкти з невідомим рядковим `type` не генеруються: їх ігнорує обробник повідомлень, а не `parseCommand`. Тег: **Feature: code-cleanup-and-bugfix, Property 3: parseCommand ніколи не кидає виняток і повертає null для невалідного JSON, обрізаного JSON, JSON-примітивів/масивів, об'єктів без `type` або з нерядковим `type`, та нерядкового входу**.

### Unit- та інтеграційні тести

- **`shared/timing.ts`**: приклади для `sleep(0)`, `sleep(10)` (резолвиться після заданого часу, з фейковими таймерами `vi.useFakeTimers()`), перевірка, що `delay === sleep` (той самий посилання на функцію).
- **`pipeline/emailCode.ts`**: приклад, що підміна `opts.sleep` викликається замість дефолтної реалізації (Req 4.5) — існуючий тест `emailCode.test.ts` уже покриває це; підтверджується без зміни очікувань.
- **`sandbox/manager.ts` log/warn**: приклад, що викликаний `log('x')` виводить рядок з префіксом `[sandbox] x` (Req 4.6).
- **`server.ts` конкретні гілки**: для кожної гілки (`startBrandSetup`, `pipelineSync`-група, `suggestHandles`, загальна) — приклад на успішний і на відхилений шлях, що перевіряє конкретний формат вихідного повідомлення.
- **`packages/core/src/catalog/services.ts`**: приклад-тест, що звіряє множину `id` з `SERVICE_CATALOG` із множиною ключів `POPULARITY` (обидва боки) і перевіряє відсутність дублікатів `id` у `SERVICE_CATALOG` (Req 7.4, 7.5, 12.3) — фіксований набір даних, одна перевірка без рандомізації.
- **`apps/web` lifecycle-тести** (Req 6.1–6.4): для кожного з `ChatSidebar`, `RegistryPage`, `AgentProvider`, `SandboxView`, `LaunchPage` — приклад із `@testing-library/react` і фейковими таймерами: рендер → розмонтування до спрацювання таймера → перевірка, що відкладена дія (фокус, `setShut`, `connect`, `send`) не виконується після розмонтування.
- **`server.ts` `socket.on('close')`** (Req 6.5): приклад з кількома відкритими `openSandboxView` для різних `ServiceId`, потім `close` — перевірка, що всі watchdog зупинені, `views` порожній, `screencasts.dispose()` викликаний.
- **Регресійні тести для знахідок Req 7** (`pipeline/orchestrator.ts`, `pipeline/decision/pipeline.ts`, `sandbox/manager.ts`, `sandbox/browserSandbox.ts`, `sandbox/screencast.ts`, `checker/*`, `suggest/*`): для кожної підтвердженої й виправленої помилки — окремий unit-тест, що падає на попередній поведінці й проходить після виправлення; конкретний перелік формується під час виконання Req 7.1–7.3.
- **Винесені модулі** (`orchestratorRules.ts`, `managerEnvironment.ts`, `browserSandboxTypes.ts`): нові файли не отримують власних нових тестів — вони успадковують покриття від Baseline-тестів, що продовжують імпортувати символи зі старого шляху через повторний експорт; достатньо прогнати Baseline-набір без змін очікувань (Req 8.4).

### Конфігурація property-тестів

- Мінімум 100 ітерацій на кожен property test (значення за замовчуванням fast-check або явний `{ numRuns: 100 }`).
- Кожен property test містить коментар-тег у форматі `// Feature: code-cleanup-and-bugfix, Property N: <назва>` безпосередньо над викликом `fc.assert`.
- Кожна властивість реалізується ОДНИМ property-based тестом (без розбиття на кілька тестів для одної властивості).
