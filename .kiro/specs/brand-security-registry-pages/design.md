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

## Correctness Properties

*Властивість — це характеристика або поведінка, яка має виконуватися для всіх допустимих виконань системи. Властивості формують мостик між читабельною специфікацією та перевіряються автоматично тестами property-based testing.*

### Property 1: Опис поза межами довжини завжди дає проблему валідації

Для будь-якого рядка опису, який після видалення пробілів на краях має довжину 0 або довжину більшу за 500 символів, `validateBrandInput` повертає непорожній список проблем, що містить проблему, пов'язану з полем опису.

**Validates: Requirements 2.1**

### Property 2: Перевищення кількості посилань завжди дає проблему валідації

Для будь-якого списку посилань довжиною більше 5, `validateBrandInput` повертає непорожній список проблем, що містить проблему, пов'язану з полем посилань.

**Validates: Requirements 2.2**

### Property 3: `isAllowedLink` відхиляє недозволені схеми, облікові дані в URL та надто довгі посилання

Для будь-якого рядка URL зі схемою, відмінною від `http` або `https`, `isAllowedLink` повертає `false`. Для будь-якого `http`/`https` URL, що містить облікові дані у вигляді `user:pass@`, `isAllowedLink` повертає `false`. Для будь-якого інакше валідного `http`/`https` URL, подовженого до довжини більшої за 2048 символів, `isAllowedLink` повертає `false`.

**Validates: Requirements 2.3, 2.4, 2.5**

### Property 4: Валідний ввід бренду не має проблем

Для будь-якого `BrandSetupInput`, що задовольняє всі правила (опис 1..500 символів після trim, до 5 унікальних дозволених посилань, коректний або відсутній аватар), `validateBrandInput` повертає порожній список проблем.

**Validates: Requirements 2.6**

### Property 5: `normalizeLinks` ідемпотентна, прибирає дублікати й зберігає порядок

Для будь-якого списку рядків посилань `normalizeLinks(normalizeLinks(x))` дорівнює `normalizeLinks(x)` (ідемпотентність); результат не містить дублікатів після нормалізації регістру хоста; порядок елементів результату відповідає порядку першої появи у вхідному списку.

**Validates: Requirements 2.7**

### Property 6: `generateAvatarSpec` детермінована й у межах діапазонів

Для будь-яких `handle` і `variant` два послідовні викликі `generateAvatarSpec(handle, variant)` повертають однакову специфікацію. Для будь-якого результату `hue` належить проміжку `[0, 360)`, а `initials` має довжину від 1 до 2 символів.

**Validates: Requirements 3.2, 3.3**

### Property 7: `avatarSvg` завжди повертає безпечний SVG з `viewBox`

Для будь-якого `AvatarSpec`, згенерованого `generateAvatarSpec`, рядок, що повертає `avatarSvg`, містить атрибут `viewBox` і не містить підрядка `<script`.

**Validates: Requirements 3.4**

### Property 8: `validateAvatarFile` відхиляє недозволений тип і завеликий розмір

Для будь-якого файлу з `type`, що не входить у `AVATAR_MIME_TYPES`, `validateAvatarFile` повертає непорожнє повідомлення про тип. Для будь-якого файлу дозволеного типу з `size` більшим за 512 КіБ, `validateAvatarFile` повертає непорожнє повідомлення про розмір.

**Validates: Requirements 3.5, 3.6**

### Property 9: Зміна аватара завжди скидає схвалення

Для будь-якого стану `BrandDraft` із `avatarAccepted = true`, застосування дії зміни аватара (генерація нового варіанта, перемикання режиму або завантаження власного файлу) завжди призводить до стану з `avatarAccepted = false`.

**Validates: Requirements 3.7**

### Property 10: Повідомлення `startBrandSetup` включає аватар лише після схвалення

Для будь-якого `BrandDraft`, якщо `avatarAccepted = false`, побудоване поле `brand.avatar` у повідомленні `startBrandSetup` відсутнє; якщо `avatarAccepted = true` і аватар визначений, поле `brand.avatar` присутнє і відповідає поточному аватару чернетки.

**Validates: Requirements 4.2**

### Property 11: Невалідний ввід ніколи не відкриває sandbox

Для будь-якого `BrandSetupInput`, для якого `validateBrandInput` повертає непорожній список проблем, виклик `runBrandSetup` з цим вводом ніколи не викликає відкриття sandbox для жодного акаунта та завжди призводить до повідомлення `error`.

**Validates: Requirements 4.3**

### Property 12: Обробка акаунтів послідовна, пропускає невідомі та неготові вузли, зберігає фінальні статуси необроблених

Для будь-якого списку вузлів конвеєра і будь-якого списку `viewKeys`, `runBrandSetup` звертається до sandbox для ключів у тому самому порядку, що й у вхідному списку `viewKeys`; для кожного ключа, якому не відповідає жоден вузол або чий вузол не має `registration = done`, жодна подія статусу не надсилається; акаунти, обробка яких ще не почалася, залишають свій попередній статус `brandSetup` без змін, доки до них не дійде черга.

**Validates: Requirements 4.4, 4.5, 13.5**

### Property 13: Маршрутизація за префіксом `taskId`

Для будь-якого `taskId`, що починається з префікса `brand:`, вхідні повідомлення `userCompleted` та `abort` з цим `taskId` маршрутизуються в обробник Brand-прогону Orchestrator, а не в обробник реєстрації. Для будь-якого `taskId`, що не починається з `brand:`, повідомлення маршрутизуються в існуючий обробник реєстрації.

**Validates: Requirements 4.7**

### Property 14: Неавторизована сесія завжди призводить до `needsHuman (credentials)` без введення секретів

Для будь-якого акаунта, чий sandbox повертає неавторизовану сесію (`authCheck = false`), Orchestrator завжди надсилає `needsHuman` із причиною `credentials` та статус `brandSetup = needsHuman`, і жодна команда введення пароля чи коду не генерується.

**Validates: Requirements 5.1**

### Property 15: Тимчасовий файл аватара видаляється після дії `upload`

Для будь-якого валідного `BrandAvatar` виконання дії `upload` завжди залишає файлову систему `dataDir` у стані без тимчасового файлу аватара після завершення дії (незалежно від успіху чи провалу самої дії).

**Validates: Requirements 6.3**

### Property 16: Факти промпту ніколи не містять байтів аватара

Для будь-якого `BrandSetupInput` з визначеним `avatar`, факти, що передаються в `DecisionPipelineAgent` для `goal = brand`, містять поле `avatar` зі значенням `'attached'` і не містять `dataBase64` чи будь-яких байтів зображення. Для будь-якого `BrandSetupInput` без `avatar` факти містять `avatar: 'none'`.

**Validates: Requirements 6.4**

### Property 17: `brandApplied` істинна тоді й лише тоді, коли текст містить опис і всі хости

Для будь-якого `BrandSetupInput` і будь-якого тексту сторінки, побудованого шляхом вставлення перших 40 символів опису (з нормалізацією пробілів, без урахування регістру) та хостів усіх посилань у довільний навколишній текст, `brandApplied` повертає `true`. Якщо з такого тексту прибрати опис або хоч один хост посилання, `brandApplied` повертає `false`.

**Validates: Requirements 7.2**

### Property 18: Статус `brandSetup` акаунта точно відображає результат перевірки

Для будь-якого результату `brandApplied` на перезавантаженій сторінці: якщо результат `true`, Orchestrator надсилає `status` з `brandSetup = done` і джерелом `platform/browser`; якщо результат `false`, Orchestrator надсилає `status` з `brandSetup = failed`. В обох випадках статуси `registration` і `securitySetup` того самого акаунта залишаються незмінними.

**Validates: Requirements 7.3, 7.4, 7.6**

### Property 19: `applyStatusEvent` змінює лише вказаний вид статусу вказаного акаунта

Для будь-якої мапи статусів акаунтів і будь-якої події `status` із конкретним `service` (viewKey) і `kind`, результат `applyStatusEvent` відрізняється від вхідної мапи щонайбільше в полі `[service][kind]`; значення для всіх інших акаунтів і всіх інших видів статусу того самого акаунта залишаються рівними відповідним значенням у вхідній мапі.

**Validates: Requirements 8.2, 8.3**

### Property 20: Round-trip серіалізації `BrandDraft`

Для будь-якого валідного значення `BrandDraft` серіалізація в JSON з наступною десеріалізацією повертає значення, еквівалентне вихідному. Для чернетки з режимом аватара `generated` серіалізований результат містить лише поля `AvatarSpec` і не містить піксельних даних зображення.

**Validates: Requirements 9.2, 9.3**

### Property 21: Round-trip серіалізації чекліста Security

Для будь-якого валідного значення `SecurityChecklistState` серіалізація в JSON з наступною десеріалізацією повертає значення, еквівалентне вихідному.

**Validates: Requirements 10.4**

### Property 22: Прогрес чекліста Security обчислюється коректно

Для будь-якого `SecurityGuidance` і будь-якої мапи позначок `checked`, відображений прогрес `N з M` задовольняє: `M` дорівнює кількості елементів у `guidance.items`, а `N` дорівнює кількості елементів, для яких `checked[item.id] = true`.

**Validates: Requirements 10.5**

### Property 23: `deriveSecurityStatus` коректно визначає значення статусу за правилом «тоді й лише тоді»

Для будь-якого `SecurityGuidance` і будь-якої мапи `checked`: якщо жоден пункт не позначений, результат дорівнює `notStarted`; якщо позначено хоча б один пункт, але не всі обов'язкові, результат дорівнює `inProgress`; результат дорівнює `done` тоді й лише тоді, коли позначено всі обов'язкові пункти. У всіх випадках поле `source` дорівнює `manual`.

**Validates: Requirements 10.8, 10.9, 10.10, 10.11**

### Property 24: `deriveSecurityStatus` монотонна відносно доданих позначок

Для будь-якого `SecurityGuidance`, будь-якої мапи `checked` і будь-якої мапи `checked'`, що отримана з `checked` додаванням рівно однієї нової позначки `true` (і не містить знятих позначок), рівень статусу `deriveSecurityStatus(guidance, checked', now)` за порядком `notStarted < inProgress < done` не менший за рівень `deriveSecurityStatus(guidance, checked, now)`.

**Validates: Requirements 10.12**

### Property 25: Мапінг статусу вузла конвеєра на `registration` відповідає таблиці

Для будь-якого значення `PipelineNodeView.status` із визначеного набору (`queued`, `opening`, `working`, `waitingForAgent`, `unverified`, `needsHuman`, `needsConfig`, `done`, `failed`) обчислене значення `registration` відповідає рядку таблиці мапінгу з дизайну.

**Validates: Requirements 11.3**

### Property 26: Три статуси акаунта обчислюються незалежно

Для будь-якого вузла конвеєра, будь-якої мапи статусів агента (`AccountStatusMap`) і будь-якого стану чекліста Security, зміна вхідних даних, що впливають лише на один з трьох статусів (`registration`, `brandSetup`, `securitySetup`), не змінює значення двох інших статусів, обчислених функцією `accountStatuses`.

**Validates: Requirements 11.4**

### Property 27: `buildSafeRegistry` коректно формує `passwordRef` і ніколи не розкриває пароль

Для будь-якого довільно згенерованого списку облікових записів з паролями та без: якщо запис має збережений пароль, відповідний `passwordRef` у результаті має формат посилання `pm://...`; якщо запису пароль не збережено, `passwordRef` дорівнює `null`; і для будь-якого згенерованого пароля серіалізований JSON результату `buildSafeRegistry` не містить значення цього пароля як підрядка.

**Validates: Requirements 12.2, 12.3, 12.4**

### Property 28: Вибір URL налаштувань бренду

Для будь-якого `service`, що є ключем у `BRAND_SETTINGS_URLS`, функція вибору URL повертає табличне значення `BRAND_SETTINGS_URLS[service]` незалежно від `lastKnownUrl`. Для будь-якого `service`, що не є ключем таблиці, функція повертає переданий `lastKnownUrl`.

**Validates: Requirements 13.4**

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
