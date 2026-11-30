# Документ вимог до виправлення (Bugfix)

## Introduction

README.md і docs/how-it-works.md описують браузерного агента PickMyHandle як видиму, ізольовану, headed-сесію Playwright, яка виконує лише дозволені платформою кроки без секретів. За документацією bot-check, CAPTCHA та «unusual activity» ведуть до реактивної передачі керування людині (`NEEDS_HUMAN`), rate limit дає `unverified` з «retry later», а фінальне «Create account» і прийняття ToS є `USER_DECISION`. Також кожна платформа має свої ToS і політику автоматизації, і агент їх дотримується.

Код відійшов від цих умов. Агент маскує ознаки автоматизації: підміняє fingerprint (userAgent, `navigator.platform`, WebGL vendor/renderer), працює на `patchright` (форк Playwright, призначений приховувати `navigator.webdriver` і `--enable-automation`) та імітує людину через `humanClick`/`humanType`. Decision_Pipeline зі специфікації `.kiro/specs/agent-decision-rework` мінімізує передачі керування й сам доводить реєстрацію до Account_Usable, зокрема сам натискає «Create account» і приймає ToS. Сервіси розпізнають агента як бота й блокують акаунти, а продукт порушує власні задокументовані гарантії.

Виправлення має привести агента у відповідність до документації. **Виправлення НЕ додає й НЕ посилює жодного обходу виявлення ботів.** Правильна поведінка: припинити маскування автоматизації та передавати керування людині там, де цього вимагає документація.

Глосарій (терміни з `.kiro/specs/agent-decision-rework` зберігають своє значення):

- **Evasion_Measure**: будь-який механізм, мета якого приховати автоматизацію від сайту: підміна userAgent, `navigator.platform`, WebGL vendor/renderer чи інших fingerprint-значень, драйвер, що приховує сигнали автоматизації, або імітація людської поведінки для обходу детекторів.
- **Platform_Challenge**: bot-check, CAPTCHA, екран «unusual activity» / «suspicious activity», екран блокування чи призупинення акаунта.
- **Rate_Limit_Signal**: відповідь або екран, що повідомляє про перевищення ліміту запитів чи тимчасове блокування (наприклад, HTTP 429, «too many attempts», «try again later»).
- **Consent_Step**: прийняття Terms of Service / політик і фінальне підтвердження «Create account» / «Sign up» / «Agree and join».

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN sandbox запускається в режимі `headless` THEN система підміняє userAgent через `buildUserAgent` / `contextOptionsFor` у `apps/agent/src/sandbox/stealth.ts`, видаючи headless Chrome за звичайний desktop Chrome

1.2 WHEN sandbox запускається в режимі `headless` THEN система додає через `context.addInitScript` (`STEALTH_INIT_SCRIPT` у `browserSandbox.ts`) `PLATFORM_PATCH`, що перевизначає `navigator.platform`

1.3 WHEN sandbox запускається в режимі `headless` THEN система додає `WEBGL_PATCH`, який повертає SwiftShader як Intel GPU для `UNMASKED_VENDOR_WEBGL` / `UNMASKED_RENDERER_WEBGL`

1.4 WHEN агент запускає браузер (`manager.ts`, `browserSandbox.ts`, `screencast.ts` та інші модулі) THEN система використовує `patchright`, форк Playwright, призначений приховувати сигнали автоматизації (`navigator.webdriver`, `--enable-automation`), замість Playwright, вказаного в документації

1.5 WHEN агент виконує дію `click` або `fill` THEN система виконує `humanClick` / `humanType`, які імітують людські рухи миші та набір тексту, щоб сайти не розпізнали `fill()` як автоматизацію

1.6 WHEN на сторінці з'являється Platform_Challenge (bot-check, CAPTCHA, «unusual activity», екран блокування чи призупинення) THEN система пробує обійти його через Strategy_Ladder (повтор кліку, прокрутка, очікування, інший шлях, інша опція) замість негайної передачі керування людині

1.7 WHEN сервіс повертає Rate_Limit_Signal THEN система продовжує спроби в межах Strategy_Ladder або перезапускає ladder, що з боку сервісу виглядає як обхід обмеження, замість зупинки зі статусом `unverified` і причиною

1.8 WHEN реєстраційний потік доходить до Consent_Step (прийняття ToS або фінальне «Create account») THEN система сама натискає відповідний елемент або позначає чекбокс без явного підтвердження користувача

1.9 WHEN Decision_Pipeline вирішує, чи передавати керування людині THEN система дозволяє Hand_Off лише для Allowed_Blocker_Type (CAPTCHA, SMS, device verification, payment) і Credentials_Request, а для решти випадків, зокрема «unusual activity», блокувань і rate limit, свідомо уникає передачі керування

### Expected Behavior (Correct)

2.1 WHEN sandbox запускається в будь-якому режимі THEN система SHALL NOT перевизначати userAgent і SHALL використовувати userAgent, який браузер повідомляє сам

2.2 WHEN sandbox запускається в будь-якому режимі THEN система SHALL NOT перевизначати `navigator.platform` чи інші властивості `navigator` для приховування автоматизації

2.3 WHEN sandbox запускається в будь-якому режимі THEN система SHALL NOT змінювати значення WebGL vendor/renderer чи інші fingerprint-значення, і жоден init script SHALL NOT містити Evasion_Measure

2.4 WHEN агент запускає браузер THEN система SHALL використовувати стандартний Playwright (`playwright` / `@playwright/test`) згідно з документацією, і кодова база SHALL NOT залежати від `patchright` чи іншого драйвера, призначеного приховувати сигнали автоматизації

2.5 WHEN агент виконує дію `click` або `fill` THEN система SHALL використовувати стандартні дії Playwright і SHALL NOT містити логіку, мета якої імітувати людину, щоб обійти виявлення автоматизації

2.6 WHEN на сторінці з'являється видимий Platform_Challenge THEN система SHALL негайно припинити дії, перевести вузол у `NEEDS_HUMAN` з причиною простою мовою та SHALL NOT пробувати обійти, розв'язати чи оминути Platform_Challenge автоматично

2.7 WHEN сервіс повертає Rate_Limit_Signal THEN система SHALL припинити дії для цього вузла, записати результат `unverified` (або `failed`, якщо сервіс явно відмовив) з причиною та часом backoff, і SHALL NOT повторювати спроби до завершення backoff

2.8 WHEN реєстраційний потік доходить до Consent_Step THEN система SHALL зупинитися, показати користувачеві, що саме буде підтверджено, і продовжити лише після явного підтвердження користувача (`USER_DECISION`); без підтвердження система SHALL NOT натискати фінальне «Create account» і SHALL NOT приймати ToS

2.9 WHEN Decision_Pipeline вирішує, чи передавати керування людині THEN система SHALL передавати керування для кожного випадку, який документація відносить до людини (`login`, `phone`, `code`, `captcha`, `payment`, `confirmAccount`, Platform_Challenge, Consent_Step), і SHALL NOT мати мету мінімізувати кількість таких передач

### Unchanged Behavior (Regression Prevention)

3.1 WHEN агент запускає сесію для сервісу THEN система SHALL CONTINUE TO створювати ізольований persistent-профіль для кожного сервісу/вузла окремо

3.2 WHEN агент працює в режимі Xvfb THEN система SHALL CONTINUE TO запускати headed-браузер на приватному Xvfb-дисплеї та транслювати screencast у UI

3.3 WHEN сервіс надсилає код підтвердження на email THEN система SHALL CONTINUE TO отримувати код через Email_Code_Flow

3.4 WHEN форма містить поля дати народження THEN система SHALL CONTINUE TO заповнювати їх через DOB_Filler без виклику Planner

3.5 WHEN користувач натискає stop або continue THEN система SHALL CONTINUE TO зупинятися в безпечній точці та продовжувати з того самого стану (Stop_Continue_Control)

3.6 WHEN користувач відновлює роботу після Hand_Off THEN система SHALL CONTINUE TO підтримувати режими «I did it» і «You decide» та запускати Environment_Analysis перед наступною дією

3.7 WHEN Planner заявляє про CAPTCHA, але на екрані немає видимої CAPTCHA (сценарій Reddit: слово «captcha» лише в title, URL, прихованих вузлах чи невидимому reCAPTCHA badge) THEN система SHALL CONTINUE TO відхиляти заяву через Verification_Pass і продовжувати без Hand_Off

3.8 WHEN вузол проходить Hand_Off або перезапуск THEN система SHALL CONTINUE TO зберігати сесію вузла в Session_Registry

3.9 WHEN виконується перевірка доступності імені THEN система SHALL CONTINUE TO використовувати чесні HTTP/API-проби з ідентифікуючим User-Agent PickMyHandle (`checker/httpProvider.ts`) і повертати рівно один із чотирьох станів (`available` / `taken` / `invalid` / `unverified`), де timeout, помилка чи неоднозначна відповідь ніколи не стає `available`

3.10 WHEN крок потребує секрету (пароль, OTP/2FA, платіжні дані) THEN система SHALL CONTINUE TO передавати цей крок людині й ніколи не вводити секрет самостійно

3.11 WHEN агент виконує дозволені кроки без секретів (навігація, заповнення username / display name / bio / email, нейтральне «Continue» / «Next») THEN система SHALL CONTINUE TO виконувати їх автоматично (`AUTO`)
