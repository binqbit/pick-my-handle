# Requirements Document

## Introduction

Специфікація описує сторінки Brand, Security і Registry веб-застосунку Pick My Handle. Brand автоматизується агентом: після схвалення аватара агент заповнює публічні поля профілю вже зареєстрованих акаунтів. Security є ручним чеклістом без запуску агента. Registry показує три незалежні статуси кожного акаунта та включає їх у безпечний експорт.

## Glossary

- **Web_App**: веб-застосунок `apps/web`.
- **Brand_Page**: сторінка `/brand`.
- **Security_Page**: сторінка `/security`.
- **Registry_Page**: сторінка `/registry`.
- **Agent**: локальний сервіс `apps/agent`, що виконує сценарії в sandbox.
- **Orchestrator**: `PipelineOrchestrator` в Agent.
- **Brand_Validator**: функції `validateBrandInput`, `normalizeLinks`, `isAllowedLink` у `@pmh/core`.
- **Brand_Verifier**: функція `brandApplied` у `@pmh/core`.
- **Avatar_Generator**: функції `generateAvatarSpec`, `avatarSvg`, `rasterizeAvatar`, `validateAvatarFile`.
- **Status_Reducer**: чиста функція `applyStatusEvent`.
- **Security_Evaluator**: функція `deriveSecurityStatus`.
- **Registry_Exporter**: функція `buildSafeRegistry`.
- **Brand_Draft**: чернетка бренду (ім'я, опис, посилання, режим аватара), що зберігається в localStorage без секретів.
- **Акаунт**: вузол конвеєра, для якого `registration` має значення `done`.
- **Секрет**: пароль, код підтвердження, 2FA-код або номер телефону.
- **Статус**: одне зі значень `notStarted`, `inProgress`, `needsHuman`, `done`, `failed`.

## Requirements

### Requirement 1: Доступність сторінки Brand

**User Story:** Як користувач, я хочу бачити сторінку Brand лише тоді, коли є зареєстровані акаунти, щоб не запускати налаштування бренду без акаунтів.

#### Acceptance Criteria

1. IF жоден вузол конвеєра не має статусу `done`, THEN THE Brand_Page SHALL показати стан `locked` з кнопкою переходу до `/launch`.
2. WHEN принаймні один вузол має статус `done`, THE Brand_Page SHALL показати форму бренду та список акаунтів з чекбоксами вибору.
3. WHILE статус Agent не дорівнює `online`, THE Brand_Page SHALL вимкнути кнопку запуску та показати попередження.
4. WHILE статус Agent не дорівнює `online`, THE Brand_Page SHALL дозволяти редагування форми.

### Requirement 2: Валідація вводу бренду

**User Story:** Як користувач, я хочу отримувати зрозумілі повідомлення про помилки вводу, щоб виправити їх до запуску.

#### Acceptance Criteria

1. IF опис після видалення пробілів на краях порожній або довший за 500 символів, THEN THE Brand_Validator SHALL повернути проблему для поля опису.
2. IF кількість посилань перевищує 5, THEN THE Brand_Validator SHALL повернути проблему для поля посилань.
3. IF посилання має схему, відмінну від `http` або `https`, THEN THE Brand_Validator SHALL відхилити це посилання.
4. IF посилання містить облікові дані у форматі `user:pass@`, THEN THE Brand_Validator SHALL відхилити це посилання.
5. IF довжина посилання перевищує 2048 символів, THEN THE Brand_Validator SHALL відхилити це посилання.
6. THE Brand_Validator SHALL повертати порожній список проблем для вводу, що відповідає всім правилам.
7. WHEN Brand_Validator нормалізує список посилань, THE Brand_Validator SHALL прибрати пробіли на краях, порожні значення та дублікати, зберігши порядок першої появи.
8. IF Brand_Validator повертає непорожній список проблем, THEN THE Brand_Page SHALL показати повідомлення біля відповідного поля та вимкнути кнопку запуску.

### Requirement 3: Аватар

**User Story:** Як користувач, я хочу побачити прев'ю аватара й схвалити його до запуску, щоб агент не завантажив небажане зображення.

#### Acceptance Criteria

1. WHEN користувач обирає режим «Згенерувати», THE Avatar_Generator SHALL створити прев'ю аватара без звернення до мережі.
2. THE Avatar_Generator SHALL повертати однакову специфікацію аватара для однакових значень `handle` і `variant`.
3. THE Avatar_Generator SHALL створювати специфікацію з `hue` у проміжку від 0 включно до 360 виключно та `initials` довжиною від 1 до 2 символів.
4. THE Avatar_Generator SHALL створювати SVG із валідним `viewBox` і без елемента `script`.
5. IF власний файл аватара має тип, відмінний від `image/png` та `image/jpeg`, THEN THE Avatar_Generator SHALL відхилити файл із повідомленням про тип.
6. IF розмір власного файлу аватара перевищує 512 КіБ, THEN THE Avatar_Generator SHALL відхилити файл із повідомленням про розмір.
7. WHEN користувач змінює аватар, THE Brand_Page SHALL скинути схвалення аватара.
8. WHILE аватар не схвалений і не обрано «Без аватара», THE Brand_Page SHALL тримати кнопку запуску неактивною.
9. WHEN аватар замінено, THE Brand_Page SHALL звільнити попередній object URL.

### Requirement 4: Запуск Brand-прогону

**User Story:** Як користувач, я хочу запустити налаштування бренду для вибраних акаунтів, щоб профілі були заповнені однаково.

#### Acceptance Criteria

1. WHEN користувач натискає «Запустити Brand setup» з валідним вводом і схваленим аватаром, THE Web_App SHALL надіслати Agent повідомлення `startBrandSetup` з `handle`, `brand` і `viewKeys` вибраних акаунтів.
2. THE Web_App SHALL включати `avatar` у `brand` лише коли аватар схвалений.
3. IF Agent отримує `startBrandSetup` з непорожнім списком проблем валідації, THEN THE Agent SHALL відповісти повідомленням `error` і не відкривати sandbox.
4. THE Orchestrator SHALL обробляти акаунти з `viewKeys` послідовно.
5. IF вузол відсутній у конвеєрі або не має `registration = done`, THEN THE Orchestrator SHALL пропустити його без надсилання статусу.
6. WHEN Orchestrator починає обробку акаунта, THE Orchestrator SHALL надіслати `status` з `kind = brandSetup`, значенням `inProgress` та джерелом `platform/browser`.
7. WHEN Agent отримує `userCompleted` або `abort` із `taskId`, що починається з `brand:`, THE Agent SHALL передати його в Orchestrator, а не в обробник реєстрації.
8. THE Orchestrator SHALL використовувати profile workspace відповідного вузла для sandbox.

### Requirement 5: Автентифікація та участь людини

**User Story:** Як користувач, я хочу вводити секрети сам, щоб агент ніколи не бачив моїх паролів.

#### Acceptance Criteria

1. IF сесія акаунта в sandbox не авторизована, THEN THE Orchestrator SHALL надіслати `needsHuman` з причиною `credentials` і статус `brandSetup = needsHuman`.
2. WHEN Agent отримує `userCompleted` для `brand:<viewKey>`, THE Orchestrator SHALL повторно перевірити авторизацію.
3. THE Agent SHALL не вводити, не передавати й не зберігати Секрети під час Brand-прогону.
4. THE Agent SHALL не включати Секрети в події, логи та промпти Brand-прогону.
5. IF на сторінці налаштувань немає елемента завантаження файлу, THEN THE Orchestrator SHALL надіслати `needsHuman` з причиною `consent` та інструкцією завантажити аватар вручну.
6. WHEN користувач натискає «Готово» для `needsHuman`, THE Brand_Page SHALL надіслати `userCompleted` з відповідним `taskId`.
7. WHEN користувач натискає «Зупинити», THE Brand_Page SHALL надіслати `abort` з відповідним `taskId`.

### Requirement 6: Обмеження дій агента

**User Story:** Як користувач, я хочу, щоб агент змінював лише публічні поля профілю, щоб він не зачепив безпеку акаунтів.

#### Acceptance Criteria

1. WHILE `goal = brand`, THE Agent SHALL змінювати лише ім'я, опис, посилання та аватар профілю.
2. THE planner prompt для `goal = brand` SHALL забороняти зміну пароля, e-mail, телефону, 2FA, налаштувань безпеки та видалення акаунта.
3. WHEN Agent виконує дію `upload`, THE Agent SHALL записати аватар у тимчасовий файл у `dataDir` і видалити його одразу після дії.
4. THE Agent SHALL не включати байти аватара в промпт, лише ознаку `attached` або `none`.

### Requirement 7: Підтвердження результату

**User Story:** Як користувач, я хочу, щоб успіх відображався лише після підтвердження, щоб не покладатися на неправдивий статус.

#### Acceptance Criteria

1. WHEN Agent завершує заповнення полів, THE Orchestrator SHALL перезавантажити сторінку та зчитати видимий текст.
2. THE Brand_Verifier SHALL повертати `true` тоді й лише тоді, коли видимий текст містить перші 40 символів опису (без урахування регістру та кількості пробілів) і кожен хост введених посилань.
3. WHEN Brand_Verifier повертає `true`, THE Orchestrator SHALL надіслати `status` з `brandSetup = done` та джерелом `platform/browser`.
4. IF Brand_Verifier повертає `false`, THEN THE Orchestrator SHALL надіслати `status` з `brandSetup = failed`.
5. IF відбувається `rateLimited`, THEN THE Orchestrator SHALL надіслати `status` з `brandSetup = failed`.
6. WHEN змінюється `brandSetup` акаунта, THE Orchestrator SHALL залишати значення `registration` і `securitySetup` без змін.
7. IF акаунт має `brandSetup = failed`, THEN THE Brand_Page SHALL дозволити повторний запуск для цього акаунта.

### Requirement 8: Показ прогресу Brand

**User Story:** Як користувач, я хочу бачити, що робить агент з кожним акаунтом, щоб розуміти стан прогону.

#### Acceptance Criteria

1. WHILE Brand-прогін триває, THE Brand_Page SHALL показати картку кожного акаунта зі статусом `brandSetup` і текстом `currentAction`.
2. WHEN надходить подія `status` для `brandSetup`, THE Status_Reducer SHALL оновити лише статус `brandSetup` вказаного акаунта.
3. THE Status_Reducer SHALL залишати без змін інші види статусів і інші акаунти.
4. WHEN Web_App перезавантажується, THE Web_App SHALL відновити Brand_Draft та статуси з localStorage і надіслати `pipelineSync`.
5. THE Web_App SHALL не продовжувати незавершений Brand-прогін автоматично після перезавантаження.

### Requirement 9: Збереження стану

**User Story:** Як користувач, я хочу не втрачати введене, щоб не вводити дані повторно.

#### Acceptance Criteria

1. THE Web_App SHALL зберігати Brand_Draft у localStorage за ключем `pmh.brand.v1`.
2. FOR ALL значень Brand_Draft, серіалізація з наступною десеріалізацією SHALL давати еквівалентне значення (round-trip).
3. THE Web_App SHALL зберігати для згенерованого аватара лише параметри `AvatarSpec`, а власне зображення тримати в пам'яті.
4. THE Web_App SHALL не зберігати Секрети в localStorage.
5. WHEN викликається `LaunchContext.reset()`, THE Web_App SHALL очистити Brand_Draft, статуси акаунтів і чекліст Security.
6. IF localStorage недоступний, THEN THE Web_App SHALL працювати зі станом у пам'яті без показу помилки.

### Requirement 10: Чекліст Security

**User Story:** Як користувач, я хочу чекліст безпеки для кожного акаунта, щоб вручну налаштувати 2FA й відновлення доступу.

#### Acceptance Criteria

1. IF жоден вузол не має статусу `done`, THEN THE Security_Page SHALL показати стан `locked`.
2. THE Security_Page SHALL показати картку з чеклістом для кожного акаунта, включно з e-mail і реєстратором.
3. THE Security_Page SHALL не запускати Agent і не відкривати sandbox.
4. WHEN користувач змінює позначку пункту, THE Web_App SHALL зберегти її в localStorage за ключем `pmh.security.v1`.
5. THE Security_Page SHALL показувати прогрес у форматі «N з M» для кожного акаунта.
6. WHEN прогрес змінюється, THE Security_Page SHALL оголосити зміну через живий регіон.
7. WHERE для акаунта відома сторінка налаштувань безпеки, THE Security_Page SHALL показати посилання з `target="_blank"` і `rel="noopener noreferrer"`.
8. THE Security_Evaluator SHALL повертати `notStarted`, якщо жоден пункт не позначений.
9. THE Security_Evaluator SHALL повертати `inProgress`, якщо позначено частину пунктів, але не всі обов'язкові.
10. THE Security_Evaluator SHALL повертати `done` тоді й лише тоді, коли позначено всі обов'язкові пункти.
11. THE Security_Evaluator SHALL повертати джерело `manual`.
12. THE Security_Evaluator SHALL не знижувати статус при додаванні позначки (монотонність).

### Requirement 11: Статуси в Registry

**User Story:** Як користувач, я хочу бачити три статуси кожного акаунта, щоб розуміти, що завершено.

#### Acceptance Criteria

1. THE Registry_Page SHALL показати для кожного запису значки `registration`, `brandSetup` і `securitySetup`.
2. THE Registry_Page SHALL передавати значення статусу текстом та іконкою, а не лише кольором.
3. THE Web_App SHALL перетворювати статус вузла конвеєра на `registration` за таблицею: `queued`, `opening` → `notStarted`; `working`, `waitingForAgent`, `unverified` → `inProgress`; `needsHuman`, `needsConfig` → `needsHuman`; `done` → `done`; `failed` → `failed`.
4. THE Web_App SHALL обчислювати три статуси незалежно один від одного.

### Requirement 12: Безпечний експорт реєстру

**User Story:** Як користувач, я хочу експортувати реєстр без паролів, щоб безпечно ділитися ним.

#### Acceptance Criteria

1. THE Registry_Exporter SHALL повертати структуру з `brand`, `exportedAt` та списком акаунтів із `service`, `name`, `login`, `passwordRef` і трьома статусами.
2. WHERE акаунт має збережений пароль, THE Registry_Exporter SHALL записати `passwordRef` у вигляді посилання `pm://...`.
3. WHERE акаунт не має пароля, THE Registry_Exporter SHALL записати `passwordRef = null`.
4. THE Registry_Exporter SHALL не включати в результат жодного значення пароля.
5. THE Web_App SHALL залишати експорт облікових даних (CSV, лише в пам'яті) без змін.

### Requirement 13: Протокол і порядок виконання

**User Story:** Як розробник, я хочу мінімальні зміни протоколу, щоб не ламати наявну поведінку.

#### Acceptance Criteria

1. THE `UiToAgent` protocol SHALL містити варіант `startBrandSetup` з полями `handle`, `brand` і `viewKeys`.
2. THE Agent SHALL відхиляти повідомлення `startBrandSetup` розміром понад ліміт WebSocket з повідомленням `error`.
3. THE `FormActionCmd` SHALL підтримувати дію `upload` з полями `ref` і `file = 'avatar'`.
4. WHEN Orchestrator відкриває сторінку профілю, THE Orchestrator SHALL використовувати `BRAND_SETTINGS_URLS[service]` або, за його відсутності, останній відомий URL вузла.
5. WHEN Brand-прогін завершує акаунт у фінальному статусі, THE Orchestrator SHALL не змінювати статуси ще не оброблених акаунтів.

### Requirement 14: Доступність і продуктивність

**User Story:** Як користувач, я хочу швидкі та доступні сторінки, щоб користуватися ними без бар'єрів.

#### Acceptance Criteria

1. THE Web_App SHALL завантажувати логіку canvas для аватара динамічно лише на маршруті `/brand`.
2. THE Web_App SHALL вкладатися в бюджет бандла, який перевіряє `scripts/check-budgets.mjs`.
3. THE Brand_Page SHALL забезпечувати для кожного поля форми підпис і доступне повідомлення про помилку.
4. THE Security_Page SHALL забезпечувати доступність чекбоксів з клавіатури та підписи для кожного пункту.