# Design Document

## Overview

Цей дизайн переводить `apps/agent/src/sandbox/` від моделі "один профіль на `viewKey` пайплайн-вузла" до моделі "один постійний профіль Chrome на Workspace", з ексклюзивним `Profile_Lock`, чітким Reconnect/Restore, діагностичним логуванням без секретів і контрольною конфігурацією браузера (Requirement 4). Робота розбита на незалежні, вимірювані зміни:

1. **Profile_Lock** — ексклюзивний замок профілю, що живе поряд із `clearStaleProfileLocks`, але блокує, а не лише прибирає хвости.
2. **Workspace-профілі замість viewKey-профілів** — `profileDir` рахується від ідентифікатора Workspace, не від вузла пайплайну.
3. **Reconnect vs Restore** — `SandboxManager` явно розрізняє "приєднатись до живого Chrome" і "піднятись на профілі після того, як Chrome зник", замість неявного `getOrCreate`.
4. **storageState як fallback, не джерело правди** — порівняння часових меток перед `forceRestore`.
5. **Control_Config і діагностичне логування** — `channel: 'chrome'`, `chromiumSandbox: true`, перевірка UID, логування `Launch_Args`/версій/Egress_IP/середовища через `Redactor`.
6. **Input_Forwarder** — аудит `Screencast.input`/`dispatchKey` на відповідність Requirement 5 (справжні події, без синтетичних кліків, лімітована вставка тексту).
7. **Egress_Policy** — один мережевий вихід на Workspace, перевірка IP при запуску/Reconnect/Restore.
8. **Diagnostic_Matrix і Driver_Candidate** — окремий інструмент порівняння сценаріїв A–F, який не чіпає продакшн-шлях, доки сценарій не обрано.

Дизайн навмисно не вводить нових зовнішніх залежностей для п.1–7: все будується на Node `fs`/`child_process`, Playwright API, що вже використовується, і `fast-check` (вже в `devDependencies`) для property-тестів. Patchright/Rebrowser-Playwright (Requirement 12) підключаються пізніше через `Driver_Candidate` і не є частиною базової реалізації.

## Architecture

```mermaid
graph TD
    UI[UI / Stream_Connection] -- WS --> Server[server.ts]
    Server -- openSandboxView/sandboxInput --> SM[ScreencastManager]
    SM -- CDP --> BS[BrowserSandbox]
    Server -- getOrCreate/reconnect --> SMgr[SandboxManager]
    SMgr -- owns --> PL[ProfileLockRegistry]
    SMgr -- launchPersistentContext --> Chrome[Chrome process]
    SMgr -- owns --> BS
    BS -- storageState fallback --> Reg[SessionRegistry]
    SMgr -- Egress check --> Echo[External echo endpoint]
    SMgr -- log --> Diag[Diagnostic log / Redactor]
    Orchestrator[orchestrator.ts] -- getOrCreate(workspaceId) --> SMgr
```

**Ключова зміна відповідальності:** сьогодні `SandboxManager.getOrCreate(service)` одночасно виконує і "перше відкриття", і "повторне приєднання" для ключа, похідного від вузла пайплайну. Після зміни:

- `SandboxManager` індексується за `workspaceId` (Requirement 1.10), а не за `ServiceId` вузла. Один Workspace → один `BrowserSandbox` → один каталог профілю.
- Нова операція `reconnectOrRestore(workspaceId)` явно вибирає шлях:
  - якщо `sandboxes.get(workspaceId)` живий (процес Chrome не завершився) → **Reconnect**: повертає існуючий `BrowserSandbox`, нічого не запускає.
  - якщо запису немає або попередній процес завершився → **Restore**: бере `Profile_Lock`, запускає `launchPersistentContext` на тому самому `userDataDir`, повідомляє UI, що це Restore (Requirement 2.8).
- `Profile_Lock` стає окремим компонентом (`ProfileLockRegistry`), який викликається **до** `chromium.launchPersistentContext` і звільняється при виході процесу (`context.on('close')` / `browser.process()?.on('exit')`) або при помилці запуску.

### Чому не окремий процес-блокувальник

Requirement 1.5–1.9 вимагає ексклюзивності на рівні Workspace_Profile, а не лише на рівні ОС-файлу (`SingletonLock`, який ставить сам Chrome). Існуючий `clearStaleProfileLocks` знає лише про Chrome-овий `SingletonLock` і працює **після** того, як надія на запуск уже є. Потрібен шар, який блокує *до* спроби запуску, щоб два паралельні викликання `reconnectOrRestore` для одного Workspace не обидва дійшли до `chromium.launchPersistentContext`. Рішення: in-memory `Map<workspaceId, LockHandle>` всередині одного процесу агента (достатньо, бо `SandboxManager` — єдиний власник усіх профілів цього процесу) **плюс** файловий lock-файл (`<profileDir>/.pmh-profile.lock` з PID) для захисту від другого процесу агента (наприклад, після краху й автоперезапуску). Файловий lock перевіряється тим самим способом, що й сьогодні `clearStaleProfileLocks` (PID живий? той самий host?), але створюється *нашим* кодом, а не Chrome.

## Components and Interfaces

### 1. `ProfileLockRegistry` (новий файл `sandbox/profileLock.ts`)

```ts
interface ProfileLockHandle {
  readonly workspaceId: string;
  readonly profileDir: string;
  release(): Promise<void>;
}

class ProfileLockRegistry {
  /** Throws LockHeldError if the lock is held by a live process. */
  async acquire(workspaceId: string, profileDir: string): Promise<ProfileLockHandle>;
  /** True without side effects — used for diagnostics/UI status. */
  isLocked(workspaceId: string): boolean;
}

class LockHeldError extends Error {
  constructor(workspaceId: string);
}
```

- `acquire` спочатку перевіряє in-memory карту (швидкий шлях для одного процесу), потім lock-файл у `profileDir` (переживає рестарт процесу агента).
- Логіка "чи живий PID" повторно використовує той самий підхід, що вже є в `clearStaleProfileLocks` (перевірка `process.kill(pid, 0)`, hostname-префікс), але виділяється в спільну функцію `isPidAlive(hostname, pid)`, яку викликають і `clearStaleProfileLocks`, і `ProfileLockRegistry`.
- Якщо знайдено застарілий lock (PID не живий) → знімається, пишеться один лог-запис (Requirement 1.7), запуск продовжується.
- Якщо lock живий → `acquire` кидає `LockHeldError`, і `SandboxManager` повертає користувачу помилку з іменем Workspace без спроби запуску Chrome (Requirement 1.6).
- `release()` — ідемпотентний, викликається і при нормальному закритті, і в `catch`-блоці запуску (Requirement 1.8), і при виході процесу Chrome (Requirement 1.9, таймаут 5 с реалізується через те, що `release` викликається синхронно з хендлера `exit`/`close`, без очікування).

### 2. `SandboxManager` (зміни в `sandbox/manager.ts`)

- `profileDir(workspaceId)` більше не приймає `viewKey` вузла; приймає `workspaceId` і більше не залежить від того, скільки вузлів пайплайну використовують цей Workspace (Requirement 1.10). Існуюче санітайзинг-регулярне вираження (`[^A-Za-z0-9._-]+`) залишається.
- Мапа `sandboxes: Map<ServiceId, BrowserSandbox>` переіменовується на індексацію за `workspaceId`; викликачі (`orchestrator.ts`, `server.ts`) передають `workspaceId`, а не `viewKey` вузла. Це вимагає, щоб оркестратор знав `workspaceId` (нове поле в `Handle`/конфігурації запуску — поза межами `sandbox/`, але контракт зазначається тут).
- Новий публічний метод:
  ```ts
  async reconnectOrRestore(
    workspaceId: string,
    restoreFrom?: SandboxSnapshot,
  ): Promise<{ sandbox: BrowserSandbox; kind: 'reconnect' | 'restore' }>;
  ```
  замінює неявну поведінку `getOrCreate` для випадку "вже існує". `getOrCreate` залишається як тонка обгортка над `reconnectOrRestore` для сумісності викликів, що не розрізняють ці випадки.
- `launchProfile` отримує `channel: 'chrome'`, `chromiumSandbox: true`, перевірку UID (Requirement 10.3–10.4) **до** звернення до `Profile_Lock`, і виклик `ProfileLockRegistry.acquire` **до** `chromium.launchPersistentContext`. Аргументи командного рядка (`Launch_Args`) логуються після фактичного запуску, зчитані з `context.browser()?.process()?.spawnargs` замість задокументованого списку (Requirement 4.7), з fallback на "unavailable", якщо `process()` недоступний (bundled build без явного процесу) (Requirement 4.8).
- `openTransient` (використовується лише `EmailCodeReader`) залишається окремим шляхом: короткоживучі "читачі пошти" — це не Workspace у розумінні Requirement 1, тож вони **не** проходять через `Profile_Lock` Workspace, але отримують власний короткоживучий файловий lock на свій тимчасовий `profileDir`, щоб два паралельні `fetchCode` для того самого листа не бились за один каталог.

### 3. Перевірка автентифікації після Reconnect/Restore (`sandbox/authProbe.ts`, новий)

```ts
interface AuthProbeResult {
  outcome: 'preserved' | 'lost' | 'timeout';
  checkedAt: string; // ISO 8601 UTC
}

async function probeAuthenticated(
  page: Page,
  opts: { timeoutMs: number },
): Promise<AuthProbeResult>;
```

- Повторно використовує вже наявну в `orchestrator.ts` евристику (`hasSelector("a[href*='logout' i]")` тощо), винесену в спільну функцію, аби Requirement 3.7/3.8 (перевірка за 10 с після Reconnect/Restore) і вже існуюче `reconcileNode` не дублювали логіку.
- `timeout` (Requirement 3.10) реалізується через `Promise.race` з таймером; таймаут **не** рахується як `preserved`.

### 4. `storageState`-арбітраж (`sandbox/browserSandbox.ts`, зміна `open`)

- `SandboxSnapshot` отримує нове поле `capturedAt: string` (ISO 8601 UTC, Requirement 3.5) і Workspace_Profile — нове поле `lastSessionUpdateAt` (зберігається поряд із профілем, наприклад `<profileDir>/.pmh-session-meta.json`, бо Chrome сам не пише таку мітку в `userDataDir`).
- `open()` перед застосуванням `storageState` порівнює `restoreFrom.capturedAt` з мітчкою профілю:
  - якщо профіль новіший → **skip restore**, лог запису з обома мітками (Requirement 3.3), профіль не змінюється;
  - якщо знімок новіший або профіль порожній (поточна поведінка "0 cookies") → застосувати, залогувати причину (Requirement 3.4).
  - `forceRestore` (використовується лише `openTransient` для одноразових "читачів листів", не для Workspace-профілів) обходить це порівняння, бо там немає постійного профілю, час якого можна порівнювати — це вже задокументована в коді поведінка.
- Помилка читання/парсингу знімка не кидає виняток назовні — ловиться, логується (Requirement 3.11), профіль лишається як є.

### 5. `Input_Forwarder` (аудит `sandbox/screencast.ts`)

Код `Screencast.input`/`dispatchKey` вже відповідає більшості Requirement 5 (прямий `Input.dispatchMouseEvent`/`dispatchKeyEvent`/`insertText`, без `element.click()`). Design вводить дві точкові зміни:

- Ліміт 10 000 символів на `insertText` (Requirement 5.6): перевірка довжини перед `cdp.send('Input.insertText', …)`, повернення помилки типу `{ kind: 'text-too-long' }` через той самий канал, яким `Screencast` сьогодні повідомляє про помилки (наразі — тихе ковтання помилок; тут потрібен новий зворотний канал до UI, детальніше — Error Handling).
- "discard, не replay" при розриві з'єднання (Requirement 5.9): `Screencast.input` вже не буферизує події (кожен виклик іде напряму в CDP), тож природна поведінка вже відповідає вимозі; дизайн явно документує це інваріантом і додає тест, що перевіряє відсутність буфера.

### 6. `Egress_Policy` (новий файл `sandbox/egress.ts`)

```ts
interface EgressCheck {
  ip: string | null;
  checkedAt: string;
}

async function detectEgressIp(
  fetchImpl: typeof fetch,
  opts: { timeoutMs: number; retries: number },
): Promise<EgressCheck>;
```

- Викликається при запуску Browser_Session і при Reconnect/Restore (Requirement 7.2), результат логується з `workspaceId`.
- До 2 повторних спроб (разом 3) при невдачі/таймауті (Requirement 7.3); після всіх невдач — лог помилки, UI-нотифікація "Egress_IP unknown", сесія продовжує працювати.
- Зберігає останній відомий `EgressCheck` на Workspace; якщо новий IP відрізняється — лог старого/нового значення і UI-нотифікація впродовж 5 с (Requirement 7.5). Це порівняння — чиста функція (`didEgressChange(prev, next)`), легко покривається property-тестом.
- Проксі (Requirement 7.6–7.7) — поза межами MVP-коду (у системі ще немає конфігурації проксі), дизайн лишає явний seam: `SandboxManagerOptions.proxyForWorkspace?: (workspaceId: string) => ProxySettings | null`, застосовується в `launchProfile` до `launchPersistentContext({ proxy })`, і якщо викликач повертає проксі, а застосування падає — Browser_Session не відкриває мережевих запитів (прапорець `proxyPending`, який блокує `page.goto` до підтвердження проксі).

### 7. `Redactor` (новий файл `sandbox/redactor.ts`)

```ts
interface RedactionResult<T> {
  value: T;
  ok: boolean;
}

function redactText(input: string): RedactionResult<string>;
function redactLaunchArgs(args: string[]): RedactionResult<string[]>;
async function redactScreenshot(png: Buffer, timeoutMs: number): Promise<RedactionResult<Buffer | null>>;
```

- `redactText` маскує паролі/cookie-значення/`Authorization: ...`/одноразові коди за набором регулярних виразів (значення → `"[REDACTED]"`); при помилці (виняток у regex-рушії — малоймовірно, але вимога явна) повертає `ok: false`, і викликач не пише запис (Requirement 14.6).
- `redactLaunchArgs` маскує **значення** аргументів з відомого списку секретних прапорців (наприклад, `--proxy-server` із вбудованими кредами), залишаючи **імена** аргументів (Requirement 14.4).
- `redactScreenshot` — заглушка з точкою розширення: сьогодні скриншоти самі по собі не містять тексту для regex-редагування пікселів, тож мінімальна реалізація — перевірка таймауту 5 с (Requirement 14.5) і наразі pass-through за відсутності детектованого тексту; повноцінне розмиття зон паролів — поза обсягом цього спринту, але інтерфейс зафіксований, щоб `Diagnostic_Matrix` (Requirement 11.9–11.10) міг його викликати однаково.
- Усі лог-виклики в `sandbox/*.ts`, що сьогодні йдуть напряму в `console.log`/`console.warn`, для діагностичних записів (Launch_Args, Egress_IP, auth-probe) проходять через невеликий `diagLog(entry)` хелпер, який викликає `redactText` на будь-яке вкладене текстове поле перед записом.

### 8. Control_Config (зміни в `manager.ts`)

- `launchProfile` формує `args` з фіксованого closed set (Requirement 4.3): `--window-size`, `--window-position` (аргумент display backend, не fingerprint), `--no-first-run`, `--no-default-browser-check`, плюс платформозалежний display-прапор (`--ozone-platform=x11` або `--headless=new`) — все це вже присутнє в коді й відповідає вимозі "лише ці категорії". `--use-angle=swiftshader`/`--enable-unsafe-swiftshader` лишаються, бо це рендер-бекенд, необхідний у headless/Xvfb без GPU, і не є fingerprint-override; вони документуються як частина "display backend" категорії в design-коментарі.
- Прибирається залежність на bundled Chromium як дефолт для продакшн-профілів Workspace: `browserPath` або `channel: 'chrome'` обов'язкові для не-тестового режиму (Requirement 4.1). Тестовий режим (`disableXvfb`, інтеграційні тести) може лишити bundled Chromium — це явний прапорець, не дефолт.
- UID-перевірка (Requirement 10.3–10.4): на вході в `launchProfile` (чи ще раніше, при старті `SandboxManager`), `process.getuid?.() === 0` → кидає помилку без спроби запуску, лог з effective user/UID (Requirement 10.6–10.7).
- `chromiumSandbox: true` завжди передається в `launchPersistentContext`; будь-яке зовнішнє `--no-sandbox` у змінних середовища/конфігурації ігнорується — `args` будуються з фіксованого списку, що унеможливлює ін'єкцію (Requirement 10.2).

## Data Models

```ts
// sandbox/types.ts — доповнення

/** Ідентифікатор одного Workspace (одна людина = один постійний профіль). */
export type WorkspaceId = string;

export interface SandboxSnapshot {
  sessionId: SessionId;
  service: ServiceId;
  storageState: unknown;
  lastUrl: string;
  /** UTC ISO 8601 — коли storageState було захоплено (Req 3.5). */
  capturedAt: string;
}

/** Персистентна метадата профілю, що живе поряд із userDataDir. */
export interface ProfileMeta {
  workspaceId: WorkspaceId;
  /** UTC ISO 8601 — останнє підтверджене оновлення сесії в профілі (Req 3.3). */
  lastSessionUpdateAt: string;
}

export interface DiagnosticRecord {
  workspaceId: WorkspaceId;
  browserVersion: string | 'unavailable';
  driverName: string;
  driverVersion: string | 'unknown';
  launchArgs: string[]; // redacted values, original argument names
  profileId: string;
  pid: number | null;
  egressIp: string | null;
  step: string;
  errorText?: string;
  screenshot?: Buffer | null; // redacted or omitted
  createdAt: string;
}

export interface EgressCheck {
  ip: string | null;
  checkedAt: string;
}
```

- `ProfileMeta` зберігається у файлі `<profileDir>/.pmh-session-meta.json` поряд із `userDataDir`. Вибір "поряд", а не "всередині" `userDataDir`: Chrome очищує/переписує деякі внутрішні файли профілю; окремий файл з контрольованим форматом надійніший для JSON-парсингу і не конфліктує з Chrome.
- `WorkspaceId` замінює `ServiceId` як ключ усіх мап у `SandboxManager`, крім `openTransient`, що й далі ключується власним `profileKey` (поштові читачі не є Workspace).
- `DiagnosticRecord` — спільна форма для Requirement 11.8 (Diagnostic_Matrix) і Requirement 14.1 (звичайне діагностичне логування Browser_Session); обидва лог-шляхи заповнюють ту саму структуру, різниця лише в тому, куди вона пишеться (diagnostic-run файл проти звичайного логу).

## Correctness Properties

*Властивість — це характеристика або поведінка, яка повинна виконуватись у всіх допустимих виконаннях системи — тобто формальне твердження про те, що система має робити. Властивості є мостом між вимогами, зрозумілими людині, і машинно-перевірюваними гарантіями коректності.*

Нижче властивості вже пройшли рефлексію на надлишковість: пункти 1.1/1.10/4.2 об'єднані в Property 1 (чиста функція `profileDir`); пункти 1.6/1.8/2.2/2.7/2.10 об'єднані в Property 3–4 (`reconnectOrRestore`/lock mutual exclusion); пункти 3.3–3.4/3.11 об'єднані в Property 7; пункти 3.7–3.10 об'єднані в Property 8; пункти 5.1–5.4/5.8 об'єднані в Property 11–13 (кожен тип events — одна властивість, бо координати/порядок — це різні за формою, але однакові за духом перевірки); пункти 5.5–5.6 об'єднані в Property 14; пункти 2.9/5.11–5.12 об'єднані в Property 17; пункти 4.8/12.10–12.11 об'єднані в Property 19; пункти 14.3–14.6 об'єднані в Property 21.

### Property 1: Детермінована й ін'єктивна адреса профілю

*For any* ідентифікатор Workspace (включно з рядками, що містять символи поза `[A-Za-z0-9._-]`), повторні викликання `profileDir(workspaceId)` повертають той самий шлях, і для будь-яких двох ідентифікаторів, що відрізняються після санітизації, повертаються різні шляхи.

**Validates: Requirements 1.1, 1.10, 4.2**

### Property 2: Операції зі Stream_Connection не змінюють Workspace_Profile

*For any* вже відкритий `BrowserSandbox` і будь-яка послідовність операцій відкриття/закриття/помилки screencast-з'єднання (`ScreencastManager.open`/`close`/невдалий `input`), контент і метадані каталогу профілю (`userDataDir`, `.pmh-session-meta.json`) залишаються незмінними, а сам `BrowserSandbox` лишається відкритим.

**Validates: Requirements 1.3, 2.1**

### Property 3: Profile_Lock — взаємне виключення

*For any* Workspace і будь-яку кількість паралельних спроб запуску Browser_Session для нього, коли одна спроба вже тримає живий `Profile_Lock`, рівно одна спроба завершується успішним запуском Chrome, а всі інші відхиляються з помилкою, що називає Workspace, без виклику `launchPersistentContext`, і стан першої (успішної) спроби та її `Profile_Lock` лишаються незмінними.

**Validates: Requirements 1.5, 1.6**

### Property 4: `reconnectOrRestore` вибирає Reconnect тоді й лише тоді, коли сесія жива

*For any* Workspace, якщо для нього існує `BrowserSandbox` з живим процесом Chrome, `reconnectOrRestore` повертає `kind: 'reconnect'` і той самий об'єкт `BrowserSandbox` без повторного виклику `launchPersistentContext`; якщо запису немає або процес завершився, повертає `kind: 'restore'`, бере `Profile_Lock` і запускає Chrome рівно один раз.

**Validates: Requirements 2.2, 2.7**

### Property 5: Lock і профіль переживають будь-яку відмову запуску незмінними

*For any* точку відмови під час запуску (невдале `acquire` замка, помилка `launchPersistentContext`, або завершення вже запущеного процесу з будь-яким кодом/сигналом), після обробки відмови `Profile_Lock` для цього Workspace звільнений, повернена помилка називає Workspace і причину (коли відмова сталась до успіху), а вміст Workspace_Profile не змінений.

**Validates: Requirements 1.8, 1.9, 2.10**

### Property 6: Застарілий lock звільняється лише коли власник мертвий

*For any* комбінацію (hostname у lock-файлі, PID у lock-файлі, реальний стан цього PID), lock знімається тоді і лише тоді, коли hostname збігається з поточним і PID не відповідає живому процесу; в усіх інших випадках lock лишається недоторканим і `acquire` для живого власника відхиляється.

**Validates: Requirements 1.7**

### Property 7: Рішення restore/skip для `storageState` коректне і завжди логується

*For any* пару часових меток (мітка останнього оновлення сесії в профілі, мітка захоплення знімка) і прапорець `forceRestore`, та для будь-якого (валідного або пошкодженого) знімка `storageState`: якщо знімок пошкоджений/нечитабельний — профіль лишається незмінним і пишеться запис про відмову з причиною; інакше відновлення пропускається тоді і лише тоді, коли `!forceRestore` і мітка профілю пізніша за мітку знімка (у цьому разі профіль не змінюється і пишеться запис з обома мітками), а в усіх інших випадках знімок застосовується і пишеться запис з міткою та причиною відновлення.

**Validates: Requirements 3.3, 3.4, 3.11**

### Property 8: Знятий знімок завжди має валідну позначку часу

*For any* стан `BrowserSandbox` (довільний `lastUrl`, довільний вміст `storageState`), результат `snapshot().capturedAt` — це рядок у форматі UTC ISO 8601, який парситься у коректну дату, не старшу й не новішу за кілька секунд від моменту викликання `snapshot()`.

**Validates: Requirements 3.5**

### Property 9: Перевірка автентифікації завжди дає один з трьох результатів і не має побічних ефектів

*For any* комбінацію наявності/відсутності DOM-маркерів автентифікації (`logout`/`signout`/`profile`-селектори) і будь-яку затримку їх появи відносно таймауту перевірки, `probeAuthenticated` повертає рівно один з `{preserved, lost, timeout}`: `preserved`, якщо хоч один маркер з'явився в межах таймауту; `timeout`, якщо перевірка не встигла завершитись (ніколи не класифікується як `preserved`); `lost` в інших випадках; і в жодному з цих випадків не викликаються функції запису (`addCookies`, `registry.upsert`, зміна профілю).

**Validates: Requirements 3.7, 3.8, 3.9, 3.10**

### Property 10: Launch_Args завжди підмножина дозволеного закритого набору

*For any* Workspace і будь-який режим показу (`xvfb` чи `headless`), побудований масив `args` для `launchPersistentContext` складається лише з аргументів вікна/розміру, display-бекенду, придушення first-run та рендер-бекенду без GPU — жоден елемент не збігається з відомими fingerprint-override прапорами (`--user-agent`, `--lang`, і подібні) і масив не містить `--no-sandbox`.

**Validates: Requirements 4.3, 4.4, 10.2**

### Property 11: Клавіатурний ввід — рівно keydown+keyup у порядку, з тими самими даними

*For any* підтримувану клавішу (з `KEY_MAP` або поза ним) і будь-які модифікатори, `Screencast.input({kind:'key', ...})` викликає CDP рівно двічі: `rawKeyDown` потім `keyUp`, з однаковим `key`/`code`/віртуальним кодом у обох викликах, і без жодного додаткового CDP-виклику.

**Validates: Requirements 5.1, 5.8**

### Property 12: Клік/скрол/рух миші передаються без трансформації координат

*For any* подію типу `click`, `scroll` або `mousemove`/`mousedown`/`mouseup` з довільними цілими координатами, кнопкою і deltaX/deltaY, відповідні CDP-виклики (`mousePressed`+`mouseReleased` для click; `mouseWheel` для scroll; один виклик для move) несуть точно ті самі координати, кнопку і delta, що й вхідна подія, без додаткового зсуву чи масштабування.

**Validates: Requirements 5.2, 5.3, 5.8**

### Property 13: Драг — точна послідовність подій без втрати чи дублювання

*For any* послідовність з N точок руху (0 ≤ N ≤ 50) між початковою і кінцевою точкою драгу, `Screencast` надсилає рівно один `mousePressed` у початковій точці, потім N `mouseMoved` подій у тому самому порядку й з тими самими координатами, що надійшли, потім рівно один `mouseReleased` у кінцевій точці — без пропусків чи перестановок.

**Validates: Requirements 5.4, 5.8**

### Property 14: Вставка тексту — ідентичність до 10 000 символів, повна відмова після

*For any* рядок Unicode-тексту довжиною від 0 до 10 050 символів: якщо довжина ≤ 10 000, `Input.insertText` отримує рядок, що точно дорівнює вхідному (той самий порядок символів, без змін); якщо довжина > 10 000, `Input.insertText` не викликається взагалі і повертається помилка "текст занадто довгий".

**Validates: Requirements 5.5, 5.6**

### Property 15: Події вводу не буферизуються для replay після розриву

*For any* послідовність input-подій, надісланих через один `Screencast`, і будь-який момент його зупинки (`stop()`), жодна з цих подій не з'являється в CDP-викликах нового `Screencast`, створеного після повторного підключення — незалежно від того, скільки подій було "в польоті" на момент розриву.

**Validates: Requirements 5.9**

### Property 16: Невдала навігація не закриває сесію

*For any* помилку навігації (мережева, DNS, тайм-аут), яку кидає `page.goto` для будь-якого валідного URL, `sandbox.run({kind:'navigate', ...})` повертає `{ok: false, error: <непорожній текст>}`, а `BrowserSandbox` залишається відкритим (контекст не закривається) і доступним для повторної спроби.

**Validates: Requirements 6.5**

### Property 17: Охоронець повторної відправки форми — машина станів з трьома результатами

*For any* послідовність подій (`submit`, довільна кількість `reconnect`, довільна кількість спроб повторного `submit` до визначення результату, опційно `outcome: accepted | rejected | undetermined` або тайм-аут 30 с): кожна спроба повторного `submit`, що надходить до визначення результату першої відправки, відхиляється; після визначення результату (включно з `undetermined` після тайм-аута) система повідомляє поточний стан сторінки користувачу й не виконує автоматичний повторний `submit`.

**Validates: Requirements 2.9, 5.11, 5.12**

### Property 18: Перевірка Egress_IP — не більше 3 спроб, зупинка на першому успіху

*For any* послідовність результатів запиту до echo-ендпойнта довжиною від 1 до 5 (кожен результат — успіх з IP, тайм-аут або невалідна відповідь), `detectEgressIp` виконує не більше 3 звернень, повертає IP одразу після першого успішного результату (не виконуючи подальших спроб), і повертає `null` тоді і лише тоді, коли всі перші 3 спроби (або всі наявні, якщо їх менше 3) невдалі.

**Validates: Requirements 7.3**

### Property 19: Зміна Egress_IP виявляється точно, діагностичні поля ніколи не порожні

*For any* пару попереднього й нового значення Egress_IP (включно з `null` та однаковими рядками), повідомлення про зміну генерується тоді і лише тоді, коли обидва значення визначені й відрізняються рядково. Окремо: *for any* комбінацію необов'язкових діагностичних значень (версія Chrome, версія драйвера, назва драйвера, фактичні аргументи процесу), кожне з них або містить реальне значення, або явний маркер `unavailable`/`unknown` — ніколи порожній рядок і ніколи мовчазний задокументований дефолт.

**Validates: Requirements 7.5, 4.7, 4.8, 12.10, 12.11**

### Property 20: Порівняння сценаріїв Diagnostic_Matrix дозволене лише за рівно одну відмінність

*For any* дві конфігурації сценарію (кожна з полями driver, engine, fingerprintInjector, egressIp, profile, inputMethod) і для перевірки назви Driver_Candidate проти підтримуваного набору: порівняння дозволене тоді і лише тоді, коли конфігурації відрізняються рівно в одному з шести полів (інакше повертається помилка з переліком усіх відмінних факторів), а запуск з довільною назвою драйвера дозволений тоді і лише тоді, коли ця назва входить до підтримуваного набору.

**Validates: Requirements 11.11, 11.12, 12.2**

### Property 21: `Redactor` ніколи не пропускає секрет і завжди fail-closed

*For any* текст, що містить вставлені в довільних позиціях секретні значення (cookie, пароль, значення заголовка `Authorization`, одноразовий код), результат `redactText` не містить цих значень як підрядків, а повторне застосування `redactText` до вже редагованого тексту повертає той самий результат (ідемпотентність). *For any* збій обробки (вичерпання тайм-ауту 5 с або виняток) під час редагування скриншота чи лог-запису, функція повертає `ok: false`, не повертає і не зберігає оригінальний нередагований вміст, а викликач пише лише запис про невдачу редагування без вмісту відкинутого запису.

**Validates: Requirements 11.9, 11.10, 14.3, 14.4, 14.5, 14.6**

### Property 22: Guard проти запуску з root ніколи не пропускає UID 0

*For any* ціле значення effective UID (включно з 0, від'ємними та великими числами), перевірка перед запуском дозволяє запуск тоді і лише тоді, коли UID не дорівнює 0; при UID 0 повертається помилка, що явно називає заборону запуску від root, і Chrome не запускається.

**Validates: Requirements 10.4**

## Error Handling

| Ситуація | Поведінка |
|---|---|
| `Profile_Lock` вже тримає живий процес | `acquire` кидає `LockHeldError(workspaceId)`; `SandboxManager` не викликає `launchPersistentContext`; помилка повертається викликачу (оркестратор/`server.ts`) з іменем Workspace і текстом "profile in use". |
| `Profile_Lock`-файл застарів (PID мертвий або чужий host) | Знімається мовчки для викликача, але пишеться один `diagLog`-запис ("stale lock released"); запуск продовжується в межах того самого викликання, без додаткового очікування понад перевірку PID. |
| `launchPersistentContext` кидає виняток (у т.ч. sandbox не стартує) | `Profile_Lock`, якщо був узятий у цьому викликанні, звільняється в `finally`; помилка переформатовується з іменем Workspace і причиною; **без** повторної спроби з вимкненим `chromiumSandbox` (Requirement 10.5). |
| Процес Chrome завершується (крах, SIGTERM, нормальне закриття) | Обробник `exit`/`close` на `context`/`browser.process()` синхронно звільняє `Profile_Lock` і прибирає запис з `sandboxes`; наступний `reconnectOrRestore` для цього Workspace піде шляхом `restore`. |
| `reconnectOrRestore`/`attach` не може приєднатися до живої сесії (CDP-сесія не створюється) | Нова `Stream_Connection` закривається серверним шаром (`server.ts`), UI отримує `sandboxViewOpened { ok: false, reason }`; Workspace_Profile і сам `BrowserSandbox` не чіпаються. |
| `storageState`-знімок пошкоджений/нечитабельний (`JSON.parse` чи `addCookies` кидає) | `open()` ловить виняток локально (як і сьогодні `.catch(() => undefined)`), пише запис про відмову з причиною, продовжує з тим, що вже є в профілі — без падіння запуску. |
| Снапшот профілю новіший за `storageState`-знімок | Відновлення пропускається, пишеться запис з обома мітками; профіль не торкається. |
| `insertText` з текстом > 10 000 символів | CDP-виклик не виконується; `Screencast.input` повертає/емітить помилку `text-too-long`, яку `server.ts` транслює в повідомлення UI (новий тип події `sandboxInputError`, додається до `AgentToUi`). |
| `Stream_Connection` рветься під час вводу | Немостучена подія просто не надсилається (нема черги); наступне підключення стартує "з нуля" подій; UI показує індикатор втрати з'єднання на власному таймері (≤ 2 с), не чекаючи підтвердження від агента. |
| Повторний `submit` до визначення результату першого | Guard (Property 17) відхиляє спробу з помилкою "очікує результат попередньої дії"; після `undetermined` (тайм-аут 30 с) агент не повторює дію і надсилає запит на підтвердження користувачу. |
| Echo-ендпойнт недоступний 3 рази підряд | `detectEgressIp` повертає `{ip: null, checkedAt}`; `SandboxManager` пише запис про відмову, UI отримує нотифікацію "Egress IP unknown", `Browser_Session` продовжує працювати. |
| Egress_IP змінився між перевірками | Лог зі старим/новим значенням і `workspaceId`; UI-нотифікація надсилається протягом 5 с від виявлення (виявлення — за наступного планового `detectEgressIp`, а не за активним моніторингом траффіку). |
| Процес агента запущено з effective UID 0 | `SandboxManager` відмовляє в запуску на етапі `launchProfile`, не створюючи `BrowserSandbox`; лог містить "root not permitted", effective user і UID. |
| `Redactor` не встигає за 5 с або кидає виняток (скриншот) | Нередагований скриншот відкидається (не пишеться на диск); пишеться лог "redaction failed" з ідентифікатором сесії; `Browser_Session` продовжує роботу. |
| `Redactor` не може обробити лог-запис | Запис відкидається повністю (жодного фрагмента вмісту не потрапляє в лог); пишеться окремий запис "redaction failed", що називає сесію, але не містить вмісту відкинутого запису. |
| Невідома назва `Driver_Candidate` у конфігурації | Запуск діагностичного прогону відмовляється одразу, з помилкою, що називає непідтриману назву; попередньо сконфігурований драйвер лишається незмінним. |
| Порівняння двох сценаріїв Diagnostic_Matrix відрізняється більш ніж в одному факторі | Порівняння відхиляється з помилкою, що перелічує всі відмінні фактори; жоден прогон не стартує. |

## Testing Strategy

### Підхід

Поєднання unit-тестів (конкретні приклади, межові випадки, інтеграційні точки) і property-based тестів (універсальні властивості з розділу Correctness Properties). PBT тут застосовний: ключова логіка `sandbox/` — чисті функції або функції з детерміновано мокованими залежностями (lock-реєстр, CDP-клієнт, echo-fetch, redactor), для яких вхідний простір (рядки, часові метки, послідовності подій, числа) великий і реально приховує крайові випадки (unicode-довжини, конкурентні lock-спроби, порядок подій драгу).

**Бібліотека PBT:** `fast-check` (вже в `apps/agent/package.json` під `devDependencies`, інтегрований з `vitest`). Нові залежності не додаються.

**Мінімум ітерацій:** кожен property-тест конфігурується з `{ numRuns: 100 }` (або більше для вузьких доменів типу UID/boolean-комбінацій, де `fast-check` сам обмежує простір — тоді покриття гарантується exhaustively, але `numRuns: 100` все одно встановлюється для єдності конфігурації).

**Теги:** кожен property-тест має коментар безпосередньо над `fc.assert`/`it`:
```ts
// Feature: browser-session-reliability, Property 3: Profile_Lock — взаємне виключення
```

### Розподіл за компонентами

| Компонент | Unit-тести (приклади/межі) | Property-тести |
|---|---|---|
| `profileLock.ts` | застарілий lock з чужим hostname не знімається; успішний `release()` двічі (ідемпотентність) не кидає | Property 3, 5, 6 |
| `manager.ts` (`profileDir`, `launchProfile`, `reconnectOrRestore`) | фіксовані `launchOpts` (channel/headless/viewport) для одного workspaceId; `browser.newContext()` ніколи не викликається | Property 1, 2, 4, 10, 22 |
| `browserSandbox.ts` (`open`, `snapshot`) | `sessionStorage` відсутній у `storageState` (Req 3.6) | Property 7, 8, 9, 16 |
| `screencast.ts` (`Screencast.input`, `dispatchKey`) | фокус/поза фокусом — інтеграційний; keepAlive re-arm раз на 2с — unit з фейковими таймерами | Property 11, 12, 13, 14, 15 |
| `egress.ts` | один успішний запит без retry (щасливий шлях) | Property 18, 19 (частина Egress) |
| `redactor.ts` | конкретні приклади формату плейсхолдера | Property 21 |
| submit-guard (нова частина `orchestrator.ts`/`sandbox`) | приклад: submit → reconnect → один repeated submit → accepted | Property 17 |
| `diagnosticMatrix.ts` (новий, для Req 11–12) | фіксовані визначення сценаріїв A–F (Req 11.1–11.6) | Property 19 (driver/version formatting), Property 20 |
| Requirement 2.3, 2.5, 5.7, 6.1–6.3, 6.6, 7.1–7.2, 9.1–9.7, 10.1, 10.3, 10.5–10.7, 11.1–11.10, 11.13, 13.x, 14.1–14.2 | integration/smoke-тести з реальним або near-real Chrome (1–3 приклади на вимогу) | — (не PBT; дорогі або залежні від зовнішнього середовища/сервісів) |

### Інтеграційні й smoke-тести (не PBT)

- **Reconnect зберігає вкладки/активну вкладку/IP** (Req 2.3–2.5): 1 integration-тест з реальним `launchPersistentContext` на тимчасовому `userDataDir` — відкрити 2–3 вкладки, зімітувати розрив `Stream_Connection`, підключитись знову, перевірити стан.
- **Origin цільового сайту і стрім кадрів** (Req 6.1–6.3): 1–2 integration-тести проти локального тестового HTTP-сервера (не проти живого Gmail/Instagram), що перевіряють origin сторінки і надходження CDP-кадрів.
- **Мережевий стек без інтерсепції** (Req 9.1, 9.5–9.7): 1 integration-тест, що перевіряє відсутність зареєстрованих `route`-хендлерів і робочий redirect-chain на тестовому сервері.
- **Chrome sandbox / non-root** (Req 10.1, 10.3, 10.5–10.7): smoke-тести, що запускаються в CI один раз за прогон (не 100 ітерацій) — перевіряють, що процес стартує з `chromiumSandbox: true` і непривілейованим UID у відповідному середовищі.
- **Diagnostic_Matrix сценарії A–F проти Gmail/Instagram** (Req 11.1–11.10, 11.13): ручні/напівавтоматизовані прогони, що виконуються поза звичайним test-suite (дорогі, залежать від живих сайтів і стану акаунтів); результати фіксуються в `Diagnostic_Record`, а не в unit/property suite.
- **Gmail API OAuth** (Req 13.1–13.5): поза обсягом цього дизайну (окремий компонент); коли буде реалізований — integration-тести з мок OAuth-сервером.

### Чому деякі критерії не мають property-тестів

Вимоги на кшталт "Agent SHALL NOT call `element.click()`" (5.10), "Agent SHALL NOT proxy/rewrite target HTML" (6.4), "THE Agent SHALL NOT change Egress_Policy" (7.1, 7.4) — це негативні архітектурні обмеження: перевірка, що певний виклик/механізм відсутній у кодовій базі. Вони не варіюються залежно від вхідних даних, тож не формулюються як "для всіх X" властивість; вони покриваються одним статичним аудитом коду під час рев'ю плюс, де можливо, одним unit-тестом зі шпигуном, що фіксує відсутність викликів протягом типового сценарію.
