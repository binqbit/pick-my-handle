# Implementation Plan: Agent Compliance Alignment

## Overview

План приводить агента у відповідність до README.md і docs/how-it-works.md за bug condition methodology: спершу exploration-тест (Property 1), що падає на невиправленому коді, і preservation-тести (Property 2), що на ньому проходять; далі виправлення в чотирьох областях з design.md (A: драйвер і sandbox, B: Platform_Challenge і Human_Step, C: Rate_Limit_Signal і backoff, D: Consent_Step); далі оновлення тестів, що закріплюють evasion, і повторний запуск тих самих property-тестів. Мова: TypeScript (pnpm monorepo, vitest, fast-check).

> **Жорстке обмеження для всіх задач.** Жодна задача не додає й не посилює обхід виявлення ботів (Evasion_Measure). Заборонено: підміну userAgent, `navigator.*`, WebGL чи інших fingerprint-значень; stealth-плагіни та драйвери, що ховають автоматизацію (`patchright` тощо); прапорці `ignoreDefaultArgs`, `--disable-blink-features=AutomationControlled` та подібні; CAPTCHA solver; проксі чи ротацію IP; імітацію людського темпу (випадкові паузи, рухи миші, посимвольний набір); трюки з cookie чи заголовками. Якщо якийсь тест чи рев'ю вимагає такого заходу, тест переписується або видаляється, а захід не додається. Fail-closed поведінка (`applyFailClosedGuard`, Verification_Pass) лишається без змін.

> **Mock драйвера.** Поки код імпортує `patchright`, тести мокають `vi.mock('patchright')`. Після заміни залежності (3.1) усі mock-и мають бути `vi.mock('playwright')`, інакше mock нічого не перехопить і тест тихо запустить справжній браузер.

## Tasks

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Агент маскує автоматизацію й не передає людині документовані кроки
  - **CRITICAL**: Цей тест MUST FAIL на невиправленому коді. Падіння підтверджує, що баг існує
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: Тест кодує очікувану поведінку (`expectedBehavior` з design.md) і пройде після виправлення
  - **GOAL**: Отримати контрприклади для кожного прояву `isBugCondition(X)`: `Launch`, `Act`, `Turn`, `Resume`
  - **Scoped PBT Approach**: баг детермінований, тож кожна property обмежена конкретними падаючими випадками; fast-check варіює лише параметри всередині цих випадків
  - Рамки: `vitest` + `fast-check`, `pipeline.testkit.ts` (scripted LLM, `fakeSandbox`). Тест не імпортує ще неіснуючі модулі (`rateLimit.ts`, `consent.ts`), а перевіряє поведінку через `drive`, `applyFormAction`, `launchProfile`, `userCompleted`, щоб на невиправленому коді падіння було на assertion, а не на import
  - `apps/agent/src/compliance.static.test.ts` (No evasion dependency):
    - `apps/agent/package.json` не містить `patchright`
    - у `apps/agent/src/**/*.ts` немає імпортів `patchright` і `./stealth.js`, немає `humanClick`, `humanType`, `humanPause`
    - `pipeline.ts` не містить `Math.random()`
  - `apps/agent/src/sandbox/sandbox.compliance.bug.test.ts` (Launch + Act), `vi.mock('patchright')` на цьому етапі:
    - Launch (fast-check: `mode` = xvfb | headless, `browserPath`, наявність `storageState`): `launchOpts` не має ключа `userAgent`, `ignoreDefaultArgs === undefined`, `args` не містить `--disable-blink-features=AutomationControlled`, жоден init script не матчить `/Navigator\.prototype|platform|getParameter|UNMASKED_/`
    - Act (fast-check: `value: fc.string()`, `kind ∈ {fill, click}`, fake `Locator`/`Page` зі spy): `fill` дає рівно один `locator.fill(value)` і 0 `pressSequentially`; `click` дає рівно один `locator.click(_)` і 0 `mouse.move`; випадкових пауз 0
  - `apps/agent/src/pipeline/decision/pipeline.prop.complianceBug.test.ts` (Turn):
    - Видима CAPTCHA на ходу 0 (`rawIframe(CAPTCHA_CHALLENGE_SRC)`, усі Visibility_Facts true, verifier `confirmed`, `stepIndex 0..5`): `handoff` типу `captcha` у тому самому ході, `verifierCalls = 1`, 0 `applyFormAction`
    - Видимий текст «We've detected unusual activity from your device»: `handoff` типу `challenge`
    - Rate limit (`nav.status = 429` + `Retry-After: 600` або видимий текст «Too many attempts. Try again in 10 minutes»): outcome `rateLimited`, `nodeStatus ∈ {unverified, failed}`, непорожній `reason`, `retryAfterMs = 600000`, 0 Planner calls, 0 дій
    - Consent (кнопка «Create account», ToS-checkbox або «Sign up» під «By signing up, you agree to our Terms», Planner планує click, grant відсутній): click не застосовано, outcome `consentRequired`, повідомлення перелічує всі consent-елементи
    - Підтверджений Human_Step (`code`, `phone`, `deviceVerification`, `payment`) до вичерпання ladder: `handoff` незалежно від `X.ladder`
  - `apps/agent/src/pipeline/orchestrator.compliance.bug.test.ts` (Resume, fake agent):
    - consent-пауза + `userCompleted(..., 'letAgentDecide')`: `driveCalls = 0`, вузол `needsHuman` з `humanReason = 'consent'`
    - `NodeSession.rateLimitedUntil = now + 10 min` + `userCompleted` (обидва режими) або новий `runFrom`: 0 `navigate`, 0 drive, статус `unverified`/`failed` з причиною зберігається
  - Run test on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists)
  - Задокументувати контрприклади, наприклад: `launchPersistentContext` отримує `userAgent: 'Mozilla/5.0 (X11; Linux x86_64) … Chrome/130.0.0.0 …'`; init script містить `Object.defineProperty(Navigator.prototype, 'platform'`; `fill('acme')` дає 4× `pressSequentially`; `click` дає `mouse.move(…, { steps: 4..7 })`; видима CAPTCHA має `verifierCount = 0` після 4 ходів і застосовані `scroll`/`click`; «Create account» натиснуто без згоди
  - Звірити контрприклади з гіпотезами причин 1–5 з design.md; якщо гіпотезу спростовано, зупинитися й повідомити користувача
  - Mark task complete when test is written, run, and failure is documented
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Поведінка поза Bug_Condition не змінюється
  - **IMPORTANT**: Follow observation-first methodology: спершу спостерегти поведінку невиправленого коду для входів, де `isBugCondition(X) = false`, і лише потім записати її як property
  - Тести не перевіряють таймінг і не залежать від випадкової паузи в `drive` (порівнюються лише послідовності дій і outcome)
  - `apps/agent/src/pipeline/decision/analysis.prop.preservation.test.ts`:
    - Скопіювати поточний `classifyBlockerCandidates` у тестовий файл як `classifyBlockerCandidates_v0`
    - Classifier equivalence: `fc.array(rawElementArb)` без збігів `challenge`, `rateLimit`, `consentNotice` і без `tel`/phone input → `classifyBlockerCandidates(raw) = classifyBlockerCandidates_v0(raw)`
    - Reddit false CAPTCHA: слово «captcha» × місце (title, URL, `display:none`, `opacity:0`, `aria-hidden`, `.grecaptcha-badge`, `data-size=invisible`) → 0 кандидатів
  - `apps/agent/src/pipeline/decision/pipeline.prop.preservation.test.ts`:
    - Reddit end-to-end: 0 Verification_Pass, 0 Hand_Off, email заповнено (3.7)
    - Neutral actions: не-consent label-и (`fc.constantFrom('Next','Continue','Sign up with email','Use email instead','Continue with Google','Accept all')` плюс довільні рядки, що не матчать `CONSENT_LABEL` з design.md) без consent-notice → послідовність `applyFormAction` (kind, ref, value) і outcome такі, як записано з невиправленого коду (3.11)
    - Plain stall: сторінка без кандидатів і без прогресу → ladder проходить `click → scroll → wait → tryAnotherPath → useAnotherOption`, Hand_Off немає (3.11)
  - Наявні preservation-тести, які мають лишитися зеленими без змін логіки: `manager.preservation.test.ts` (executablePath, distinct contexts, `dispose`, env passthrough, display selection, CDP screencast), `pipeline.dob.test.ts`, `pipeline.prop.resumeAnalysis.test.ts`, `pipeline.prop.notConfirmed.test.ts`, `verifier.prop.guard.test.ts`, `orchestrator.prop.*`. Тест «on a working Xvfb … WebGL is only masked» (`initScripts.length > 0`) закріплює дефект і НЕ є preservation (переписується в 3.5)
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - Mark task complete when tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11_

- [x] 3. Fix for agent compliance alignment (без маскування автоматизації, з передачею людині документованих кроків)

  - [x] 3.1 Area A: драйвер і sandbox на стандартному Playwright
    - `apps/agent/package.json`: прибрати `patchright`, додати `playwright` тієї ж major.minor; `pnpm install`; Chromium ставиться через `pnpm exec playwright install chromium`, `AGENT_BROWSER_PATH` працює як раніше
    - Видалити `apps/agent/src/sandbox/stealth.ts` (`StealthMode`, `STEALTH_INIT_SCRIPT`, `buildUserAgent`, `contextOptionsFor`)
    - `manager.ts`: імпорт `chromium`, `BrowserContext` з `'playwright'`; прибрати `contextOptionsFor` spread, `headlessChromeVersion()` і невикористаний `execFileSync`; НЕ додавати `ignoreDefaultArgs` чи `--disable-blink-features=AutomationControlled` (`--enable-automation` за замовчуванням лишається); `args` рендерингу, `viewport: null`, `env`, `executablePath`, `clearStaleProfileLocks`, `startXvfb`, `buildBrowserEnv` без змін; переписати коментарі без згадок Patchright
    - `browserSandbox.ts`: `import type { BrowserContext, Page, Locator } from 'playwright'`; прибрати `addInitScript(STEALTH_INIT_SCRIPT[mode])`, але лишити localStorage-restore script (3.8)
    - `applyFormAction`: `fill` → `await loc.fill(action.value ?? '')`; `click` → `await loc.click({ timeout: 5000 })` + `waitForLoadState`; помилка кліку повертається як `{ ok: false, message }`; видалити `humanClick`, `humanType`, `humanPause`; type-ahead fallback для ARIA-combobox лишається без випадкових затримок
    - Додати пасивну фіксацію main-frame навігації (`page.on('response', …)` → `{ status, retryAfter }`) і метод `lastNavigation(): NavInfo`; запити не змінюються
    - `screencast.ts`: `import type { CDPSession } from 'playwright'`
    - Оновити коментарі про «Patchright isolated world» у `describeInteractables` (`browserSandbox.ts`) і `buildCollectorScript` (`analysis.ts`); `page.evaluate` тепер у main world, захисту через приховування не додавати
    - `.env.example`, `docs/architecture.md`: «Patchright (a stealth Playwright fork)» → «Playwright»
    - _Bug_Condition: isBugCondition(X) для X = Launch і X = Act з design.md_
    - _Expected_Behavior: expectedBehavior(X, result) для Launch (playwright, без userAgent, без ignoreDefaultArgs, без evasion init scripts) і Act (один `locator.fill`/`locator.click`, 0 `mouse.move`, 0 випадкових пауз)_
    - _Preservation: ізольовані профілі, Xvfb + screencast, display/env selection, storageState restore_
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.8_

  - [x] 3.2 Area B: Platform_Challenge і Human_Step ведуть до негайного Hand_Off
    - `types.ts`: `BlockerType` доповнити `challenge`, `phone`; `PLATFORM_CHALLENGE_TYPES = ['captcha','challenge']`; `RawElement` (`source: 'text'`) отримує `match: 'device' | 'challenge' | 'rateLimit' | 'consentNotice'`; `EnvironmentSnapshot` отримує `rateLimit`, `consent`, `nav`; нові outcome `rateLimited` і `consentRequired`; `DriveExtra.consentGrant?`
    - `analysis.ts`: regex `PLATFORM_CHALLENGE_TEXT`, `RATE_LIMIT_TEXT`, `CONSENT_NOTICE_TEXT` лише по видимому тексту (ніколи title чи URL); text walker записує `match` з тими самими лімітами; `classifyBlockerCandidates` додає кандидатів `challenge` (видимий text match) і `phone` (видимий `tel`/`autocomplete^=tel`/`/phone|mobile/` input), наявні гілки без змін; `analyzeEnvironment` заповнює `rateLimit`, `consent`, `nav`
    - `verifier.ts`: `BLOCKER_TYPES` + `challenge`, `phone`, опис у prompt; `applyFailClosedGuard` без змін
    - `pipeline.ts` (`drive`): новий `checkHumanSteps(env)` після `analyse` і до DOB/Planner; порядок у ході: (a) Platform_Challenge → verify → handoff; (b) Rate_Limit_Signal → stop; (c) інші Human_Step → verify → handoff; (d) DOB; (e) Planner; (f) consent gate; (g) дії; щонайбільше одна Verification_Pass за хід; `not_confirmed` додає кандидата в `rejected` і хід іде далі (3.7)
    - `pipeline.ts`: Planner `blockerClaim` верифікується одразу, без умови `wasExhausted`; видалити `this.sleep(250 + Math.floor(Math.random() * 500))`; прибрати `f.phone` з `facts()`; оновити doc-коментар класу
    - `handoff.ts`: `HumanReason` + `challenge`, `phone`, `consent`; `BLOCKER_HUMAN_NAMES`, `HUMAN_CARD_TEXT` для нових причин; `buildConsentRequest(consent)`
    - `planner.ts`: `ALLOWED_BLOCKER_TYPES` + `challenge`, `phone`; прибрати з prompt «as little human help as possible», «accepting required terms … on your own», `Agree/Accept` серед advance-кнопок і приклад прийняття terms; додати правило «never solve, bypass or work around a CAPTCHA, bot-check, unusual-activity, lock or rate-limit screen; claim it» і правило про consent як рішення користувача; прибрати `phone` з facts
    - `packages/core/src/types.ts`: `HumanReason` + `challenge`, `phone`, `consent`; `packages/core/src/registration.ts`: `SessionStatusKind` + `unverified`; перезібрати `packages/core/dist`
    - `apps/web/src/pages/LaunchPage.tsx`: `STATUS_EMOJI.unverified = '⚪'` і label `unverified`
    - _Bug_Condition: isBugCondition(Turn) де visibleChallenge(env) OR (humanStepVisible(env) AND NOT isExhausted(ladder))_
    - _Expected_Behavior: handoff типу `captcha | challenge` (або Human_Step) у тому самому ході, `verifierCalls = 1`, 0 дій, без кроку Strategy_Ladder_
    - _Preservation: відхилення хибної CAPTCHA (Reddit) без Hand_Off, `applyFailClosedGuard`, секрети лишаються людині, `AUTO`-кроки, ladder для stall без людського кроку_
    - _Requirements: 2.6, 2.9, 3.7, 3.10, 3.11_

  - [x] 3.3 Area C: Rate_Limit_Signal зупиняє вузол з backoff
    - Новий `apps/agent/src/pipeline/decision/rateLimit.ts`: `detectRateLimit({ texts, nav, now })`, `parseRetryAfter` (секунди, HTTP-date), `parseTextDelay`, `DEFAULT_BACKOFF_MS = 15 min`, clamp `[60 s, 24 h]`, `REFUSAL_TEXT` → `failed`, інакше `unverified`, `canAttempt(now, rateLimitedUntil)`
    - `pipeline.ts`: якщо `env.rateLimit` є і Platform_Challenge не підтверджено, повернути `rateLimited` без дій; перевірка повторюється на `after`-snapshot, щоб останній хід не дійшов до `checkAccountUsable`
    - `sessionRegistry.ts`: `NodeSession.rateLimitedUntil?`, `rateLimitReason?`
    - `orchestrator.ts`: `mapOutcomeToNodeUpdate` для `rateLimited` (detail з часом повтору, `retryAt`, `mayContinue: kind === 'service'`); `applyOutcome` ставить статус, пише `rateLimitedUntil` у registry і НЕ викликає `checkAccountUsable`; foundation-вузол зупиняє run (`waiting`)
    - `backoffGate(node, handle)` на початку кожної ітерації `runFrom` (до `getOrCreate`/`navigate`) і на початку `userCompleted` (обидва режими); автоматичного таймера повтору немає; після успішного drive без rate limit `rateLimitedUntil` очищується
    - Unit-тести `rateLimit.test.ts`: `parseRetryAfter` (секунди, дата, сміття), `parseTextDelay`, clamp, `REFUSAL_TEXT`, `canAttempt` на межі `now = until`
    - _Bug_Condition: isBugCondition(Turn) де rateLimited(env, nav); isBugCondition(Resume) де now < rateLimitedUntil_
    - _Expected_Behavior: `rateLimited { nodeStatus ∈ {unverified, failed}, reason ≠ '', retryAfterMs > 0 }`, 0 дій; у Backoff_Window 0 навігацій і 0 drive_
    - _Preservation: Stop_Continue_Control, режими resume, Session_Registry_
    - _Requirements: 2.7, 3.5, 3.6, 3.8_

  - [x] 3.4 Area D: Consent_Step як `USER_DECISION`
    - Новий `apps/agent/src/pipeline/decision/consent.ts`: `CONSENT_LABEL`, `TERMS_LABEL`, `ADVANCE_LABEL` з design.md, `isConsentLabel`, `detectConsentStep(env)`, `isConsentAction(action, consent)`, `grants(grant, action, env)`; `Sign up with email`, `Continue with Google`, `Use email instead`, cookie `Accept all` не матчаться; при неоднозначності обирається пауза
    - `pipeline.ts` крок (f): consent-дія застосовується лише з валідним невикористаним grant і один раз (grant → `used`); інакше застосовуються лише не-consent дії ходу, далі `{ status: 'consentRequired', consent, message: buildConsentRequest(consent) }`; перевірка діє й після заміни дії в `applyAnotherOption`
    - `orchestrator.ts`: `consentRequired` → `needsHuman`, `humanReason: 'consent'`; `applyOutcome` викликає `pauseForHuman(..., 'consent', false)` і зберігає `pendingConsent` (`Map<nodeId, ConsentStep>`)
    - `userCompleted` при `pending = consent`: `didItMyself` створює `ConsentGrant { pageKey, labels, used: false }`, пише `observed: 'user confirmed: <labels>'` і передає grant у `advanceNode(..., resuming=true)`; `letAgentDecide` grant не створює, drive не запускає, вузол лишається `needsHuman(consent)`, у чат іде пояснення, що це рішення користувача; grant живе один drive і не відновлюється після рестарту
    - `browserSandbox.clickNext()`: прибрати кандидати `Sign up`, `Create`, `Agree`, label фільтрувати через `isConsentLabel`
    - `tryAutoCode`: submit вибирати серед `!isConsentLabel(label)` (Email_Code_Flow без consent без змін)
    - Unit-тести `consent.test.ts`: таблиця label → `isConsentLabel` (позитиви `Create account`, `Sign up`, `Agree and join`, `I agree`; негативи `Sign up with email`, `Continue with Google`, `Accept all`, `Next`), ToS-checkbox, implied consent через notice
    - _Bug_Condition: isBugCondition(Turn) де consentAction(plan, env) AND NOT grants(grant, plan, env); isBugCondition(Resume) де pending = 'consent' AND mode = 'letAgentDecide'_
    - _Expected_Behavior: `consentRequired`, жодної застосованої consent-дії, повідомлення перелічує всі items; `letAgentDecide` дає 0 drive і `needsHuman(consent)`_
    - _Preservation: Email_Code_Flow, режими resume з Environment_Analysis, нейтральні `Next`/`Continue` лишаються `AUTO`_
    - _Requirements: 2.8, 2.9, 3.3, 3.6, 3.11_

  - [x] 3.5 Оновити тести, що закріплюють evasion, і перевести mock-и на `playwright`
    - Усі `vi.mock('patchright')` → `vi.mock('playwright')` (`manager.preservation.test.ts`, `manager.bug.test.ts`, `sandbox.compliance.bug.test.ts` із задачі 1); `vi.importActual<typeof import('patchright')>('patchright')` → `'playwright'`; `import('patchright').Page` → `import('playwright').Page`
    - Перевірити, що після заміни жоден тест не запускає справжній браузер поза `describe.skipIf(!CHROME)`
    - `stealth.integration.test.ts` перейменувати на `sandbox.integration.test.ts`; прибрати assertions на відсутність `--enable-automation`, наявність `AutomationControlled`, `webdriver !== true`, відсутність `HeadlessChrome`/SwiftShader і підмінений `platform`; `page.evaluate(expr, undefined, {}, false)` → `page.evaluate(expr)`; додати honest-browser перевірки: `navigator.userAgent` дорівнює заголовку `User-Agent` першого запиту, getter `Navigator.prototype.platform` і `WebGLRenderingContext.prototype.getParameter` містять `[native code]`; display/env/profiles/cookies/`SingletonLock`/`storageState`/`dispose` перевірки лишаються
    - `manager.bug.test.ts` case 6 (headless signals «no HeadlessChrome and no SwiftShader»): видалити або переписати як перевірку відсутності `userAgent` і evasion init scripts
    - `manager.preservation.test.ts` «on a working Xvfb … WebGL is only masked» (`initScripts.length > 0`): переписати так, щоб init script був лише localStorage-restore і лише за наявності `storageState`
    - `pipeline.regression.test.ts` «a claim before the ladder is exhausted is not verified»: переписати на очікування Verification_Pass одразу
    - `pipeline.prop.exhaustionVerifies.test.ts` «fewer than 5 stalled turns triggers no verification»: переписати на «видимий підтверджений кандидат верифікується в ході появи незалежно від ladder»
    - Не додавати в жоден тест очікувань, що вимагають Evasion_Measure
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.9_

  - [x] 3.6 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Агент не маскує автоматизацію й передає людині документовані кроки
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test. Єдина дозволена правка: mock-ціль `patchright` → `playwright` (3.5)
    - The test from task 1 encodes the expected behavior
    - Run bug condition exploration test from step 1
    - **EXPECTED OUTCOME**: Test PASSES (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9_

  - [x] 3.7 Verify preservation tests still pass
    - **Property 2: Preservation** - Поведінка поза Bug_Condition не змінюється
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run preservation property tests from step 2
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm all tests still pass after fix (no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11_

- [x] 4. Checkpoint - Ensure all tests pass
  - Запустити `pnpm -r test -- --run` (або `vitest --run` в `apps/agent`) і typecheck для `apps/agent`, `packages/core`, `apps/web`
  - Перевірити `grep -rn patchright` по `apps`, `packages`, `docs`, `.env.example` і lockfile: збігів немає
  - Перевірити, що жодна зміна не додала Evasion_Measure (див. жорстке обмеження вгорі)
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Жодна задача не додає й не посилює обхід виявлення ботів. Це обмеження має пріоритет над будь-яким тестом чи рев'ю.
- Задачі 1 і 2 пишуть різні файли й можуть виконуватися паралельно. Задачі 3.1–3.5 послідовні, бо 3.2, 3.3 і 3.4 редагують `pipeline.ts` і `orchestrator.ts`, а 3.5 залежить від заміни залежності в 3.1.
- Зміна `clickNext()` винесена в 3.4, бо їй потрібен `isConsentLabel` з `consent.ts`.
- Тести з задач 1 і 2 після виправлення змінюються лише в одному: mock-ціль `patchright` → `playwright`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "2"] },
    { "id": 1, "tasks": ["3.1"] },
    { "id": 2, "tasks": ["3.2"] },
    { "id": 3, "tasks": ["3.3"] },
    { "id": 4, "tasks": ["3.4"] },
    { "id": 5, "tasks": ["3.5"] },
    { "id": 6, "tasks": ["3.6", "3.7"] },
    { "id": 7, "tasks": ["4"] }
  ]
}
```
