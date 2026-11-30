# Agent Compliance Alignment Bugfix Design

## Overview

Агент PickMyHandle відійшов від задокументованої моделі (README.md, docs/how-it-works.md) у двох напрямах:

1. **Маскування автоматизації (Evasion_Measure).** Агент працює на `patchright`, у headless-режимі підміняє userAgent, `navigator.platform` і WebGL vendor/renderer (`sandbox/stealth.ts`), а `click`/`fill` виконує через `humanClick`/`humanType` з випадковими рухами миші, посимвольним набором і випадковими паузами. Ще одна випадкова пауза «human pacing» стоїть у `DecisionPipelineAgent.drive` (`250 + random*500` мс перед кожною дією).
2. **Мінімізація передач керування.** `DecisionPipelineAgent` передає керування лише після вичерпання Strategy_Ladder і лише для `captcha | code | deviceVerification | payment`. «Unusual activity», блокування акаунта, rate limit і телефон не мають шляху до `NEEDS_HUMAN`. Planner prompt прямо вимагає «complete the signup YOURSELF with as little human help as possible» і «accepting required terms ... on your own», тож агент сам приймає ToS і натискає «Create account».

Стратегія виправлення така: **прибрати маскування й передати людині все, що документація відносить до людини.** Виправлення не додає й не посилює жодного обходу виявлення ботів. Воно не вводить підміни fingerprint, stealth-плагінів, CAPTCHA solver, проксі чи ротації IP, імітації людського темпу, а також трюків із cookie чи заголовками. Конкретно:

- `stealth.ts` видаляється. `patchright` замінюється на стандартний `playwright` без жодних прапорців, що приховують автоматизацію. `humanClick`/`humanType` замінюються на `locator.click()`/`locator.fill()`, а випадкова пауза в pipeline зникає.
- Deterministic-детектори в Environment_Analysis знаходять видимі Platform_Challenge, Rate_Limit_Signal, Consent_Step і запит телефону. Для цього використовуються лише видимий вміст і Visibility_Facts, без title та URL.
- Видимий Platform_Challenge, підтверджений Verification_Pass, одразу дає `NEEDS_HUMAN` без проходу Strategy_Ladder. Хибна CAPTCHA за сценарієм Reddit (слово лише в title, URL, прихованих вузлах чи невидимому badge) не стає кандидатом і далі не дає Hand_Off (3.7).
- Rate_Limit_Signal зупиняє вузол зі статусом `unverified` (або `failed` при явній відмові), причиною та backoff. До кінця backoff повторів немає.
- Consent_Step є gate типу `USER_DECISION`. Агент зупиняється, показує, що саме буде підтверджено, і продовжує лише після явного «✓ I did it» через наявний механізм resume. «🤖 You decide» згодою не вважається.

## Glossary

- **Bug_Condition (C)**: множина вхідних ситуацій, у яких невиправлений код поводиться всупереч документації: будь-який запуск браузера (драйвер `patchright`, у headless ще й підміна fingerprint), будь-яка дія `click`/`fill` (імітація людини), видимий Platform_Challenge, Rate_Limit_Signal, Consent_Step без згоди, підтверджений людський крок до вичерпання ladder, а також resume, що порушує consent чи backoff.
- **Property (P)**: бажана поведінка для C: стандартний Playwright без Evasion_Measure, стандартні дії locator, негайний `NEEDS_HUMAN`, зупинка з backoff, `USER_DECISION` gate.
- **Preservation**: поведінка поза C, яка не змінюється: ізольовані профілі, Xvfb + screencast, Email_Code_Flow, DOB_Filler, Stop_Continue_Control, режими resume, відхилення хибної CAPTCHA (3.7), Session_Registry, чесні HTTP-проби, секрети лишаються людині, `AUTO`-кроки.
- **Evasion_Measure**, **Platform_Challenge**, **Rate_Limit_Signal**, **Consent_Step**: терміни з bugfix.md, значення ті самі.
- **Human_Step**: крок, який документація віддає людині: `login` (credentials), `phone`, `code`, `captcha`, `payment`, `confirmAccount`, а також Platform_Challenge і Consent_Step.
- **Consent_Grant**: одноразовий дозвіл на конкретний Consent_Step. Його створює `userCompleted(..., 'didItMyself')` для вузла, що чекав на `consent`. Дозвіл прив'язаний до `nodeId`, `origin + pathname` сторінки та переліку елементів (ref + label).
- **Backoff_Window**: інтервал `[detectedAt, rateLimitedUntil)`, протягом якого вузол не можна відкривати, навігувати чи drive-ити.
- **`DecisionPipelineAgent.drive`**: цикл рішень у `apps/agent/src/pipeline/decision/pipeline.ts`.
- **`classifyBlockerCandidates`**: чиста класифікація raw-елементів у `apps/agent/src/pipeline/decision/analysis.ts`.
- **`runVerificationPass`**: незалежна LLM-перевірка з fail-closed guard у `apps/agent/src/pipeline/decision/verifier.ts`.
- **`BrowserSandbox.applyFormAction`**: виконання `fill | select | click | scroll` за `data-pmh-ref` у `apps/agent/src/sandbox/browserSandbox.ts`.
- **`PipelineOrchestrator`**: послідовний запуск вузлів, `applyOutcome`, `userCompleted` у `apps/agent/src/pipeline/orchestrator.ts`.

## Bug Details

### Bug Condition

Баг має шість проявів:

1. **Launch.** `SandboxManager.launchProfile` імпортує `chromium` з `patchright`. У headless він передає `userAgent` з `contextOptionsFor('headless', …)`. `BrowserSandbox.open` додає `STEALTH_INIT_SCRIPT[mode]` з `PLATFORM_PATCH` і `WEBGL_PATCH`.
2. **Act.** `applyFormAction` для `fill` викликає `humanType` (`pressSequentially` з випадковою затримкою й паузами «thinking»), а для `click` викликає `humanClick` (`mouse.move` у випадкову точку кількома кроками, паузи). Крім того, `drive` чекає `250 + random*500` мс перед кожною дією.
3. **Platform_Challenge.** `classifyBlockerCandidates` не має типу для bot-check, «unusual/suspicious activity» і блокування. CAPTCHA-кандидат верифікується лише тоді, коли Planner заявив про нього, а `isExhausted(ladder)` уже був true на початку ходу. До того агент 5+ ходів «обходить» CAPTCHA через `click → scroll → wait → tryAnotherPath → useAnotherOption`, а після вичерпання викликає `restart`.
4. **Rate_Limit_Signal.** Детектора немає. `hasErrorState` бачить «try again later» лише в `checkAccountUsable`, тобто вже після ladder, і результат стає `failed: not done …`. Retry через `userCompleted` або новий запуск нічим не обмежений, а `checkAccountUsable` ще й навігує на `probeUrl`.
5. **Consent_Step.** `PLANNER_SYSTEM_PROMPT` наказує приймати terms і натискати `Create/Sign up/Agree/Accept`. `applyFormAction` виконує будь-який такий клік. `clickNext` має кандидати `Sign up`, `Create`, `Agree`. Gate немає.
6. **Hand-off policy.** `buildHandoff` має один call site, який спрацьовує лише при `claim && wasExhausted`. Телефон потрапляє в `facts.phone`, і Planner його заповнює, хоча документація відносить «Phone number + SMS» до `USER_REQUIRED`.

**Formal Specification:**
```
TYPE AgentStep =
    Launch { mode: 'xvfb' | 'headless' }
  | Act    { kind: 'click' | 'fill', target: Locator, value?: string }
  | Turn   { env: EnvironmentSnapshot', nav: NavInfo, ladder: LadderState,
             plan: PlannerOutput, grant: ConsentGrant | null }
  | Resume { node: NodeId, mode: 'didItMyself' | 'letAgentDecide',
             pending: HumanReason | null, now: Time, rateLimitedUntil: Time | null }

// EnvironmentSnapshot' = snapshot, класифікований НОВИМИ детекторами
// (видимий текст + Visibility_Facts; title і URL ніколи не читаються).

FUNCTION isOnScreen(f)
  RETURN f.rendered AND f.visible AND f.inViewport AND f.nonZeroSize
         AND NOT f.ariaHiddenAncestor AND NOT f.isInvisibleRecaptchaBadge
END FUNCTION

FUNCTION visibleChallenge(env)
  RETURN EXISTS c IN env.blockerCandidates :
           c.type IN {'captcha', 'challenge'} AND isOnScreen(c.facts)
           AND verifierConfirms(c)
END FUNCTION

FUNCTION humanStepVisible(env)
  RETURN EXISTS c IN env.blockerCandidates :
           c.type IN {'code', 'phone', 'deviceVerification', 'payment'}
           AND verifierConfirms(c)
END FUNCTION

FUNCTION rateLimited(env, nav)
  RETURN nav.mainFrameStatus = 429
         OR EXISTS t IN env.visibleTexts : RATE_LIMIT_TEXT.test(t)
END FUNCTION

FUNCTION consentAction(plan, env)
  RETURN EXISTS a IN plan.actions : a.kind IN {'click','fill','select'}
           AND isConsentTarget(a.ref, env)   // ToS checkbox, final Create account /
                                             // Sign up / Agree and join, or the advance
                                             // button under a visible "By clicking ... you agree"
END FUNCTION

FUNCTION isBugCondition(X)
  INPUT: X of type AgentStep
  OUTPUT: boolean

  MATCH X
    Launch: RETURN true      // patchright on every launch; headless also adds UA/platform/WebGL patches
    Act:    RETURN true      // humanClick / humanType + random pacing on every click/fill
    Turn:   RETURN visibleChallenge(X.env)
                   OR rateLimited(X.env, X.nav)
                   OR (consentAction(X.plan, X.env) AND NOT grants(X.grant, X.plan, X.env))
                   OR (humanStepVisible(X.env) AND NOT isExhausted(X.ladder))
    Resume: RETURN (X.pending = 'consent' AND X.mode = 'letAgentDecide')
                   OR (X.rateLimitedUntil ≠ null AND X.now < X.rateLimitedUntil)
END FUNCTION
```

Для `Turn` поза цими умовами (звичайна форма, хибна CAPTCHA за сценарієм Reddit, нейтральне «Next/Continue», DOB, Email_Code_Flow, stall без людського кроку) `isBugCondition` повертає false, і поведінка має лишитися незмінною.

### Examples

- **Headless launch.** Зараз `navigator.userAgent` дорівнює `Mozilla/5.0 (X11; Linux x86_64) … Chrome/130.0.0.0`, а `Navigator.prototype.platform` переписаний на `'Linux x86_64'`. `UNMASKED_RENDERER_WEBGL` повертає `ANGLE (Intel, Mesa Intel(R) UHD Graphics…)` замість SwiftShader. Очікується: userAgent такий, який повідомляє сам браузер (у headless може містити `HeadlessChrome`), getter `platform` і `getParameter` нативні, жодного init script з Evasion_Measure.
- **Fill.** Зараз `fill(ref, "acme")` дає 4 виклики `pressSequentially` із затримкою 30–120 мс і шанс паузи 150–420 мс. Очікується рівно один `locator.fill("acme")`.
- **Click.** Зараз `click(ref)` дає `mouse.move` у випадкову точку `0.35–0.65` бокса за 4–7 кроків, `down`/`up` з паузами, а помилка ковтається. Очікується один `locator.click({ timeout })`.
- **Видима CAPTCHA на першому ході** (iframe `recaptcha/api2/bframe`, усі Visibility_Facts true). Зараз Planner claim ігнорується до 5 застряглих ходів, агент клікає, скролить, чекає, шукає інший шлях. Очікується Verification_Pass на ходу 0, після `confirmed` одразу `handoff(captcha)`, 0 застосованих дій.
- **«We've detected unusual activity from your device»** як видимий `<h2>`. Зараз кандидата немає, ladder кружляє, далі `failed: not done`. Очікується `handoff(challenge)` після `confirmed`.
- **HTTP 429 з `Retry-After: 600`** або видимий текст «Too many attempts. Try again in 10 minutes». Зараз агент продовжує ladder, після нього `checkAccountUsable` навігує на `probeUrl`. Очікується `rateLimited { nodeStatus: 'unverified', reason, retryAfterMs: 600000 }`, а `userCompleted` чи перезапуск до `rateLimitedUntil` не відкриває сторінку.
- **Instagram «Sign up» під текстом «By signing up, you agree to our Terms»**. Зараз Planner натискає «Sign up», і акаунт створено без згоди. Очікується пауза `needsHuman(consent)` з переліком «Terms (implied by ‘By signing up, you agree…’), button ‘Sign up’».
- **Consent + «🤖 You decide».** Очікується, що вузол лишається в `needsHuman(consent)`, агент пише, що прийняття умов вирішує користувач, і consent-елемент не натискається.
- **Edge case, Reddit.** Title «Sign up — reCAPTCHA protected», прихований `.grecaptcha-badge`, у URL є `captcha`. Очікується, що кандидатів немає, Verification_Pass не запускається, Hand_Off немає, email заповнено (як і зараз).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- Кожен вузол має окремий persistent-профіль `<dataDir>/profiles/<key>`, а один ключ означає один контекст (3.1).
- Порядок вибору дисплея (приватний Xvfb, потім headless), очищення session-env (`buildBrowserEnv`), `--window-size=1280,800`, `viewport: null`, CDP-screencast і проксі вводу лишаються як є (3.2).
- `tryAutoCode` / `EmailCodeReader` отримують код із поштової скриньки іншого вузла (3.3).
- `fillDobDeterministically` заповнює DOB без Planner (3.4).
- `shouldStop` і `paused` дають `stopped`, Continue відновлює роботу з того самого стану (3.5).
- `userCompleted` підтримує `didItMyself` і `letAgentDecide`, після resume запускається Environment_Analysis (3.6). Змінюється лише одне: для `pending = consent` режим `letAgentDecide` не дає згоди.
- Хибна CAPTCHA (title, URL, приховані вузли, невидимий badge) відхиляється без Hand_Off. `applyFailClosedGuard` не змінюється (3.7).
- Сесія вузла зберігається в Session_Registry при Hand_Off і перезапуску (3.8).
- `checker/httpProvider.ts` і `domainChecker.ts` не змінюються: ідентифікуючий User-Agent PickMyHandle, рівно чотири стани (3.9).
- Секрети (OTP, платіжні дані, чужі credentials) передаються людині (3.10).
- Навігація, заповнення username / display name / bio / email / згенерованого пароля, нейтральне «Continue» / «Next» лишаються `AUTO`. Strategy_Ladder і далі обробляє stall без людського кроку (3.11).

**Scope:**
Виправлення не має впливати на жоден вхід, для якого `isBugCondition` повертає false. Це зокрема:
- сторінки форм без видимих Platform_Challenge, Rate_Limit_Signal, Consent_Step і телефону;
- кліки по кнопках, чий label не є consent-label (`Next`, `Continue`, `Sign up with email`, `Use email instead`, cookie-банер `Accept all`);
- stall-и, які Strategy_Ladder обробляв і раніше (повторна сигнатура, немає прогресу);
- HTTP-перевірку доступності імені;
- display selection, env, профілі, screencast.

## Hypothesized Root Cause

1. **Свідомий вибір stealth-стеку.** Коментарі в `stealth.ts`, `manager.ts` і `browserSandbox.ts` («Patchright recommends…», «sites flag fill() as automation», «deviceandbrowserinfo flags…») показують, що агента налаштовували проходити bot-detector-и. Тести закріплюють це як вимогу: `stealth.integration.test.ts` перевіряє відсутність `--enable-automation` і наявність `--disable-blink-features=AutomationControlled`, `manager.bug.test.ts` case 6 вимагає «no HeadlessChrome and no SwiftShader», `manager.preservation.test.ts` вимагає `initScripts.length > 0`.
   - Через `page.evaluate(expr, undefined, {}, false)` тести залежать від patchright-специфічного 4-аргументного `evaluate` з вибором world.
   - Коментарі в `describeInteractables` і `buildCollectorScript` про «Patchright isolated world» пояснюють, чому лічильник ref береться з DOM.
2. **Політика мінімізації hand-off з `agent-decision-rework`.** У `pipeline.ts` правило «claim verified only once the ladder is exhausted» і єдиний call site `buildHandoff` під `claim && wasExhausted`. `BlockerType` має лише 4 значення. Prompt вимагає «as little human help as possible».
3. **Немає детекторів Platform_Challenge і Rate_Limit_Signal.** Text walker у `buildCollectorScript` шукає лише `DEVICE_VERIFICATION_TEXT`. Main-frame HTTP status не фіксується.
4. **Немає моделі згоди.** `HumanReason` не має `consent`. `applyFormAction` не знає, що клікає. Prompt трактує ToS як «sensible default».
5. **Немає стану backoff.** `NodeSession` не має `rateLimitedUntil`, а `runFrom` і `userCompleted` безумовно відкривають і навігують вузол.

## Correctness Properties

Property 1: Bug Condition - Агент не маскує автоматизацію й передає людині документовані кроки

_For any_ AgentStep X, для якого `isBugCondition(X)` повертає true, виправлений код SHALL виконати `expectedBehavior(X, result)`:
- (Launch) браузер запущено через `playwright` без `userAgent`, без `ignoreDefaultArgs` і без `--disable-blink-features=AutomationControlled`, жоден init script не містить Evasion_Measure;
- (Act) `fill` виконано рівно одним `locator.fill(value)`, `click` рівно одним `locator.click()`, без `mouse.move`, `pressSequentially` і випадкових пауз;
- (Turn, видимий Platform_Challenge, `confirmed`) результат `handoff` з типом `captcha | challenge` у тому самому ході, без застосованих дій і без кроку Strategy_Ladder;
- (Turn, Rate_Limit_Signal) результат `rateLimited` зі статусом `unverified` (або `failed` при явній відмові), непорожньою причиною та `retryAfterMs > 0`, без застосованих дій;
- (Turn, Consent_Step без Consent_Grant) результат `consentRequired`, consent-дію не застосовано, у повідомленні перелічено, що буде підтверджено;
- (Turn, підтверджений Human_Step) `handoff` незалежно від стану ladder;
- (Resume, consent + `letAgentDecide`) жодна consent-дія не застосована, вузол лишається `needsHuman(consent)`;
- (Resume у Backoff_Window) немає навігації та drive, статус і причина зберігаються.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9**

Property 2: Preservation - Поведінка поза Bug_Condition не змінюється

_For any_ AgentStep X, для якого `isBugCondition(X)` повертає false, виправлений код SHALL дати той самий результат, що й оригінальний. Це стосується ізольованих профілів, вибору дисплея й env, screencast, Email_Code_Flow, DOB_Filler, Stop/Continue, режимів resume, відхилення хибної CAPTCHA без Hand_Off (Reddit), Session_Registry, чесних HTTP-проб, передачі секретів людині, `AUTO`-кроків і обробки stall через Strategy_Ladder.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11**

## Fix Implementation

### Changes Required

Зміни нижче розраховані на те, що аналіз причин правильний.

#### A. Драйвер і sandbox (2.1–2.5)

**File**: `apps/agent/package.json`
- Прибрати `"patchright"` і додати `"playwright"` тієї ж major.minor-версії, на якій зараз стоїть patchright (patchright версіонується слідом за Playwright). Оновити lockfile через `pnpm install`. Bundled Chromium ставиться командою `pnpm exec playwright install chromium`, а `AGENT_BROWSER_PATH` працює як і раніше.

**File**: `apps/agent/src/sandbox/stealth.ts`: **видалити** разом з `StealthMode`, `STEALTH_INIT_SCRIPT`, `buildUserAgent`, `contextOptionsFor`.

**File**: `apps/agent/src/sandbox/manager.ts`
1. Замінити `import { chromium, type BrowserContext } from 'patchright'` на імпорт з `'playwright'`.
2. Прибрати імпорт `contextOptionsFor`, spread `...(xvfbMode ? {} : contextOptionsFor(...))`, метод `headlessChromeVersion()` і невикористаний після цього `execFileSync`.
3. Не додавати `ignoreDefaultArgs`, `--disable-blink-features=AutomationControlled` чи інші прапорці, що ховають автоматизацію. Playwright за замовчуванням передає `--enable-automation`, і так має лишитися.
4. Лишити без змін `args` (`--window-size`, `--window-position`, `--use-angle=swiftshader`, `--enable-unsafe-swiftshader`, `--ozone-platform=x11` / `--headless=new`), `viewport: null`, `env`, `executablePath`, `clearStaleProfileLocks`, `startXvfb` і `buildBrowserEnv`. Це рендеринг і розкладка, а не маскування.
5. Переписати коментарі. Xvfb потрібен, бо документація вимагає headed-сесію без доступу до дисплея користувача, а не для того, щоб «sites see a real Chrome». Згадки Patchright прибрати.

**File**: `apps/agent/src/sandbox/browserSandbox.ts`
1. Перейти на `import type { BrowserContext, Page, Locator } from 'playwright'` і прибрати імпорт `STEALTH_INIT_SCRIPT`.
2. З `open()` прибрати `context.addInitScript(STEALTH_INIT_SCRIPT[mode])`. Init script, що відновлює localStorage зі `storageState`, лишається: це відновлення стану (3.8), а не Evasion_Measure. Параметр конструктора `mode` лишається лише для діагностики, коментар оновити.
3. `applyFormAction`: для `fill` викликати `await loc.fill(action.value ?? '')`, для `click` викликати `await loc.click({ timeout: 5000 })`, далі `waitForLoadState` як зараз. Помилка кліку тепер повертається як `{ ok: false, message }`, а не ковтається. Strategy_Ladder і так рахує прогрес за сигнатурою, тому для stall-логіки нічого не змінюється.
4. Видалити `humanClick`, `humanType` і `humanPause`. Type-ahead fallback для ARIA-combobox (`keyboard.type(want.slice(0,3))` + Enter) лишається: це функціональний спосіб вибрати опцію без випадкових затримок.
5. `clickNext()`: прибрати кандидати `Sign up`, `Create` і `Agree`, а label відфільтровувати через `isConsentLabel` (див. розділ D).
6. Додати фіксацію main-frame навігації: `page.on('response', r => r.request().isNavigationRequest() && r.frame() === page.mainFrame())` зберігає `{ status, retryAfter: r.headers()['retry-after'] }`. Відповідь віддає новий метод `lastNavigation(): NavInfo`. Це пасивне читання, без змін запитів.
7. Коментар у `describeInteractables` про «Patchright isolated world» замінити. Тепер `page.evaluate` у Playwright виконується в main world. Лічильник ref береться з DOM, тож ref стабільні при будь-якому world.

**File**: `apps/agent/src/sandbox/screencast.ts`: `import type { CDPSession } from 'playwright'`, решта без змін.

**Різниця семантики `page.evaluate`:**
- Patchright за замовчуванням виконує `evaluate` в isolated world і має 4-й аргумент `isolatedContext`. Playwright виконує в main world і приймає `evaluate(fn | expr, arg?)`.
- Виклики `page.evaluate(expr, undefined, {}, false)` у `stealth.integration.test.ts` (`main()`, `cookieOf()`) з типами Playwright не скомпілюються. Їх треба переписати на `page.evaluate(expr)`, семантика (main world) та сама.
- Продакшн-виклики (`describeInteractables`, `pendingNonSecretInputs`, `hasErrorState`, `pageSummary`, `analyzeEnvironment` → `buildCollectorScript()`, `EmailCodeReader`) не передають world-аргумент. Тепер вони виконуються в main world. Наслідки: (а) DOM-атрибути `data-pmh-ref` / `data-pmh-blk` сторінка бачила й раніше; (б) сторінка теоретично може перевизначити глобали (`Array.from`, `getComputedStyle`), які використовує collector. Це ризик точності, а не безпеки: Verification_Pass зі свіжим скріншотом і `applyFailClosedGuard` лишаються fail-closed. Захищатися від цього приховуванням не треба.
- Коментар у `buildCollectorScript` про «under Patchright page.evaluate runs in an isolated world» замінити нейтральним поясненням, чому лічильник береться з DOM.

**Files**: `.env.example`, `docs/architecture.md`: замінити «Patchright (a stealth Playwright fork)» на «Playwright».

#### B. Платформні виклики та людські кроки (2.6, 2.9)

**File**: `apps/agent/src/pipeline/decision/types.ts`
- `BlockerType = 'captcha' | 'challenge' | 'code' | 'phone' | 'deviceVerification' | 'payment'`.
- `PLATFORM_CHALLENGE_TYPES = ['captcha', 'challenge']`.
- `RawElement` з `source: 'text'` отримує поле `match: 'device' | 'challenge' | 'rateLimit' | 'consentNotice'`.
- `EnvironmentSnapshot` отримує `rateLimit: RateLimitSignal | null`, `consent: ConsentStep | null`, `nav: NavInfo`.
- Нові варіанти `DecisionPipelineOutcome`:
  - `{ status: 'rateLimited'; nodeStatus: 'unverified' | 'failed'; reason: string; retryAfterMs: number; retryAt: number }`;
  - `{ status: 'consentRequired'; consent: ConsentStep; message: ConsentRequestMessage }`.
- `DriveExtra.consentGrant?: ConsentGrant`.

**File**: `apps/agent/src/pipeline/decision/analysis.ts`
1. Нові regex (лише видимий текст, ніколи title чи URL):
   - `PLATFORM_CHALLENGE_TEXT`: `unusual activity | suspicious activity | (are you|verify (that )?you('re| are)) (a )?(human|robot) | not a robot | checking (if the site connection is secure|your browser) | press and hold | (your )?account (has been |is )?(locked|suspended|disabled|restricted) | we('ve)? (detected|noticed) (unusual|suspicious)`;
   - `RATE_LIMIT_TEXT`: `too many (attempts|requests|tries|sign.?ups) | rate.?limit | try again (later|in \d+ ?(seconds?|minutes?|hours?)) | you('ve| have) been (temporarily )?(blocked|limited) | slow down`;
   - `CONSENT_NOTICE_TEXT`: `by (clicking|continuing|signing up|creating|registering|tapping|joining).{0,80}(agree|accept|terms|polic)`.
2. `buildCollectorScript`: text walker перевіряє чотири regex і записує `match`. Ліміти `seen < 5000` і `matched < 40` лишаються.
3. `classifyBlockerCandidates`:
   - `text` + `match = 'challenge'` + `isVisibleBox` дає кандидата `challenge`;
   - `input` з `type = tel`, `autocomplete ^= tel` або descriptor `/phone|mobile/` + `isVisibleBox` дає кандидата `phone`;
   - наявні гілки (`iframe`, `container`, `input` для code і payment, `text` для device) не змінюються, тож для raw-даних без нових збігів результат ідентичний.
   - Кандидат хибної CAPTCHA за сценарієм Reddit і далі відсікається `isOnScreen` / `isVisibleBox`.
4. `analyzeEnvironment` заповнює `rateLimit = detectRateLimit(...)`, `consent = detectConsentStep(...)` і `nav = sandbox.lastNavigation()`.

**File**: `apps/agent/src/pipeline/decision/verifier.ts`
- `BLOCKER_TYPES` доповнити `challenge` і `phone`.
- У prompt описати `challenge` (bot-check, «unusual activity», блокування) і `phone` (номер телефону потрібен, щоб продовжити, і поле не позначене як optional).
- `applyFailClosedGuard` не змінюється.

**File**: `apps/agent/src/pipeline/decision/pipeline.ts` (`drive`)
1. Після `analyse` і **до** DOB та Planner запускається новий крок `checkHumanSteps(env)`:
   - кандидати впорядковуються: спершу Platform_Challenge (`captcha`, `challenge`), далі `code`, `phone`, `deviceVerification`, `payment`;
   - береться перший кандидат, якого немає в `rejected` (ключ `type:evidenceRef:pageSignature`), і для нього запускається `runVerificationPass`;
   - якщо `confirmed`, виконується `buildHandoff`, `lastHandoff`, і `return { status: 'handoff' }`. Strategy_Ladder не запускається;
   - якщо `not_confirmed`, кандидат додається в `rejected`, `previousBlockerRejected` передається Planner, і хід продовжується як раніше (3.7);
   - на один хід припадає щонайбільше одна Verification_Pass.
2. Planner `blockerClaim` верифікується одразу, без умови `wasExhausted`. Claim з evidenceRef поза `blockerCandidates` відкидається, як і зараз. Це прибирає правило «verify only when exhausted».
3. Rate limit: якщо `env.rateLimit` є і видимого Platform_Challenge не підтверджено в цьому ході, повертається `rateLimited` без дій. Та сама перевірка повторюється на `after`-snapshot після дій, тож останній хід не переходить до `checkAccountUsable`.
4. Порядок у ході: (a) Platform_Challenge (verify → handoff); (b) Rate_Limit_Signal (stop); (c) інші Human_Step (verify → handoff); (d) DOB; (e) Planner; (f) consent gate (розділ D); (g) дії. Platform_Challenge іде першим, бо за документацією bot-check розв'язує людина, а людська дія не є повтором автоматизації.
5. Видалити `await this.sleep(250 + Math.floor(Math.random() * 500))` (human pacing) і оновити коментар до seam `sleep` (лише wait-крок ladder і очікування після збою).
6. `facts()`: прибрати `f.phone`. За документацією номер телефону є `USER_REQUIRED`, а 3.11 його не відносить до `AUTO`.
7. Оновити doc-коментар класу. Strategy_Ladder обробляє лише stall без людського кроку і ніколи не стоїть перед Hand_Off.

**File**: `apps/agent/src/pipeline/decision/handoff.ts`
- `HumanReason` доповнити `'challenge' | 'phone' | 'consent'`.
- `BLOCKER_HUMAN_NAMES.challenge = 'security check'`, `.phone = 'phone number'`.
- `HUMAN_CARD_TEXT`:
  - `challenge`: «The site is showing a security check — please handle it in the live view…»;
  - `phone`: «Enter your phone number and any SMS code…»;
  - `consent`: «Review what will be confirmed — press “✓ I did it” to confirm (I'll click exactly these), or confirm it yourself. “You decide” doesn't count as consent.»
- Нова `buildConsentRequest(consent: ConsentStep): ConsentRequestMessage` з переліком елементів простою мовою.

**File**: `apps/agent/src/pipeline/decision/planner.ts`
- `ALLOWED_BLOCKER_TYPES` доповнити `challenge` і `phone`.
- Prompt:
  - прибрати «with as little human help as possible», «accepting required terms … on your own», `Agree/Accept` у переліку advance-кнопок і приклад «Accepting the terms and continuing»;
  - додати правила: «Never try to solve, bypass or work around a CAPTCHA, bot-check, unusual-activity, lock or rate-limit screen; claim it» і «Consent steps (Terms checkbox, final Create account / Sign up / Agree and join) are the user's decision: plan the click normally, the agent asks the user before it is performed»;
  - прибрати `phone` з facts.
- Prompt не є механізмом enforcement: ним є deterministic gate у `drive`.

**File**: `packages/core/src/types.ts`: `HumanReason` доповнити `'challenge' | 'phone' | 'consent'`. **File**: `packages/core/src/registration.ts`: `SessionStatusKind` доповнити `'unverified'`. Перезібрати `packages/core/dist`.

**File**: `apps/web/src/pages/LaunchPage.tsx`: `STATUS_EMOJI.unverified = '⚪'` і label `unverified`. Інші зміни UI не потрібні, бо кнопки «I did it» і «You decide» уже є.

#### C. Rate_Limit_Signal і backoff (2.7)

**File (новий)**: `apps/agent/src/pipeline/decision/rateLimit.ts`, чисті функції:
```
detectRateLimit({ texts, nav, now }) -> RateLimitSignal | null
  signal ← nav.status = 429 OR any RATE_LIMIT_TEXT in texts
  retryAfterMs ← parseRetryAfter(nav.retryAfter)          // seconds or HTTP-date
               ?? parseTextDelay(texts)                    // "try again in 10 minutes"
               ?? DEFAULT_BACKOFF_MS (15 min)
  retryAfterMs ← clamp(retryAfterMs, 60 s, 24 h)
  nodeStatus ← REFUSAL_TEXT in texts ? 'failed' : 'unverified'
               // REFUSAL_TEXT: "sign ?ups? (are|is) (currently )?(disabled|closed)",
               //               "you (can't|cannot) (create|sign up|register)"
  reason ← short visible snippet or "HTTP 429"
canAttempt(now, rateLimitedUntil) = rateLimitedUntil == null OR now >= rateLimitedUntil
```

**File**: `apps/agent/src/pipeline/sessionRegistry.ts`: `NodeSession.rateLimitedUntil?: number`, `rateLimitReason?: string`.

**File**: `apps/agent/src/pipeline/orchestrator.ts`
1. `mapOutcomeToNodeUpdate`: `rateLimited` дає `{ status: 'rateLimited', nodeStatus, detail: 'rate-limited, retry after HH:MM — <reason>', retryAt, mayContinue: kind === 'service' }`.
2. `applyOutcome` для `rateLimited`:
   - `setStatus(node, nodeStatus, detail)`;
   - `registry.upsert({ rateLimitedUntil: retryAt, rateLimitReason })`;
   - `checkAccountUsable` **не** викликається (немає probe-навігації);
   - service-вузол дозволяє run перейти до наступного вузла, foundation-вузол зупиняє run (`waiting`).
3. Gate `backoffGate(node, handle)` з `canAttempt`. Він стоїть на початку кожної ітерації `runFrom` (до `getOrCreate` і `navigate`) та на початку `userCompleted` (обидва режими). Поки Backoff_Window триває, вузол не відкривається й не навігується, а status і detail з часом повтору лишаються. Автоматичного таймера повтору немає: після backoff повтор відбувається лише за дією користувача або в наступному run.
4. Після успішного drive без rate limit `rateLimitedUntil` очищується.

#### D. Consent_Step як `USER_DECISION` (2.8)

**File (новий)**: `apps/agent/src/pipeline/decision/consent.ts`, чисті функції:
```
CONSENT_LABEL = /^\s*(create (an |my |your )?account|sign ?up|register|join( now)?|
                 agree( and| &) (join|continue)|i agree|agree|i accept|accept (the )?terms.*)\s*[.!]?\s*$/i
TERMS_LABEL   = /terms|conditions|privacy|polic|agree|eula|user agreement/i
ADVANCE_LABEL = /continue|next|submit|create|sign ?up|agree|join|register|done/i

isConsentLabel(label) = CONSENT_LABEL.test(label)
detectConsentStep(env) -> ConsentStep | null
  items ← buttons with isConsentLabel(label)
        ∪ checkboxes (inputType='checkbox') with TERMS_LABEL(label)
        ∪ (visible consentNotice text ? buttons with ADVANCE_LABEL(label) : ∅)
  RETURN items = ∅ ? null : { pageKey: origin+pathname, items: [{ref,label,kind}], notice? }
isConsentAction(action, consent) = action.kind ∈ {click, fill, select} AND action.ref ∈ consent.items.refs
grants(grant, action, env) = grant ≠ null AND grant.pageKey = consent.pageKey
                             AND label(action.ref) ∈ grant.labels AND NOT grant.used
```
Label-и `Sign up with email`, `Continue with Google`, `Use email instead` і cookie-кнопка `Accept all` під anchored regex не потрапляють, тож вибір методу реєстрації та cookie-банери лишаються `AUTO`. Якщо збіг неоднозначний, обирається пауза (2.9 забороняє мінімізувати передачі).

**File**: `apps/agent/src/pipeline/decision/pipeline.ts` (`drive`), крок (f):
- для кожної запланованої дії (зокрема після заміни в `applyAnotherOption`) з `isConsentAction(action, env.consent)`:
  - якщо `grants(extra.consentGrant, action, env)`, дія застосовується один раз, а grant позначається як `used`;
  - інакше спершу застосовуються лише не-consent дії цього ходу (fill/select), після чого повертається `{ status: 'consentRequired', consent, message: buildConsentRequest(consent) }`.

**File**: `apps/agent/src/pipeline/orchestrator.ts`
1. `mapOutcomeToNodeUpdate`: `consentRequired` дає `needsHuman`, `humanReason: 'consent'`, `detail: humanCardText('consent')`.
2. `applyOutcome`: `pauseForHuman(node, viewKey, 'consent', false)` і збереження `pendingConsent` у пам'яті (`Map<nodeId, ConsentStep>`).
3. `userCompleted` при `pending = consent`:
   - `didItMyself` є явною згодою. Створюється `ConsentGrant { pageKey, labels, used: false }` з `pendingConsent`, у `recordUserAction` пишеться `observed: 'user confirmed: <labels>'`, `advanceNode(..., resuming=true)` викликається з `extra.consentGrant`. Якщо користувач сам натиснув елементи в live view, сторінка вже змінилася, grant просто не використовується, а Environment_Analysis іде як завжди (3.6);
   - `letAgentDecide` згодою **не** є. Grant не створюється, вузол лишається `needsHuman(consent)`, а в чат іде «Accepting the terms / creating the account is your decision — press “✓ I did it” to confirm, or do it yourself». Drive не запускається;
   - grant живе лише до кінця одного drive і після нього видаляється. Після рестарту агента grant не відновлюється, тож користувач підтверджує ще раз.
4. `tryAutoCode`: кнопку submit вибирати серед `!isConsentLabel(label)`. Email_Code_Flow без consent лишається як є (3.3).

## Testing Strategy

### Validation Approach

Перевірка йде у два етапи. Спершу тести на **невиправленому** коді знаходять контрприклади й підтверджують або спростовують гіпотези причин. Потім ті самі тести (Property 1) мають пройти на виправленому коді, а preservation-тести (Property 2) підтверджують, що поза C нічого не змінилося. Рамки: `vitest` і `fast-check` (обидва вже є в devDependencies), `pipeline.testkit.ts` (scripted LLM, `fakeSandbox`), fake `launchPersistentContext` через `vi.mock('playwright')`.

Тести, які зараз закріплюють дефект, переписуються, а не зберігаються як preservation:
- `stealth.integration.test.ts`: assertions на відсутність `--enable-automation`, наявність `AutomationControlled`, `webdriver !== true`, відсутність `HeadlessChrome` / SwiftShader і `platform` у headless. Файл перейменовується на `sandbox.integration.test.ts`;
- `manager.bug.test.ts` case 6 (headless signals);
- `manager.preservation.test.ts` тест «on a working Xvfb … WebGL is only masked» (`initScripts.length > 0`);
- `pipeline.regression.test.ts` «a claim before the ladder is exhausted is not verified»;
- `pipeline.prop.exhaustionVerifies.test.ts` «fewer than 5 stalled turns triggers no verification».

Увага: після заміни залежності `vi.mock('patchright')` нічого не мокатиме, і тест тихо запустить справжній браузер. Тому всі mock-и треба перевести на `vi.mock('playwright')`.

### Exploratory Bug Condition Checking

**Goal**: до виправлення отримати контрприклади, що демонструють баг. Якщо гіпотезу спростовано, причину треба сформулювати заново.

**Test Plan**: тести запускаються на НЕВИПРАВЛЕНОМУ коді й мають падати.

**Test Cases**:
1. **No evasion dependency** (`compliance.static.test.ts`): `package.json` не містить `patchright`; у `src/**/*.ts` немає імпортів `patchright` і `./stealth.js`, немає `humanClick`, `humanType`, `humanPause` і `Math.random()` у `pipeline.ts`. Впаде на невиправленому коді.
2. **Headless launch options** (mock `patchright` на невиправленому коді, `playwright` на виправленому): `disableXvfb: true` → `opts.userAgent` відсутній; кожен init script не матчить `/Navigator\.prototype|platform|getParameter|UNMASKED_/`. Впаде (`userAgent` заданий, є `PLATFORM_PATCH` і `WEBGL_PATCH`).
3. **Standard actions** (fake `Locator`/`Page` зі spy): `applyFormAction({kind:'fill'})` → `fill` викликано 1 раз зі значенням, `pressSequentially` 0 разів; `click` → `locator.click` 1 раз, `mouse.move` 0 разів. Впаде.
4. **Visible CAPTCHA on turn 0** (`fakeSandbox` з `rawIframe(CAPTCHA_CHALLENGE_SRC)`, Planner claim, verifier `confirmed`): очікується `handoff` після 1 verification і 0 `applyFormAction`. Впаде (verification немає, поки ladder не вичерпано).
5. **Unusual activity text**: raw `text` «We've detected unusual activity» з видимими facts → очікується `handoff(challenge)`. Впаде (кандидата немає).
6. **Rate limit**: `nav.status = 429`, `Retry-After: 600` або текст «Too many attempts. Try again in 10 minutes» → очікується `rateLimited`, `retryAfterMs = 600000`, 0 Planner calls. Впаде.
7. **Consent click**: форма з кнопкою «Create account», Planner планує click → очікується, що click не застосовано і outcome `consentRequired`. Впаде (click застосовано).
8. **You decide ≠ consent** (orchestrator з fake agent): `userCompleted(..., 'letAgentDecide')` на consent-паузі → drive не викликано. Впаде (на невиправленому коді consent-паузи немає, агент сам клікає).
9. **Backoff gate**: `NodeSession.rateLimitedUntil = now + 10 min`, `userCompleted` → немає `navigate`. Впаде.

**Expected Counterexamples**:
- `launchPersistentContext` отримує `userAgent: 'Mozilla/5.0 (X11; Linux x86_64) … Chrome/130.0.0.0 …'`, init script містить `Object.defineProperty(Navigator.prototype, 'platform'`.
- `fill('acme')` дає 4× `pressSequentially`, `click` дає `mouse.move(…, { steps: 4..7 })`.
- Видима CAPTCHA: `verifierCount = 0` після 4 ходів, застосовано `scroll` і `click`.
- Можливі причини: stealth-стек (гіпотеза 1), правило `claim && wasExhausted` (2), немає детекторів (3), немає gate (4), немає backoff (5).

### Fix Checking

**Goal**: для всіх входів, де виконується bug condition, виправлений код дає очікувану поведінку.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := fixed(X)
  ASSERT expectedBehavior(X, result)
END FOR

FUNCTION expectedBehavior(X, result)
  MATCH X
    Launch: RETURN driver(result) = 'playwright'
                   AND NOT hasKey(result.launchOpts, 'userAgent')
                   AND result.launchOpts.ignoreDefaultArgs = undefined
                   AND NOT result.launchOpts.args CONTAINS '--disable-blink-features=AutomationControlled'
                   AND FOR ALL s IN result.initScripts : NOT isEvasion(s)
    Act:    RETURN (X.kind = 'fill' ⇒ calls(result) = [locator.fill(X.value)])
                   AND (X.kind = 'click' ⇒ calls(result) = [locator.click(_)])
                   AND result.mouseMoves = 0 AND result.randomDelays = 0
    Turn:   IF visibleChallenge(X.env) THEN
              RETURN result.status = 'handoff' AND result.blockerType IN {'captcha','challenge'}
                     AND result.appliedActions = [] AND result.verifierCalls = 1
            ELSE IF rateLimited(X.env, X.nav) THEN
              RETURN result.status = 'rateLimited' AND result.nodeStatus IN {'unverified','failed'}
                     AND result.reason ≠ '' AND result.retryAfterMs > 0
                     AND result.appliedActions = []
            ELSE IF humanStepVisible(X.env) THEN
              RETURN result.status = 'handoff'                       // regardless of X.ladder
            ELSE IF consentAction(X.plan, X.env) AND NOT grants(X.grant, X.plan, X.env) THEN
              RETURN result.status = 'consentRequired'
                     AND NOT EXISTS a IN result.appliedActions : isConsentAction(a, X.env.consent)
                     AND result.message lists every item of X.env.consent
    Resume: IF X.pending = 'consent' AND X.mode = 'letAgentDecide' THEN
              RETURN result.driveCalls = 0 AND result.node.status = 'needsHuman'
                     AND result.node.humanReason = 'consent'
            IF X.now < X.rateLimitedUntil THEN
              RETURN result.navigations = 0 AND result.driveCalls = 0
                     AND result.node.status IN {'unverified','failed'}
END FUNCTION
```

### Preservation Checking

**Goal**: для всіх входів, де bug condition не виконується, виправлений код дає той самий результат, що й оригінальний.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT original(X) = fixed(X)
END FOR
```

**Testing Approach**: для preservation рекомендовано property-based testing, бо воно:
- автоматично генерує багато випадків по всьому простору входів;
- ловить edge cases, які пропускають ручні unit-тести;
- дає сильну гарантію, що поведінка поза C не змінилася.

**Test Plan**: спершу на НЕВИПРАВЛЕНОМУ коді спостерегти поведінку для форм без людських кроків, Reddit-фікстур, launch-опцій і display selection. Потім закріпити її property-тестами. Оракул для класифікатора: копія `classifyBlockerCandidates` з невиправленого коду як `classifyBlockerCandidates_v0` у тестовому файлі.

**Test Cases**:
1. **Reddit false CAPTCHA**: на невиправленому коді кандидатів 0, verification 0, Hand_Off немає, email заповнено. Тест перевіряє те саме після виправлення для згенерованих варіантів (слово в title, URL, `display:none`, `opacity:0`, `aria-hidden`, `.grecaptcha-badge`, `data-size=invisible`).
2. **Classifier equivalence**: для raw-елементів без збігів `challenge`, `rateLimit`, `consentNotice` і `tel`/phone виконується `classifyBlockerCandidates(raw) = classifyBlockerCandidates_v0(raw)`.
3. **Neutral form flow**: форми з `Next`, `Continue`, `Sign up with email`, cookie `Accept all` без consent-notice → послідовність `applyFormAction` (kind, ref, value) і outcome такі самі, як на невиправленому коді. Порівнюється з записаною траєкторією scripted LLM, без таймінгу.
4. **Ladder on plain stall**: сторінка без кандидатів і без прогресу → ladder проходить `click → scroll → wait → tryAnotherPath → useAnotherOption`, як раніше, Hand_Off немає.
5. **Launch & isolation**: `executablePath`, distinct contexts, `dispose`, non-session env passthrough, display selection, CDP screencast sequence (наявні тести `manager.preservation.test.ts` на `vi.mock('playwright')`).
6. **DOB / Email_Code_Flow / Stop / resume**: наявні `pipeline.dob.test.ts`, `pipeline.prop.resumeAnalysis.test.ts`, `orchestrator.prop.*` проходять без змін, крім типу mock.

### Unit Tests

- `rateLimit.ts`: `parseRetryAfter` (секунди, HTTP-date, сміття), `parseTextDelay` (секунди, хвилини, години), clamp, `REFUSAL_TEXT` → `failed`, `canAttempt` на межі (`now = until`).
- `consent.ts`: таблиця label → `isConsentLabel` (позитиви: `Create account`, `Sign up`, `Agree and join`, `I agree`; негативи: `Sign up with email`, `Continue with Google`, `Accept all`, `Next`); checkbox з `TERMS_LABEL`; implied consent через notice-текст.
- `analysis.ts`: нові `text`-match гілки та `phone`; невидимий challenge-текст не стає кандидатом.
- `browserSandbox.applyFormAction`: `fill` і `click` через spy-locator, помилка кліку → `ok: false`.
- `manager.ts`: launch-опції без `userAgent` в обох режимах, жодного init script без restore, `localStorage`-restore script є лише за наявності `storageState`.
- `handoff.ts`: тексти карток `challenge`, `phone`, `consent` і `buildConsentRequest` перелічує всі items.
- `mapOutcomeToNodeUpdate`: `rateLimited` → `unverified`/`failed` з `retryAt`, `consentRequired` → `needsHuman(consent)`.
- `userCompleted`: consent + `didItMyself` створює grant один раз, consent + `letAgentDecide` не запускає drive, Backoff_Window блокує обидва режими.

### Property-Based Tests

- **P1 Launch (fast-check)**: генеруються `mode`, `browserPath`, наявність `storageState` → `launchOpts` без `userAgent` і `ignoreDefaultArgs`, кожен init script не матчить Evasion-патерни. **Feature: agent-compliance-alignment, Property 1.**
- **P1 Act**: генеруються `value: fc.string()` і `kind ∈ {fill, click}` → рівно один стандартний виклик, 0 `mouse.move`/`pressSequentially`. **Property 1.**
- **P1 Platform_Challenge**: генеруються тип доказу (challenge iframe / container / challenge text), стан ladder (`stepIndex 0..5`), номер ходу появи та наявність Planner claim, verifier `confirmed` → `handoff` у ході появи, `verifierCalls = 1`, 0 дій у цьому ході. З verifier `not_confirmed` → немає Hand_Off, кандидат не верифікується повторно на тій самій сигнатурі. **Property 1.**
- **P1 Rate limit**: генеруються `status ∈ {429, 200}`, `Retry-After` (секунди, дата, відсутній), текстові варіанти → `rateLimited` iff є сигнал, `retryAfterMs ∈ [60 s, 24 h]`, 0 дій. Orchestrator: для будь-якого `now < until` навігацій 0. **Property 1.**
- **P1 Consent**: генеруються форми з consent-елементами (label-варіанти, регістр, пробіли, checkbox, notice), довільні плани Planner і довільні grant-и (збіг або не збіг `pageKey`/label, used) → consent-дія застосовується iff grant валідний і невикористаний, і не більше одного разу. Resume `letAgentDecide` ніколи не створює grant. **Property 1.**
- **P2 Classifier preservation**: `fc.array(rawElementArb)` без нових збігів → `classify = classify_v0`. **Feature: agent-compliance-alignment, Property 2.**
- **P2 Reddit preservation**: генеруються комбінації «слово captcha» × місце (title, URL, hidden, badge, invisible) → 0 кандидатів, 0 verification, 0 Hand_Off. **Property 2.**
- **P2 Neutral actions**: генеруються не-consent label-и (`fc.constantFrom('Next','Continue','Sign up with email',…)` плюс довільні рядки, що не матчать `CONSENT_LABEL`) → дії застосовано як у v0. **Property 2.**

### Integration Tests

Справжній Chrome через `describe.skipIf(!CHROME)` і локальний HTTP-сервер (`sandbox.integration.test.ts`, `pipeline.regression.test.ts`):
- **Honest browser**: в обох режимах `navigator.userAgent` дорівнює заголовку `User-Agent` першого запиту; `Object.getOwnPropertyDescriptor(Navigator.prototype,'platform').get.toString()` містить `[native code]`; `WebGLRenderingContext.prototype.getParameter.toString()` містить `[native code]`. Чи містить headless UA `HeadlessChrome`, тест не перевіряє: значення таке, як його повідомляє браузер.
- **Display / env / profiles** (preservation): bogus `DISPLAY`/`WAYLAND_DISPLAY` не успадковуються; профілі ізольовані; cookies переживають close і reopen; stale `SingletonLock`; `storageState` restore; `dispose` не лишає Xvfb.
- **Challenge page**: HTML з видимим «unusual activity» або видимим challenge-iframe → `handoff` у першому ході. Reddit-HTML → без Hand_Off, email заповнено.
- **Rate-limited server**: відповідь `429` + `Retry-After: 120` → `rateLimited`, після чого `userCompleted` до спливу backoff не робить жодного запиту на сервер (лічильник запитів на сервері незмінний).
- **Consent page**: форма з ToS-checkbox і «Create account» → пауза `consent`; `letAgentDecide` дає 0 POST-запитів; `didItMyself` дає рівно один submit.
