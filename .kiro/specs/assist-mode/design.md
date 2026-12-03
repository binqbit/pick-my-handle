# Assist Mode Design

## Overview

Функція `assist-mode` додає до PickMyHandle другий спосіб проходження реєстрації для Browser_Service — режим `assist`, у якому агент не керує сторінкою реєстрації. Замість цього Agent відкриває офіційну Signup_Url у Default_Browser користувача через системний Opener, а Web_UI показує Assist_Card з Prepared_Values, які користувач копіює у форму сам. Режим `agent` (Playwright веде сторінку) зберігається, але підсилюється чесними обмеженнями обсягу й частоти (Pacing_Policy), вибором System_Chrome і SwiftShader-fallback'ом.

Дизайн спирається на наявну архітектуру без зміни її основ:

- `@pmh/core` — `ServiceDescriptor` у `packages/core/src/catalog/services.ts` як єдине джерело правди про сервіси; `generatePassword`, `exportRegistry`/`importRegistry`, доменні типи.
- `apps/agent` — `PipelineOrchestrator` (`pipeline/orchestrator.ts`), `SessionRegistry` (`pipeline/sessionRegistry.ts`), `SandboxManager` (`sandbox/manager.ts`), Control_Channel у `server.ts` і драйвер `drivers/debug.ts`.
- `apps/web` — `PlanPage` (Plan_Preview), `LaunchPage` (картки вузлів), `LaunchContext` (стан запуску), `RegistryPage` (Registry_Export).

**Жорстке обмеження дизайну.** Функція не додає жодного Evasion_Measure. Немає підміни fingerprint, UA чи `navigator`, stealth-драйверів, приховування `navigator.webdriver` чи `--enable-automation`, імітації людського темпу, ротації проксі/IP чи авто-розв'язувачів CAPTCHA. Playwright запускається зі стандартними аргументами (включно з `--enable-automation`). GPU_Init_Failure лише читає WebGL-контекст і ніколи його не маскує. Pacing_Policy використовує фіксовані, не рандомізовані затримки.

### Research Notes

- **Відкриття посилання в Default_Browser.** Крос-платформний спосіб без оболонки: Linux — `xdg-open <url>`; macOS — `open <url>`; Windows — `explorer.exe <url>` (або `rundll32 url.dll,FileProtocolHandler <url>`). Класичний `cmd /c start "" <url>` вимагає парсингу оболонкою `cmd.exe`, де символи `&`, `|`, `^`, `<`, `>` стають операторами. Тому дизайн свідомо уникає `cmd /c start` і запускає виконуваний файл напряму через `execFile`/`spawn` з `shell: false`, передаючи Signup_Url одним елементом масиву `argv`. Node.js `child_process.execFile` за замовчуванням не використовує оболонку, тож метасимволи потрапляють у процес як літеральний аргумент. (Джерело: документація Node.js `child_process`, розділ про `execFile` і `shell`; документація Chromium/`url.dll` для `FileProtocolHandler`.) Зміст було перефразовано для відповідності ліцензійним вимогам.
- **Виявлення GPU_Init_Failure без маскування.** Після запуску відкривається порожня сторінка (`about:blank`), виконується спроба отримати WebGL-контекст (`canvas.getContext('webgl')`/`webgl2`). Відсутність контексту або аварійне завершення GPU-процесу в межах 15 секунд трактується як GPU_Init_Failure. Читання контексту не змінює й не підміняє значення `vendor`/`renderer`.
- **fast-check.** Обидва пакети (`@pmh/core`, `apps/agent`) уже залежать від `fast-check@^3` і запускають тести через `vitest run`. Нові property-тести використовують цю ж інфраструктуру; `apps/web` отримує vitest + fast-check для чистих хелперів UI.

## Architecture

```mermaid
flowchart TB
  subgraph core["@pmh/core"]
    SD["ServiceDescriptor\n+ drivingMode\n+ banProne\n+ signupUrl"]
    VAL["validateCatalog()\nisValidSignupUrl()"]
    REG["exportRegistry / importRegistry\n+ drivingMode"]
  end

  subgraph web["apps/web"]
    PP["PlanPage\nDriving_Mode toggle"]
    LP["LaunchPage\nAssist_Card / agent card"]
    AC["AssistCard helpers\nmask / trim / isPrepared"]
    LC["LaunchContext\nplan.drivingModes"]
  end

  subgraph agent["apps/agent"]
    CC["Control_Channel\nserver.ts"]
    ORC["PipelineOrchestrator\n+ SignupSlot\n+ AttemptCap\n+ assist branch"]
    SLOT["AgentSignupSlot\nFIFO semaphore + Clock"]
    OPEN["SystemOpener\nexecFile, no shell"]
    SR["SessionRegistry\n+ drivingMode, checklist,\n  completion, attemptCount"]
    SM["SandboxManager\nbrowser resolve + GPU relaunch"]
  end

  PP --> LC --> CC
  LP --> AC
  LP <--> CC
  CC --> ORC
  ORC --> SLOT
  ORC --> OPEN
  ORC --> SR
  ORC --> SM
  SD --> ORC
  VAL --> SD
  REG --> SR
```

### Driving_Mode по вузлах

Кожен Node має Driving_Mode (`agent` | `assist`). Він визначається в такому порядку:

1. значення, записане у відповідний `NodeSession` (Session_Registry) — найвищий пріоритет після підтвердження плану;
2. якщо запис відсутній/недопустимий — Default_Driving_Mode сервісу з Service_Catalog.

У режимі `assist` Orchestrator веде вузол повністю поза Playwright, поза Agent_Signup_Slot і поза чергою. У режимі `agent` зберігається наявний конвеєр `DecisionPipelineAgent`, обгорнутий Agent_Signup_Slot і Attempt_Cap.

## Components and Interfaces

### `@pmh/core`: Service_Catalog

`ServiceDescriptor` (`packages/core/src/types.ts`) розширюється трьома необов'язковими на рівні типу, але обов'язковими для Browser_Service полями:

```typescript
export type DrivingMode = "agent" | "assist";

export interface ServiceDescriptor {
  // ...наявні поля...
  /** Required for every Browser_Service (capability: "browser"). */
  defaultDrivingMode?: DrivingMode;
  /** True for services that block agent-driven signups. */
  banProne?: boolean;
  /** Official HTTPS signup page. Required for every Browser_Service. */
  signupUrl?: string;
}
```

Нові чисті функції в `packages/core/src/catalog/signupUrl.ts` і `catalog/validate.ts`:

```typescript
/** A single reason why a Signup_Url is rejected, or null when valid. */
export type SignupUrlError =
  | "not-string" | "too-long" | "not-absolute" | "not-https"
  | "empty-host" | "has-credentials" | "has-space" | "has-control-char";

/** Pure validator for Requirement 1.3 / 3.4. No network, no side effects. */
export function validateSignupUrl(url: unknown): SignupUrlError | null;
export function isValidSignupUrl(url: unknown): url is string;

/** Integrity check over the whole catalog (Requirement 1.1, 1.3, 1.5). */
export interface CatalogViolation { serviceId: string; field: string; reason: string; }
export function findCatalogViolations(catalog: ServiceDescriptor[]): CatalogViolation[];
export function assertCatalogValid(catalog: ServiceDescriptor[]): void; // throws naming id+field
```

`validateSignupUrl` перевіряє: тип `string`, довжина ≤ 2048, абсолютний URL зі схемою `https`, непорожній хост, відсутність `username`/`password` у URL, відсутність пробільних і керівних символів (0x00–0x20, 0x7F). Парсинг через `new URL(url)` у `try/catch`; будь-яка помилка → `not-absolute`.

Service_Catalog доповнюється: для кожного Browser_Service — `defaultDrivingMode` і `signupUrl`; для `x`, `instagram`, `facebook`, `linkedin`, `reddit`, `tiktok` — `banProne: true` і `defaultDrivingMode: "assist"`. Signup_Url беруться з наявної мапи `SERVICE_URLS` в `orchestrator.ts` (значення `.signup`), яка переноситься в каталог як джерело правди; `orchestrator.ts` починає читати Signup_Url з каталогу.

### `apps/agent`: SystemOpener

```typescript
export type OpenerPlatform = "linux" | "darwin" | "win32";

export interface OpenCommand {
  /** The executable to run; never a shell. */
  file: string;
  /** argv passed verbatim; the URL is exactly one element. */
  args: string[];
}

/** Pure builder (Requirement 3.3). Never returns a shell invocation. */
export function buildOpenCommand(platform: OpenerPlatform, url: string): OpenCommand;

export interface OpenerResult { ok: boolean; reason?: string; }

/** Validates the URL, then execFile with shell:false and a 10s timeout (Req 3.1, 3.4, 3.6). */
export async function openInDefaultBrowser(
  url: string,
  deps?: { platform?: OpenerPlatform; exec?: ExecFileFn; now?: () => number },
): Promise<OpenerResult>;
```

`buildOpenCommand`:

- `linux` → `{ file: "xdg-open", args: [url] }`
- `darwin` → `{ file: "open", args: [url] }`
- `win32` → `{ file: "explorer.exe", args: [url] }` (без `cmd`, без `start`, без парсингу оболонкою)

`openInDefaultBrowser` спершу викликає `isValidSignupUrl`; якщо URL недопустимий — повертає `{ ok:false, reason }` і **не** запускає процес (Requirement 3.4). Інакше запускає `execFile(file, args, { shell: false, windowsVerbatimArguments: false, timeout: 10_000 })`. Відсутність виконуваного файлу (`ENOENT`), ненульовий код чи тайм-аут → `{ ok:false, reason }` (Requirement 3.6). Orchestrator не змінює Registration_Status чи Driving_Mode через результат Opener.

### `apps/agent`: AgentSignupSlot (FIFO-семафор)

```typescript
export interface Clock { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void; }

export interface SlotEvent =
  | { kind: "enqueue"; nodeId: string }     // agent node reached registration
  | { kind: "release"; nodeId: string }     // holder released the slot
  | { kind: "remove"; nodeId: string }      // switch-to-assist / cancel
  | { kind: "cancelRun" };

export class AgentSignupSlot {
  constructor(opts: { gapSeconds: number; clock: Clock; onGrant: (nodeId: string) => void });
  /** Enqueue in plan order; never grants to assist nodes (they don't enqueue). */
  enqueue(nodeId: string): void;
  /** Release and schedule the next grant after Signup_Gap (Req 14.3, 15.3). */
  release(nodeId: string): void;
  remove(nodeId: string): void;
  cancel(): void;
  holder(): string | null;        // at most one (Req 14.1)
  queued(): string[];             // plan-order queue (Req 14.5)
  secondsUntilNextGrant(): number; // integer seconds for the UI
}
```

Інваріант: не більше одного `holder`. Перший grant у Run відбувається без очікування Signup_Gap; кожен наступний grant планується через `clock.setTimeout` на `gapSeconds` і спрацьовує в межах `[gap, gap+2]` секунд (тест із `gap=0` дає негайний grant). `Clock` інжектується, тож тести детерміновані (у проді — реальні `Date.now`/`setTimeout`).

### `apps/agent`: SessionRegistry

`NodeSession` розширюється й залишається round-trip-safe (серіалізація через `JSON.stringify`, нові поля — прості значення):

```typescript
export interface NodeSession {
  // ...наявні поля...
  /** Chosen mode for this node. */
  drivingMode?: DrivingMode;
  /** Five-step Assist_Checklist (Req 6). */
  assistChecklist?: [boolean, boolean, boolean, boolean, boolean];
  /** Recorded Completion_Action (Req 7). */
  completion?: { action: "didIt" | "notPossible"; reason?: string; at: number };
  /** Registration_Attempt counter for this node (Req 17). */
  attemptCount?: number;
}
```

Хелпери резолвінгу (чисті):

```typescript
/** Req 2.5 / 2.7: persisted-valid wins; missing/invalid => catalog default (+invalid flag). */
export function resolveDrivingMode(
  stored: unknown, catalogDefault: DrivingMode,
): { mode: DrivingMode; wasInvalid: boolean };
```

### `apps/agent`: PipelineOrchestrator (assist-гілка + pacing)

`PipelineOrchestrator.runFrom` отримує галуження за Driving_Mode вузла:

- **`assist`**: вузол не відкриває Sandbox_Manager, не запускає Playwright, не входить у чергу Agent_Signup_Slot. Orchestrator переводить вузол у стан Assist_Card, тримає Registration_Status `unverified` до Completion_Action і одразу продовжує наступні вузли (Requirement 7.1, 7.6, 14.7). Прогрес вузла (open-page / password / checklist / completion) обробляється командами Control_Channel.
- **`agent`**: вузол проходить через `AgentSignupSlot.enqueue`; drive стартує лише як `onGrant`. Перед кожним новим Registration_Attempt Orchestrator збільшує `attemptCount`, перевіряючи Attempt_Cap (сума по сервісу). Resume після Hand_Off / Stop/Continue не збільшує лічильник.

Нові чисті хелпери в orchestrator (винесені для тестів):

```typescript
/** Req 15.2: parse PMH_AGENT_SIGNUP_GAP_SECONDS (0..3600 int) else 60. */
export function parseSignupGapSeconds(raw: string | undefined): { value: number; usedDefault: boolean };
/** Req 17.2: parse PMH_AGENT_MAX_ATTEMPTS_PER_SERVICE (1..10 int) else 1. */
export function parseAttemptCap(raw: string | undefined): { value: number; usedDefault: boolean };
/** Req 7.3: map a Completion_Action to a Registration_Status + reason. */
export function completionResult(
  action: "didIt" | "notPossible", reasonText: string | undefined,
): { status: "done" | "failed"; source?: "user-confirmed"; reason?: string };
/** Req 7.4/8.7: resolve an assist node's Registration_Status from its completion + external probe. */
export function assistRegistrationStatus(
  completion: NodeSession["completion"], externalProbe: StatusValue | null,
): StatusValue;
/** Req 13.4: deterministic, config-only pacing delay (no RNG). */
export function pacingDelayMs(cfg: { actionDelayMs: number }): number;
```

`completionResult`: `didIt` → `{ status:"done", source:"user-confirmed" }`; `notPossible` → `{ status:"failed", reason }`, де `reason` = обрізаний текст, обмежений 500 символами, або `"user reported not possible"`, якщо текст порожній/лише пробіли.

### `apps/agent`: SandboxManager (browser resolve + GPU relaunch)

Чиста функція вибору браузера виноситься зі side-effect'ів:

```typescript
export type BrowserChoice =
  | { kind: "override"; path: string }
  | { kind: "system"; path: string }
  | { kind: "bundled" };

export const KNOWN_BROWSER_PATHS: Record<OpenerPlatform, string[]>; // fixed order

/** Req 9.1–9.4: full precedence as a pure function. */
export function resolveBrowser(
  env: { AGENT_BROWSER_PATH?: string },
  fs: { exists: (p: string) => boolean; executable: (p: string) => boolean },
  platform: OpenerPlatform,
  knownPaths?: string[],
): { choice: BrowserChoice; warning?: { path: string; reason: string } };
```

Порядок: валідний `AGENT_BROWSER_PATH` (існує і виконуваний) → перший існуючий виконуваний System_Chrome зі `KNOWN_BROWSER_PATHS` у фіксованому порядку → `Bundled_Chromium`. Невалідний override → `warning` + перехід до Known_Browser_Paths.

Опції запуску будуються одним хелпером, тож System_Chrome і Bundled_Chromium відрізняються лише `executablePath`:

```typescript
/** Req 9.6 / 13.1–13.5: baseline options; no evasion keys ever. */
export function buildLaunchOptions(opts: {
  xvfbMode: boolean; executablePath?: string; swiftShader: boolean;
}): LaunchOptions; // no userAgent, no ignoreDefaultArgs, no proxy, no AutomationControlled
```

GPU-послідовність (Requirement 10): перший запуск — `swiftShader:false`. Після запуску `detectGpuInitFailure(context, { timeoutMs: 15_000 })` відкриває `about:blank` і читає WebGL-контекст. При GPU_Init_Failure браузер закривається і один раз перезапускається з `swiftShader:true` на тому самому Node_Profile. Друга невдача → `NEEDS_HUMAN` + «Switch to assist mode». `buildLaunchOptions({swiftShader:true})` додає рівно `--use-angle=swiftshader` і `--enable-unsafe-swiftshader` і не додає жодного WebGL-override.

Node_Profile (Requirement 12) — наявний `profileDir(viewKey)`, де `viewKey` детерміновано походить від (сервіс, хендл) і санітизується так, що результат лишається всередині `<dataDir>/profiles`, навіть для хендлів із `/`, `\`, `..`.

### `apps/web`: Plan_Preview і Assist_Card

- `LaunchContext` розширюється `drivingModes: Record<ServiceId, DrivingMode>` (частина плану, зберігається в localStorage без секретів).
- `PlanPage`: для кожного Browser_Service — перемикач з двома варіантами (`agent`/`assist`), початково = Default_Driving_Mode. Зміна одного сервісу застосовується до всіх його вузлів і не чіпає інші сервіси. Під час Run перемикач недоступний. Non-browser-сервіси перемикача не мають.
- `LaunchPage`: для вузлів у `assist` рендериться Assist_Card (кнопка «Open signup page», Prepared_Values з Copy_Action, маскований Generated_Password з Reveal/Copy, п'ятикроковий Assist_Checklist, дві Completion_Action). Для `agent`-вузлів — наявна картка + «Switch to assist mode» за умов Requirement 8.
- Чисті UI-хелпери в `apps/web/src/components/assist.ts`: `clipboardValue(s)` (обрізання країв), `isPrepared(s)`, `maskPassword(pw)` (фіксована довжина маски), `setDrivingMode(plan, service, mode)`, `setChecklistStep(state, i, v)`.

Control_Channel розширюється повідомленнями (`UiToAgent` / `AgentToUi` у `@pmh/core`): `assistOpenSignup { nodeId }`, `assistPasswordRequest { nodeId, purpose:"reveal"|"copy" }` → `assistPassword { nodeId, password }` (адресна відповідь, без широкомовлення), `assistChecklistSet { nodeId, index, value }`, `assistCompletion { nodeId, action, reason? }`, `switchToAssist { nodeId }`. Generated_Password ніколи не потрапляє у широкомовні події, логи, `.pmh/debug` і Registry_Export (використовується наявний `redactSecrets` + секрето-вільна форма `RegistryExport`).

### `@pmh/core`: Registry_Export з Driving_Mode

`RegistryExport.accounts[*]` і `AccountEntry` отримують `drivingMode: DrivingMode`. `exportRegistry` додає `drivingMode` і далі виключає будь-які секрети. `importRegistry` читає `drivingMode`, а за його відсутності (експорт до цієї функції) підставляє Default_Driving_Mode сервісу з Service_Catalog без помилки імпорту.

## Data Models

```typescript
// @pmh/core
type DrivingMode = "agent" | "assist";

interface ServiceDescriptor { /* + */ defaultDrivingMode?: DrivingMode; banProne?: boolean; signupUrl?: string; }

interface AccountEntry { /* + */ drivingMode: DrivingMode; }
interface RegistryExport { version: 1; accounts: Array<{ /* ... */ drivingMode: DrivingMode; passwordRef: string | null }>; }

// apps/agent SessionRegistry
interface NodeSession {
  /* ... */
  drivingMode?: DrivingMode;
  assistChecklist?: [boolean, boolean, boolean, boolean, boolean];
  completion?: { action: "didIt" | "notPossible"; reason?: string; at: number };
  attemptCount?: number;
}

// AgentSignupSlot
type SlotState = { holder: string | null; queue: string[]; firstGrantDone: boolean };
```

Prepared_Values для Assist_Card походять із тих самих чистих деривацій, що й режим `agent` (`resolveNameForForm`, `existingEmail`, bio/links з `BrandProfile`), плюс `handle` як username. Generated_Password тримається лише в `NodeSession.password` на боці Agent і передається у Web_UI тільки адресною відповіддю.

## Correctness Properties

*Property — це характеристика або поведінка, яка має бути істинною для всіх допустимих виконань системи; формальне твердження про те, що система повинна робити. Властивості є містком між людиночитними специфікаціями та машинно-перевірюваними гарантіями коректності.*

Нижче наведені властивості виведені з prework. Кожна супроводжується явним «for all/for any» і посиланням на вимоги. Тестування — через `fast-check` (мінімум 100 ітерацій на властивість).

### Property 1: Signup_Url validation is exactly the five rules

*For any* значення `url`, `isValidSignupUrl(url)` повертає `true` тоді й лише тоді, коли воно є рядком завдовжки ≤ 2048, абсолютним URL зі схемою `https`, з непорожнім хостом, без облікових даних у адресі та без пробільних і керівних символів.

**Validates: Requirements 1.3, 3.4**

### Property 2: Catalog integrity names the offending service and field

*For any* каталог, у якому рівно один Browser_Service змінено так, що він порушує одне правило (відсутній/недопустимий `defaultDrivingMode` або `signupUrl`, що не проходить Property 1), `assertCatalogValid` кидає помилку, повідомлення якої містить ідентифікатор цього сервісу та назву поля, що порушує правило; для будь-якого валідного каталогу помилки немає.

**Validates: Requirements 1.1, 1.5**

### Property 3: Driving_Mode edit is local to one service

*For any* плану (мапа `service -> DrivingMode`), будь-якого сервісу `s` і режиму `m`, результат `setDrivingMode(plan, s, m)` має `result[s] === m`, а кожен інший запис дорівнює відповідному запису вихідного плану.

**Validates: Requirements 2.2**

### Property 4: Driving_Mode resolution — persisted-valid wins, else catalog default

*For any* збереженого значення та будь-якого `catalogDefault ∈ {agent, assist}`, `resolveDrivingMode` повертає збережене значення, якщо воно належить `{agent, assist}`; інакше повертає `catalogDefault`, і прапорець `wasInvalid` істинний тоді й лише тоді, коли значення було присутнє, але поза множиною.

**Validates: Requirements 2.5, 2.7**

### Property 5: NodeSession serialization round-trip

*For any* `NodeSession` з полями `drivingMode`, `assistChecklist`, `completion` і `attemptCount`, десеріалізація серіалізованого запису дає запис, глибоко рівний вихідному (ті самі значення всіх полів).

**Validates: Requirements 2.6, 6.3, 7.7, 17.7**

### Property 6: Open command is shell-free and passes the URL as one argument

*For any* валідної Signup_Url (включно з символами `&`, `|`, `^`, `<`, `>`, `"`) і будь-якої платформи, `buildOpenCommand` повертає `args`, у якому URL є рівно одним елементом, не використовує оболонку, а для Windows використовує `explorer.exe` (ніколи не `cmd`/`start` з інтерпольованим URL).

**Validates: Requirements 3.3**

### Property 7: Invalid Signup_Url never launches the Opener

*For any* рядка, що не проходить `isValidSignupUrl`, `openInDefaultBrowser` не викликає `execFile` і повертає `{ ok:false }` з причиною, а Registration_Status і Driving_Mode вузла лишаються незмінними.

**Validates: Requirements 3.4**

### Property 8: Assist nodes never touch the browser automation

*For any* послідовності команд Control_Channel для вузла в режимі `assist` (open signup, password request, checklist, completion, switch-to-assist), Agent жодного разу не викликає Sandbox_Manager, Playwright чи CDP для цього вузла.

**Validates: Requirements 3.2, 8.3**

### Property 9: Copy writes the value trimmed only at the edges

*For any* рядка `s`, `clipboardValue(s)` не має пробільних символів на початку й у кінці, зберігає всі внутрішні символи без змін і дорівнює `s` з обрізаними краями.

**Validates: Requirements 4.3**

### Property 10: Prepared-value presence classification

*For any* рядка `s`, `isPrepared(s)` хибне тоді й лише тоді, коли `s` порожній або складається лише з пробільних символів.

**Validates: Requirements 4.4**

### Property 11: Assist Prepared_Values equal the agent's fill values

*For any* `BrandProfile` і хендлу, Prepared_Values для вузла (username, display name, email, bio, links) дорівнюють значенням, які режим `agent` вивів би з тих самих даних онбордингу тією самою чистою деривацією.

**Validates: Requirements 4.6**

### Property 12: Password mask hides length and content

*For any* рядка-пароля, `maskPassword(pw)` має сталу довжину, що не залежить від довжини пароля, і не містить жодного символу пароля у відкритому вигляді.

**Validates: Requirements 5.1**

### Property 13: Copy does not change reveal state

*For any* стану Password_Reveal і будь-якого пароля, після Copy_Action стан Password_Reveal незмінний, а в буфер обміну записано саме цей пароль.

**Validates: Requirements 5.3**

### Property 14: Password response is node-scoped and never broadcast

*For any* реєстру паролів вузлів і будь-якого запитаного `nodeId`, відповідь на запит Password_Reveal/Copy_Action містить лише пароль цього вузла; жодна широкомовна подія не містить жодного пароля.

**Validates: Requirements 5.4**

### Property 15: Password is excluded from logs, traces, broadcasts and exports

*For any* Generated_Password, цей рядок не з'являється в серіалізованих trace-записах, широкомовних подіях Control_Channel чи JSON Registry_Export.

**Validates: Requirements 5.5, 18.3**

### Property 16: Password is generated once and stays stable

*For any* вузла без збереженого пароля, перший виклик `passwordFor` генерує й зберігає пароль, а всі наступні виклики (у тому числі після переходу `agent → assist`) повертають той самий збережений пароль.

**Validates: Requirements 5.6, 5.7**

### Property 17: Checklist toggle is independent per step

*For any* стану Assist_Checklist, індексу `i` і значення `v`, `setChecklistStep(state, i, v)` дає `v` на позиції `i` і лишає всі інші позиції без змін.

**Validates: Requirements 6.2**

### Property 18: Checklist marks never change Registration_Status

*For any* послідовності перемикань Assist_Checklist, Registration_Status вузла лишається незмінним, а обидві Completion_Action доступні незалежно від кількості позначених кроків.

**Validates: Requirements 6.4**

### Property 19: Assist node stays unverified until a Completion_Action

*For any* результату зовнішньої перевірки, вузол у режимі `assist` без записаної Completion_Action має Registration_Status `unverified`.

**Validates: Requirements 7.1, 8.7**

### Property 20: Completion mapping is total and correct

*For any* Completion_Action і будь-якого тексту причини, `completionResult` дає: для «I did it» — `done` з джерелом `user-confirmed`; для «Not possible» — `failed` з причиною, обрізаною по краях і обмеженою 500 символами, або `"user reported not possible"`, якщо текст порожній/лише пробіли. Вузол у режимі `assist` стає `done` тоді й лише тоді, коли дія — «I did it».

**Validates: Requirements 7.2, 7.3, 7.4**

### Property 21: Switch to assist preserves password, counter and profile

*For any* стану `NodeSession`, `switchToAssist` встановлює `drivingMode = "assist"` і зберігає `password`, `attemptCount` і шлях Node_Profile незмінними.

**Validates: Requirements 8.4**

### Property 22: Browser resolution follows the documented precedence

*For any* значення `AGENT_BROWSER_PATH` і будь-яких предикатів `exists`/`executable` над кандидатами, `resolveBrowser` повертає: `override`, коли override існує й виконуваний; інакше перший існуючий виконуваний шлях зі `KNOWN_BROWSER_PATHS` у фіксованому порядку; інакше `bundled`. Невалідний override дає `warning` і перехід до Known_Browser_Paths.

**Validates: Requirements 9.1, 9.2, 9.3, 9.4**

### Property 23: Launch options carry no Evasion_Measure and differ only by executablePath

*For any* режиму (Xvfb/headless) і будь-якого вибору браузера (system/bundled), `buildLaunchOptions` не містить ключів `userAgent`, `ignoreDefaultArgs` чи `proxy`, а його `args` не містять `--disable-blink-features=AutomationControlled`; опції для System_Chrome і Bundled_Chromium збігаються з точністю до `executablePath`.

**Validates: Requirements 9.6, 13.1, 13.2, 13.3, 13.5**

### Property 24: SwiftShader relaunch adds only the two flags

*For any* базових аргументів запуску, аргументи перезапуску із SwiftShader_Flags дорівнюють базовим плюс рівно `--use-angle=swiftshader` і `--enable-unsafe-swiftshader`, і не додають жодного override WebGL vendor/renderer чи init-скрипта.

**Validates: Requirements 10.5**

### Property 25: Node_Profile path is a stable function of (service, handle)

*For any* пари (сервіс, хендл), `profileDir` є детермінованою функцією рівно цих двох аргументів (однаковий результат між викликами, незалежно від Run, часу чи порядку).

**Validates: Requirements 12.1**

### Property 26: Distinct nodes get distinct Node_Profiles

*For any* двох різних пар (сервіс, хендл), значення `profileDir` для них різні.

**Validates: Requirements 12.3**

### Property 27: Node_Profile stays inside the profiles root

*For any* сервісу й будь-якого хендлу (включно з `/`, `\`, `..`), розв'язаний шлях Node_Profile міститься всередині кореневого каталогу профілів Agent.

**Validates: Requirements 12.4**

### Property 28: Pacing delay is deterministic and config-only

*For any* конфігурації, функція затримки Pacing_Policy детермінована (без випадкової складової) і дорівнює значенню з конфігурації.

**Validates: Requirements 13.4**

### Property 29: At most one Agent_Signup_Slot holder; queued agent nodes don't drive; FIFO grant

*For any* чергування подій `enqueue`/`release`/`remove`/`cancelRun`, `AgentSignupSlot` ніколи не має більш ніж одного holder на жодному кроці, жоден вузол у черзі не починає drive, поки holder існує, а після звільнення слот видається першому вузлу черги в порядку плану.

**Validates: Requirements 14.1, 14.2, 14.3**

### Property 30: Assist nodes bypass the slot and the queue

*For any* суміші вузлів `agent`/`assist`, вузол у режимі `assist` ніколи не входить у чергу й ніколи не утримує Agent_Signup_Slot.

**Validates: Requirements 14.7**

### Property 31: Signup_Gap timing window

*For any* `gapSeconds` і моменту звільнення слоту, з інжектованим `Clock` наступний Registration_Attempt стартує в межах `[release + gap, release + gap + 2s]`; перший grant у Run стартує негайно; при `gap = 0` наступний grant відбувається негайно після звільнення.

**Validates: Requirements 15.3, 15.4, 15.5**

### Property 32: Signup_Gap parsing

*For any* рядка, `parseSignupGapSeconds` повертає розібране ціле тоді й лише тоді, коли це десяткове ціле в діапазоні `[0, 3600]`; інакше повертає 60.

**Validates: Requirements 15.2**

### Property 33: Attempt_Cap parsing

*For any* рядка, `parseAttemptCap` повертає розібране ціле тоді й лише тоді, коли це десяткове ціле в діапазоні `[1, 10]`; інакше повертає 1.

**Validates: Requirements 17.2**

### Property 34: Attempt counter increments only on a genuine new attempt

*For any* послідовності подій start/resume для вузла, лічильник Registration_Attempt збільшується рівно один раз на кожен справжній новий Registration_Attempt і ніколи не збільшується при resume після Hand_Off чи Stop/Continue.

**Validates: Requirements 16.7, 17.3**

### Property 35: Per-service attempt sum never exceeds Attempt_Cap

*For any* послідовності запитів на новий Registration_Attempt для вузлів одного сервісу, сума лічильників Registration_Attempt усіх вузлів цього сервісу ніколи не перевищує налаштований Attempt_Cap, а запити понад межу відхиляються без дій Agent на сторінці.

**Validates: Requirements 16.1, 16.5, 17.4, 17.5**

### Property 36: Availability returns exactly one of four states regardless of Driving_Mode

*For any* входу й будь-якого Driving_Mode, результат перевірки доступності є рівно одним зі станів `available`, `taken`, `invalid`, `unverified`.

**Validates: Requirements 18.4**

### Property 37: Registry_Export round-trip preserves Driving_Mode and excludes secrets

*For any* масиву `AccountEntry` з полем `drivingMode`, `importRegistry(exportRegistry(x))` зберігає сервіси, хендли, URL, логіни, статуси та `drivingMode`, а серіалізований експорт не містить пароля, OTP чи платіжних даних. Запис імпорту без `drivingMode` отримує Default_Driving_Mode сервісу з Service_Catalog без помилки.

**Validates: Requirements 18.6, 18.7, 18.8**

## Error Handling

- **Недопустима Signup_Url** (Requirement 3.4): `openInDefaultBrowser` повертає помилку з причиною; Opener не запускається; статус і режим вузла незмінні.
- **Opener відсутній / ненульовий код / тайм-аут 10 с** (Requirement 3.6): Web_UI показує помилку Opener поряд із Signup_Url; кнопка «Open signup page» лишається активною для повтору; Registration_Status незмінний.
- **Збій буфера обміну** (Requirement 4.5): показати помилку копіювання й значення у вигляді, придатному для ручного виділення.
- **Пароль не отримано за 5 с / помилка** (Requirement 5.9): пароль лишається маскованим, буфер обміну не чіпається, показується помилка отримання.
- **Збій збереження позначки чеклиста** (Requirement 6.5): крок повертається до останнього збереженого стану, показується помилка збереження.
- **Немає підтвердження Completion_Action за 10 с / помилка запису** (Requirement 7.8): показати помилку збереження, лишити кнопки доступними, Registration_Status `unverified`.
- **Збій запису `drivingMode = assist`** (Requirement 8.8): вузол лишається в режимі `agent` у попередньому стані; Web_UI показує помилку перемикання; дія «Switch to assist mode» лишається доступною.
- **System_Chrome і Bundled_Chromium не стартують** (Requirement 9.7), **повторний GPU_Init_Failure** (Requirement 10.4), **збій Headless_Fallback** (Requirement 11.5), **зайнятий Node_Profile** (Requirement 12.5): Orchestrator переводить вузол у `NEEDS_HUMAN` з причиною простою мовою без подальших автоматичних спроб запуску й показує «Switch to assist mode».
- **Повтор до кінця backoff** (Requirement 16.6): запит відхиляється, показується ціла кількість секунд, що лишилася (наявний `canAttempt`).

## Testing Strategy

PBT доречне для чистих функцій і моделей цієї функції (валідація URL, резолвінг режиму, round-trip серіалізації/експорту, хелпери Assist_Card, вибір браузера й опції запуску, FIFO-семафор зі `Clock`, парсери конфігу, модель Attempt_Cap). PBT не застосовується до рендерингу UI-карток, станів-гейтів перемикача та інфраструктурних гілок (реальний запуск Xvfb/Chrome, реальний Opener) — для них використовуються приклади, snapshot/render-тести та mock-based інтеграційні тести.

**Dual testing approach.**

- **Property tests (fast-check, ≥ 100 ітерацій).** Властивості 1–37 вище. Кожен тест тегується коментарем у форматі **Feature: assist-mode, Property {number}: {property_text}** і посилається на відповідний пункт вимог. Розподіл за пакетами:
  - `@pmh/core`: Properties 1, 2, 3, 9, 10, 12, 17, 36, 37 (а також частини, що стосуються чистих хелперів каталогу й реєстру).
  - `apps/agent`: Properties 4, 5, 6, 7, 8, 11, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35.
  - `apps/web`: Properties 3, 9, 10, 12, 17 (для UI-хелперів `assist.ts`; ті, що тестують спільну логіку з core, можуть імпортуватися з `@pmh/core`).
- **Unit / example tests.** Конкретні приклади й гейти: рендер перемикача Driving_Mode з типовим значенням і його недоступність під час Run (2.1, 2.3); non-browser без перемикача (1.4); persist-before-execute порядок (2.4, 18.5); рівно один spawn на клік (3.1); рендер Assist_Card у 2 с (3.5, 4.1, 4.2); toggle reveal/hide (5.2); збереження стану reveal при перемиканні (5.8); п'ять кроків чеклиста в порядку (6.1); продовження стадій після `done` (7.5) і неблокуюче виконання інших вузлів (7.6); відображення записаного статусу після перезавантаження (7.7); умови показу «Switch to assist mode» (8.1, 8.2, 8.5, 8.6, 11.4, 17.6); показ типу й шляху браузера (9.5); бейдж «software rendering» (10.3) і перший запуск без SwiftShader (10.1); вибір Xvfb (11.1) і бейджі headless (11.3); лічильник, збережений перед drive, і обнулення в новому Run (17.7); збереження Platform_Challenge → Hand_Off і Consent_Gate (16.2, 18.1, 18.2).
- **Edge-case tests.** Гілки помилок із розділу Error Handling: 3.6, 4.5, 5.9, 6.5, 7.8, 8.8, 9.7, 10.2, 10.4, 11.2, 11.5, 12.2 («no clear»), 12.5, 16.3, 16.4, 16.6.
- **Static compliance test.** Розширення наявного `compliance.static.test.ts`: відсутність Evasion_Measure (жодного `userAgent`/`ignoreDefaultArgs`/`proxy`/`AutomationControlled`, жодного WebGL-override, жодного `Math.random()` у pacing), а новий Opener ніколи не викликає оболонку (`shell: true`, `cmd /c`, `start`).

**Property-based testing library.** Використовується `fast-check` (уже в залежностях `@pmh/core` і `apps/agent`; додається до `apps/web` для UI-хелперів). Властивості не реалізуються з нуля. Кожен property-тест запускається мінімум 100 ітерацій і містить тег **Feature: assist-mode, Property {number}: {property_text}**.
