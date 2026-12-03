# Design Document: Сторінки Brand, Security і Registry

## Огляд

Веб-застосунок (`apps/web`: React 18, react-router 6, Vite) має сім етапів: Search, Plan, Prepare, Register, Brand, Security, Registry. Сторінка **Registry** уже реалізована (`RegistryPage`, `VaultItem`, безпечний експорт реєстру та одноразовий експорт облікових даних). Сторінки **Brand** (`/brand`) і **Security** (`/security`) зараз є лише `StageEmpty variant="soon"`, і саме це перевіряє `PlaceholderPages.test.tsx`.

Ця специфікація додає реальну функціональність. Обсяг узгоджено з користувачем:

- **Brand автоматизується агентом.** Користувач задає опис бренду, посилання та аватар (згенерований або власний) і бачить прев'ю до запуску. Після явного схвалення аватара агент по черзі відкриває налаштування профілю кожного вже зареєстрованого акаунта в його sandbox і заповнює їх через наявний decision pipeline. Статус `brandSetup` оновлюється окремо для кожного акаунта.
- **Security є лише чеклістом.** Агент не запускається. Для кожного акаунта сторінка показує рекомендації щодо 2FA та відновлення доступу, а користувач вручну позначає виконане. Статус `securitySetup` має джерело `manual`.
- **Registry** вже працює. Тут додається лише показ трьох незалежних статусів кожного акаунта та їх включення в безпечний експорт. Логіка паролів і експорту credentials не змінюється.

Незмінні інваріанти продукту (`docs/concept.md`): агент ніколи не вводить і не зберігає секрети (паролі, коди, 2FA, телефон), невдала перевірка не подається як успіх, перезавантаження не губить прогрес, `done` ставиться лише після підтвердження.

Мова реалізації: **TypeScript** (весь монорепозиторій `@pmh/core`, `apps/agent`, `apps/web` написаний на ньому).

## Результати дослідження коду

| Область | Що є зараз | Висновок для дизайну |
|---------|-----------|----------------------|
| Типи статусів | `@pmh/core`: `StatusKind = registration \| brandSetup \| securitySetup`, `StatusValue`, `AccountStatus`, `setStatus()` (змінює лише вказаний kind), `RegistryExport` з полем `statuses` | Типи готові. Нових типів статусів не потрібно. |
| Події протоколу | `AgentToUi.status {service, kind, value, source}`, `currentAction`, `needsHuman`; `UiToAgent.userCompleted`, `abort`; `UserDecision.acceptAvatar` | `status` уже підтримує `brandSetup`, але оркестратор конвеєра його не надсилає (лише старі драйвери для `registration`). Потрібна нова команда запуску. |
| Агент | `PipelineOrchestrator` (реєстрація по вузлах, sandbox на вузол з persistent-профілем workspace), `DecisionPipelineAgent` з `goal: 'login' \| 'register'`, `reconcile.ts` з `STAGES = [registration, brandSetup, securitySetup]`, `resumeStage: 'brandSetup'` для існуючих акаунтів | Етап `brandSetup` вже є в моделі відновлення, але жодного коду, що його виконує. Потрібна третя ціль `brand` у decision pipeline. |
| Форми sandbox | `FormActionCmd` має лише `fill`, `select`, `click`, `scroll` | Завантаження аватара потребує нової дії `upload` або передачі кроку користувачеві. |
| Профіль | `BrandProfile.shortDescription` (необов'язковий) передається в `facts.bio` | Опис можна брати за основу, але на сторінці Brand він редагується окремо. |
| Веб-стан | `LaunchContext` (localStorage `pmh.launch.v1`, секрети лише в пам'яті), `PipelineStatusContext` (вузли з подій `pipeline` та `pipelineNode`), `deriveStageStatus` (Brand/Security/Registry відкриваються після `registerRan`) | Додати контекст статусів акаунтів. Стан бренду зберігати в localStorage без секретів. |
| UI-набір | `StageHeader`, `StageEmpty`, `Card`, `Button`, `Input`, `Textarea`, `Checkbox`, `Badge`, `Chip`, `Toast`, `VaultItem`, `Reveal`/`Stagger`, `PipelineNode` | Нових примітивів не потрібно, лише сторінкові компоненти. |
| Registry | `RegistryPage`: рядки з `VaultItem`, експорт «safe» (посилання `pm://...` замість пароля) та «credentials» (CSV, лише пам'ять) | Готово. Додаємо статуси та виносимо побудову експорту в чисту функцію для тестування. |

## Межі та не-цілі

- Агент **не** вмикає 2FA, не змінює пароль, e-mail чи телефон, не вводить коди й не видаляє нічого. На сторінках налаштувань профілю він лише редагує публічні поля (ім'я, опис, посилання, аватар).
- Security не запускає агента й не відкриває sandbox. Посилання на сторінки налаштувань безпеки відкриваються користувачем у його браузері.
- Немає автоматичного генерування тексту опису через LLM. Опис вводить користувач.
- Немає хмарного сховища: аватар і чернетка бренду лишаються на машині користувача.
- Існуючі маршрути, `LaunchContext` для Search/Plan/Prepare/Register і поведінка експорту credentials не змінюються.

---

## Архітектура

```mermaid
graph TD
    subgraph Web["apps/web"]
        BP[BrandPage]
        SP[SecurityPage]
        RP[RegistryPage]
        BD[BrandDraftContext<br/>localStorage pmh.brand.v1]
        SC[SecurityChecklistContext<br/>localStorage pmh.security.v1]
        AS[AccountStatusContext<br/>reduce status events]
        PS[PipelineStatusContext<br/>nodes]
        AV[avatar: spec, svg, png]
        SG[securityGuidance catalog]
    end

    subgraph Core["packages/core"]
        BR[brand.ts<br/>validateBrandInput, normalizeLinks, brandApplied]
        TY[types.ts<br/>startBrandSetup]
    end

    subgraph Agent["apps/agent"]
        SV[server.ts routing]
        DD[DebugDriver]
        OR[PipelineOrchestrator.runBrandSetup]
        DP[DecisionPipelineAgent goal=brand]
        SB[BrowserSandbox upload]
    end

    BP --> BD
    BP --> AV
    BP -->|startBrandSetup, userCompleted, abort| SV
    SV --> DD --> OR --> DP --> SB
    OR -->|status, currentAction, needsHuman| AS
    BP --> AS
    BP --> PS
    SP --> SC
    SP --> SG
    SP --> PS
    SC --> AS
    RP --> AS
    RP --> PS
    BP --> BR
    OR --> BR
```

Поділ відповідальності:

- `@pmh/core` містить чисту логіку без React і Playwright: валідацію вводу бренду, нормалізацію посилань, перевірку «чи застосовано бренд» за видимим текстом сторінки та тип нової команди.
- `apps/agent` виконує Brand-прогін. Нові файли мінімальні, решта повторно використовує оркестратор.
- `apps/web` відповідає за введення, прев'ю аватара, показ прогресу, чекліст Security та статуси в Registry.

## Послідовність: Brand-прогін

```mermaid
sequenceDiagram
    participant U as Користувач
    participant B as BrandPage
    participant S as Agent server
    participant O as PipelineOrchestrator
    participant D as DecisionPipelineAgent
    participant X as Sandbox акаунта

    U->>B: Вводить опис, посилання, обирає аватар
    B->>B: validateBrandInput, прев'ю аватара
    U->>B: Схвалити аватар (acceptAvatar)
    U->>B: Запустити Brand setup
    B->>S: startBrandSetup(handle, brand, viewKeys)
    loop кожен акаунт зі статусом registration done
        O-->>B: status brandSetup inProgress
        O->>X: відкрити налаштування профілю (профіль workspace)
        alt сесія не авторизована
            O-->>B: needsHuman (credentials)
            U->>B: Увійшов(ла) у live view, натискає "Готово"
            B->>S: userCompleted(brand:viewKey)
        end
        O->>D: run(goal=brand, facts: bio, links, avatar)
        D->>X: fill, upload або передача кроку користувачу, click Save
        O->>X: перезавантажити сторінку, visibleText
        alt brandApplied = true
            O-->>B: status brandSetup done (platform/browser)
        else не підтверджено
            O-->>B: status brandSetup failed або needsHuman
        end
    end
```

## Компоненти та інтерфейси

### Компонент 1: `packages/core/src/brand.ts` (нова чиста логіка)

```typescript
export const BRAND_DESCRIPTION_MAX = 500;
export const BRAND_LINKS_MAX = 5;
export const BRAND_LINK_MAX_LENGTH = 2048;
export const AVATAR_MAX_BYTES = 512 * 1024;
export const AVATAR_MIME_TYPES = ['image/png', 'image/jpeg'] as const;

export type AvatarMime = (typeof AVATAR_MIME_TYPES)[number];

/** Аватар, схвалений користувачем (UserDecision acceptAvatar = true). */
export interface BrandAvatar {
  mime: AvatarMime;
  /** base64 без префікса data:. Декодований розмір не більше AVATAR_MAX_BYTES. */
  dataBase64: string;
  source: 'generated' | 'custom';
}

export interface BrandSetupInput {
  /** Відображуване ім'я. Порожнє означає не змінювати. */
  displayName?: string;
  /** Опис, 1..BRAND_DESCRIPTION_MAX символів після trim. */
  description: string;
  /** Лише https-посилання, без дублікатів, до BRAND_LINKS_MAX. */
  links: string[];
  /** Присутній тільки якщо користувач схвалив аватар. */
  avatar?: BrandAvatar;
}

/** Повертає список проблем (порожній = ок), за зразком validateProfile. */
export function validateBrandInput(input: Partial<BrandSetupInput> | undefined): string[];

/** trim, прибирає порожні та дублікати (порівняння без урахування регістру хоста), зберігає порядок. */
export function normalizeLinks(raw: readonly string[]): string[];

/** Приймає лише http(s) URL з хостом без облікових даних (user:pass@). */
export function isAllowedLink(url: string): boolean;

/**
 * Чи видно на сторінці після збереження застосований бренд.
 * true, якщо видимий текст містить перші 40 символів опису (нормалізовані пробіли, без урахування регістру)
 * і кожен введений хост посилання.
 */
export function brandApplied(visibleText: string, input: BrandSetupInput): boolean;

/** Розмір декодованого base64 без повного декодування. */
export function base64DecodedSize(b64: string): number;
```

### Компонент 2: протокол (`packages/core/src/types.ts`)

```typescript
// UiToAgent: додається один варіант
| {
    type: 'startBrandSetup';
    handle: Handle;
    brand: BrandSetupInput;
    /** viewKey акаунтів, для яких запустити. Лише вузли зі статусом done. */
    viewKeys: ServiceId[];
  }
```

Решта повторно використовує наявні повідомлення:

| Потреба | Повідомлення | Примітка |
|---------|--------------|----------|
| Статус `brandSetup` акаунта | `AgentToUi.status` з `service = viewKey`, `kind = 'brandSetup'` | `source: { kind: 'platform', via: 'browser' }` |
| Опис поточної дії | `currentAction` з `taskId = brand:<viewKey>` | Текст без секретів |
| Потрібна людина | `needsHuman` з `taskId = brand:<viewKey>` | `reason`: `credentials` (не авторизовано), `challenge`, `captcha`, `consent` |
| Користувач виконав крок | `userCompleted` з `taskId = brand:<viewKey>` | Сервер маршрутизує префікс `brand:` в оркестратор |
| Зупинка | `abort` з `taskId = brand:<viewKey>` | Те саме |
| Помилка | `error` | `taskId = brand:<viewKey>` |

Рішення про аватар (`acceptAvatar`) приймається в UI до відправки. Якщо `avatar` відсутній у `brand`, агент аватар не чіпає. Окремого повідомлення `userDecision` для цього не потрібно.

### Компонент 3: агент (`apps/agent`)

```typescript
// pipeline/orchestrator.ts
class PipelineOrchestrator {
  /**
   * Послідовно виконує brandSetup для переданих акаунтів.
   * Не запускає вузол, якщо registration для нього не done.
   */
  runBrandSetup(handle: Handle, prep: PreparationConfig, brand: BrandSetupInput, viewKeys: ServiceId[]): Promise<void>;
}

// pipeline/decision/pipeline.ts
// extra.goal розширюється: 'login' | 'register' | 'brand'
// facts для brand: bio, links, displayName, avatar: 'attached' | 'none' (без байтів у промпті)

// pipeline/brandSettings.ts (новий файл)
/** Відомі сторінки редагування профілю за service id. Невідомий сервіс повертає undefined. */
export const BRAND_SETTINGS_URLS: Readonly<Record<ServiceId, string>>;

// sandbox/browserSandbox.ts
type FormActionCmd =
  | /* існуючі fill | select | click | scroll */
  | { kind: 'upload'; ref: string; file: 'avatar' };
```

Відповідальності:

- `runBrandSetup` бере sandbox вузла з того ж workspace-профілю (сесія залишається авторизованою), відкриває `BRAND_SETTINGS_URLS[service]` або останній відомий URL вузла.
- Якщо сесія не авторизована (`authCheck`), вузол переходить у `needsHuman (credentials)`, агент пароль не вводить і чекає `userCompleted`.
- Планувальник для `goal=brand` отримує заборону змінювати пароль, e-mail, телефон, 2FA, налаштування безпеки та видаляти акаунт. Це додається до `PLANNER_SYSTEM_PROMPT` і перевіряється статичним compliance-тестом.
- `upload` записує аватар із пам'яті у тимчасовий файл у `dataDir`, викликає `setInputFiles` на знайденому `input[type=file]` і видаляє файл після дії. Якщо на сторінці немає file-input, агент передає крок користувачеві (`needsHuman`, `consent`) з інструкцією «завантажте аватар вручну», а UI дає кнопку «Завантажити аватар».
- Після збереження сторінка перезавантажується, і `brandApplied(visibleText, brand)` вирішує між `done` та `failed`.

### Компонент 4: `apps/web` стан

```typescript
// state/BrandDraftContext.tsx: localStorage 'pmh.brand.v1'
export interface BrandDraft {
  displayName: string;
  description: string;
  links: string[];
  /** Параметри згенерованого аватара. Піксельні дані не зберігаються. */
  avatar: { mode: 'generated'; spec: AvatarSpec } | { mode: 'custom' } | { mode: 'none' };
  /** true після явного схвалення поточного аватара. Скидається при будь-якій зміні аватара. */
  avatarAccepted: boolean;
}
// Власне завантажене зображення живе лише в пам'яті (як credentials).

// state/AccountStatusContext.tsx: localStorage 'pmh.accountStatus.v1'
export type AccountStatusMap = Record<string /* viewKey */, Partial<Pick<AccountStatus, 'brandSetup'>>>;
export function applyStatusEvent(map: AccountStatusMap, e: AgentToUi): AccountStatusMap; // чистий редʼюсер
export function accountStatuses(
  node: PipelineNodeView,
  agentMap: AccountStatusMap,
  security: SecurityChecklistState,
): AccountStatus; // три незалежні статуси

// state/SecurityChecklistContext.tsx: localStorage 'pmh.security.v1'
export type SecurityChecklistState = Record<string /* viewKey */, Record<SecurityItemId, boolean>>;
```

Усі три сховища скидаються разом із `LaunchContext.reset()`.

### Компонент 5: аватар (`apps/web/src/stages/brand/avatar.ts`)

```typescript
export interface AvatarSpec {
  initials: string;       // 1..2 символи з handle
  hue: number;            // [0, 360)
  shape: 'circle' | 'rounded' | 'square';
  pattern: 'sigil' | 'rings' | 'plain';
}

export function generateAvatarSpec(handle: string, variant: number): AvatarSpec; // детермінована
export function avatarSvg(spec: AvatarSpec): string;                             // SVG-рядок 512x512
export function rasterizeAvatar(svg: string, size?: number): Promise<BrandAvatar>; // canvas -> PNG
export function validateAvatarFile(file: { type: string; size: number }): string | null;
```

### Компонент 6: сторінка Brand

```typescript
export function BrandPage(): JSX.Element;
```

Стани сторінки:

| Умова | Показ |
|-------|-------|
| Немає жодного вузла `done` | `StageEmpty variant="locked"` з кнопкою «Перейти до реєстрації» (`/launch`) |
| Є вузли `done`, бренд не запущено | Форма (ім'я, опис із лічильником, посилання, блок аватара), список акаунтів із чекбоксами вибору, кнопка «Запустити Brand setup» |
| Прогін триває | Картки акаунтів зі статусом `brandSetup`, дією агента (`currentAction`), кнопками «Готово»/«Зупинити» для `needsHuman` |
| Агент офлайн | Попередження (`useAgent().status`), кнопка запуску вимкнена, форму редагувати можна |

Блок аватара: перемикач «Згенерувати / Завантажити», кнопка «Інший варіант», прев'ю з `avatarSvg`, чекбокс «Схвалюю цей аватар». Кнопка запуску неактивна, поки аватар не схвалений або не вибрано «Без аватара».

### Компонент 7: сторінка Security

```typescript
export type SecurityItemId = 'twoFactor' | 'recovery' | 'backupCodes' | 'sessions' | 'uniquePassword';

export interface SecurityItem {
  id: SecurityItemId;
  title: string;
  hint: string;
  /** required входить у визначення done. */
  required: boolean;
}

export interface SecurityGuidance {
  items: SecurityItem[];
  /** Сторінка налаштувань безпеки, якщо відома. Відкривається користувачем у новій вкладці. */
  settingsUrl?: string;
}

/** foundation:email, foundation:registrar, domain:*, відомі сервіси та загальний випадок. */
export function guidanceFor(viewKey: string, kind: PipelineKind): SecurityGuidance;

export function deriveSecurityStatus(
  guidance: SecurityGuidance,
  checked: Partial<Record<SecurityItemId, boolean>>,
  now: number,
): StatusDetail;
```

Правила `deriveSecurityStatus`: жоден пункт не позначений дає `notStarted`; позначено частину обов'язкових дає `inProgress`; позначено всі обов'язкові дає `done`. Джерело завжди `{ kind: 'manual' }`.

Сторінка: список акаунтів (вузли зі статусом `done`; e-mail і реєстратор включно), на кожен картка з чеклістом (`Checkbox`), прогрес `N з M`, посилання «Відкрити налаштування безпеки» (`target="_blank" rel="noopener noreferrer"`), живий регіон оголошує зміну прогресу.

### Компонент 8: Registry (зміни)

```typescript
// stages/registry/safeRegistry.ts (винесено з RegistryPage)
export interface SafeRegistryRow {
  service: string;
  label: string;
  login: string;
  hasPassword: boolean;
  statuses: { registration: StatusValue; brandSetup: StatusValue; securitySetup: StatusValue };
}

export function buildSafeRegistry(handle: string, rows: SafeRegistryRow[], now: Date): {
  brand: string;
  exportedAt: string;
  accounts: Array<{
    service: string; name: string; login: string;
    passwordRef: string | null;
    statuses: { registration: StatusValue; brandSetup: StatusValue; securitySetup: StatusValue };
  }>;
};
```

Додається ряд із трьох значків статусу в кожен запис реєстру (текст + іконка, не лише колір). Експорт credentials не змінюється.

## Моделі даних

### Мапінг статусу вузла в `registration`

| `PipelineNodeView.status` | `StatusValue` |
|---------------------------|---------------|
| `queued`, `opening` | `notStarted` |
| `working`, `waitingForAgent`, `unverified` | `inProgress` |
| `needsHuman`, `needsConfig` | `needsHuman` |
| `done` | `done` |
| `failed` | `failed` |

### Правила валідації

- `description`: після trim довжина від 1 до 500 символів.
- `links`: від 0 до 5, кожне через `isAllowedLink` (лише `http`/`https`, є хост, без `user:pass@`), довжина до 2048, без дублікатів після нормалізації.
- `avatar`: `mime` ∈ {`image/png`, `image/jpeg`}, декодований розмір не більше 512 КіБ, вставляється лише коли `avatarAccepted`.
- `viewKeys`: непорожній список; агент пропускає ключі, яких немає в конвеєрі, і вузли без `registration = done`.

## Алгоритми

### Brand-прогін в оркестраторі

```pascal
ALGORITHM runBrandSetup(handle, prep, brand, viewKeys)
INPUT: handle, prep, brand of type BrandSetupInput, viewKeys list
OUTPUT: none (подіями status/currentAction/needsHuman)

BEGIN
  IF validateBrandInput(brand) IS NOT EMPTY THEN
    send error(taskId = "brand", reason)
    RETURN
  END IF

  FOR each key IN viewKeys DO
    ASSERT stop flag is observed between accounts
    node <- nodes.find(viewKey = key)
    IF node IS NULL OR status(node) != done THEN
      CONTINUE                                  // нічого не відправляємо, статус не вигадуємо
    END IF

    taskId <- "brand:" + key
    send status(key, brandSetup, inProgress, platform/browser)
    sandbox <- open sandbox with workspace profile of node
    url <- BRAND_SETTINGS_URLS[service(node)] OR lastKnownUrl(node)
    navigate(sandbox, url)

    IF NOT authenticated(sandbox) THEN
      send needsHuman(taskId, credentials, "Увійдіть у live view і натисніть Готово")
      send status(key, brandSetup, needsHuman)
      WAIT userCompleted(taskId) OR abort(taskId)
    END IF

    outcome <- DecisionPipelineAgent.run(goal = brand, facts = brandFacts(brand))
    CASE outcome OF
      completed:
        reload(sandbox)
        IF brandApplied(visibleText(sandbox), brand) THEN
          send status(key, brandSetup, done, platform/browser)
        ELSE
          send status(key, brandSetup, failed)
        END IF
      handoff, consentRequired, noKey:
        send needsHuman(...) and status needsHuman
      rateLimited:
        send status(key, brandSetup, failed)
    END CASE
  END FOR
END
```

**Передумови:**
- `brand` пройшов `validateBrandInput`.
- Для кожного `key` існує вузол конвеєра з `status = done`.

**Післяумови:**
- Для акаунта `done` ставиться тільки коли `brandApplied` повернув `true` після перезавантаження сторінки.
- Статуси `registration` і `securitySetup` акаунта не змінюються.
- Паролі, коди та телефон не з'являються в подіях, логах і промпті.

**Інваріант циклу:** акаунти, що вже оброблені, мають фінальний статус (`done`, `failed` або `needsHuman`), необроблені не змінювалися.

### Визначення статусу Security

```pascal
ALGORITHM deriveSecurityStatus(guidance, checked, now)
INPUT: guidance of type SecurityGuidance, checked map, now
OUTPUT: StatusDetail

BEGIN
  required <- items IN guidance.items WHERE required = true
  doneRequired <- COUNT item IN required WHERE checked[item.id] = true
  anyChecked <- EXISTS item IN guidance.items WHERE checked[item.id] = true

  IF required IS NOT EMPTY AND doneRequired = LENGTH(required) THEN
    value <- done
  ELSE IF anyChecked THEN
    value <- inProgress
  ELSE
    value <- notStarted
  END IF

  RETURN { value, source: manual, updatedAt: now }
END
```

**Післяумови:** `done` тоді й лише тоді, коли відмічено всі обов'язкові пункти; джерело завжди `manual`.

## Приклад використання

```typescript
// Валідація й нормалізація
const brand: BrandSetupInput = {
  description: 'Нічна Сова: кава та тиша',
  links: normalizeLinks([' https://nightjar.com ', 'https://nightjar.com']),
};
validateBrandInput(brand); // []

// Аватар: прев'ю, схвалення, запуск
const spec = generateAvatarSpec('nightjar', 0);
const svg = avatarSvg(spec);                // показується у прев'ю
const avatar = await rasterizeAvatar(svg);  // PNG base64 після схвалення
send({ type: 'startBrandSetup', handle: 'nightjar', brand: { ...brand, avatar }, viewKeys: ['github', 'x'] });

// Статуси на сторінці
useAgent((e) => setMap((m) => applyStatusEvent(m, e)));

// Security
const g = guidanceFor('github', 'service');
deriveSecurityStatus(g, { twoFactor: true, recovery: true }, Date.now()); // done, якщо required = twoFactor, recovery
```

## Обробка помилок

### Сценарій 1: агент офлайн
**Умова:** `useAgent().status !== 'online'` на сторінці Brand.
**Відповідь:** показується попередження з командою запуску агента, кнопка запуску вимкнена. Чернетка зберігається.
**Відновлення:** при поверненні `online` кнопка стає активною, повідомлення відправлене лише після явного натискання.

### Сценарій 2: сесія акаунта не авторизована
**Умова:** `authCheck` не знаходить ознак входу в sandbox.
**Відповідь:** `needsHuman (credentials)` з інструкцією увійти у live view. Агент пароль не вводить.
**Відновлення:** користувач натискає «Готово» (`userCompleted`), агент перевіряє авторизацію ще раз.

### Сценарій 3: немає поля завантаження файлу
**Умова:** після пошуку на сторінці немає `input[type=file]`.
**Відповідь:** `needsHuman (consent)` з інструкцією завантажити аватар вручну, у UI доступна кнопка «Завантажити аватар».
**Відновлення:** після `userCompleted` агент продовжує з наступних полів.

### Сценарій 4: зміни не підтверджені
**Умова:** `brandApplied` повертає `false` після перезавантаження.
**Відповідь:** `status brandSetup failed`. «Успіх» не вигадується.
**Відновлення:** користувач може повторити запуск для цього акаунта.

### Сценарій 5: помилка валідації вводу
**Умова:** опис порожній або довший за 500 символів, невалідне посилання, великий файл аватара.
**Відповідь:** повідомлення біля поля, кнопка запуску неактивна. Агент додатково валідує й відповідає `error`.

### Сценарій 6: перезавантаження сторінки під час прогону
**Відповідь:** чернетка та статуси відновлюються з localStorage, UI відправляє `pipelineSync`. Незавершений прогін не продовжується автоматично, користувач запускає його знову для акаунтів без `done`.

### Сценарій 7: сховище недоступне
**Відповідь:** стан працює лише в пам'яті, жодних винятків не показується (як у `LaunchContext`).

## Стратегія тестування

### Модульні тести

- `PlaceholderPages.test.tsx` видаляється, замість нього: `BrandPage.test.tsx`, `SecurityPage.test.tsx` (стани locked, форма, прогрес, офлайн, чекліст) та доповнення `RegistryPage.test.tsx` (значки статусів).
- Агент: `brandSettings`, `runBrandSetup` на фейковому sandbox (done, не авторизовано, немає file-input, `brandApplied=false`), маршрутизація `brand:` у `server.ts`, статичний compliance-тест забороненого для `goal=brand`.
- Аватар: `validateAvatarFile` на межах, прев'ю створюється без мережі, `URL.revokeObjectURL` викликається при заміні.

### Property-based тести

**Бібліотека:** `fast-check` (вже у `apps/web`; додати в `packages/core` та `apps/agent`, якщо ще немає). Мінімум 100 ітерацій на властивість. Кандидати (формальний список з посиланнями на вимоги додається після вимог):

- `normalizeLinks`: ідемпотентність, без дублікатів, збереження порядку.
- `validateBrandInput` і `isAllowedLink`: відхиляє схеми не `http(s)`, `user:pass@`, порожній опис, перевищення довжин.
- `brandApplied`: істинний після підстановки опису й хостів у довільний текст, хибний при відсутності опису.
- `generateAvatarSpec`: детермінованість, `hue ∈ [0, 360)`, `initials` має 1..2 символи; `avatarSvg` містить валідний `viewBox` і не містить `<script>`.
- `applyStatusEvent`: подія `brandSetup` не змінює інші види статусів і інші акаунти (незалежність статусів).
- `deriveSecurityStatus`: монотонність (додавання відмітки не знижує статус), `source = manual`.
- `buildSafeRegistry`: серіалізований JSON не містить жодного пароля з довільно згенерованих облікових даних.
- Серіалізація чернетки бренду в localStorage: round-trip `parse(serialize(x)) = x`.

### Інтеграційні тести

- Веб: `BrandPage` з фейковим `AgentProvider`: схвалення аватара перед запуском, відправка `startBrandSetup` з очікуваним корисним навантаженням, оновлення карток за подіями `status`.
- Агент: WebSocket-тест, що `startBrandSetup` доходить до оркестратора, а `userCompleted` з `brand:` не потрапляє в старий `onUserCompleted`.

## Продуктивність

- Сторінки вже завантажуються ліниво. Нова логіка аватара (canvas) підключається динамічно лише на `/brand`, бюджет бандла перевіряється `scripts/check-budgets.mjs`.
- PNG аватара генерується один раз після схвалення, розмір 512×512, до 512 КіБ.
- Повідомлення `startBrandSetup` з аватаром до ~700 КіБ у base64, що менше за ліміти WebSocket за замовчуванням, але сервер відхиляє більші.

## Безпека

- Секрети (паролі, коди, 2FA, телефон) не передаються в `startBrandSetup`, не потрапляють у промпт чи логи; `redactor` застосовується до нових подій.
- Промпт `goal=brand` явно забороняє змінювати налаштування безпеки та облікові дані, а також видаляти акаунт.
- Посилання користувача валідуються (`isAllowedLink`): без `javascript:`, `data:`, облікових даних у URL.
- Зовнішні посилання Security відкриваються з `rel="noopener noreferrer"`.
- Тимчасовий файл аватара створюється в `dataDir` з обмеженими правами й видаляється одразу після дії.
- Експорт Registry лишається без паролів, у ньому додаються тільки значення статусів.

## Залежності

- Нових зовнішніх бібліотек не потрібно. `fast-check`, `vitest`, `@testing-library/*` уже використовуються.
- Залежить від: `@pmh/core` (типи статусів), `PipelineOrchestrator` та `DecisionPipelineAgent` (агент), `useAgent`/`PipelineStatusContext`/`LaunchContext` (веб), UI-набору `apps/web/src/ui`.

## Припущення та відкриті питання

1. `BRAND_SETTINGS_URLS` початково охопить невелику кількість сервісів із добре відомими сторінками профілю. Для решти агент стартує з останнього відомого URL вузла.
2. Підтримка `upload` у `BrowserSandbox` додається в цій роботі. Якщо вона виявиться нестабільною на конкретному сервісі, спрацьовує ручний режим із Сценарію 3.
3. Показ статусів у Registry та їх включення в експорт додано як мінімальну інтеграцію, оскільки сторінка Registry вже готова. Це легко прибрати окремо.
