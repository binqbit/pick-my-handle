# Requirements Document

## Introduction

PickMyHandle (README.md, docs/how-it-works.md) реєструє хендли бренду на сервісах через браузерного агента на Playwright (`apps/agent`). Після виправлення `agent-compliance-alignment` агент більше не маскує автоматизацію: `patchright`, підміну UA/WebGL і імітацію людини прибрано. Проте сервіси й далі блокують реєстрації, які веде агент.

Ця функція зменшує кількість блокувань лише чесними засобами:

1. **Assist_Mode**: агент не керує сторінкою реєстрації. Він відкриває офіційну сторінку реєстрації сервісу у власному браузері користувача через системний Opener, а веб-UI показує Assist_Card з підготовленими значеннями, які користувач копіює у форму сам.
2. **Driving_Mode** для кожного сервісу (`agent` | `assist`) з типовим значенням у Service_Catalog, яке користувач може змінити в Plan_Preview.
3. **Honest_Launch**: прибирання параметрів запуску браузера в режимі `agent` без жодної підміни.
4. **Pacing_Policy**: обмеження обсягу й частоти реєстрацій у режимі `agent` у Orchestrator.

**Жорстке обмеження.** Функція НЕ додає жодного Evasion_Measure. Заборонено: підміну fingerprint, UA чи `navigator`, stealth-плагіни чи драйвери, приховування `navigator.webdriver` чи `--enable-automation`, імітацію людського темпу, пауз чи траєкторій миші, ротацію проксі чи IP, автоматичні розв'язувачі CAPTCHA. Pacing_Policy обмежує обсяг і частоту запитів і не імітує людину: затримки фіксовані, без рандомізації.

Поведінка з `agent-compliance-alignment` зберігається: Hand_Off, Consent_Gate, backoff при Rate_Limit_Signal, Secrets_Rule, чотири стани доступності та Session_Registry.

## Glossary

- **Agent**: локальний Node.js-процес `apps/agent`, який хостить Playwright і обслуговує Control_Channel.
- **Web_UI**: React-інтерфейс PickMyHandle, що працює у вкладці браузера та спілкується з Agent через Control_Channel.
- **Control_Channel**: loopback-канал між Web_UI та Agent (команди start / resume / abort і події стану).
- **Orchestrator**: компонент Agent (`apps/agent/src/pipeline/orchestrator.ts`), що планує та виконує вузли пайплайну.
- **Node**: вузол пайплайну реєстрації одного сервісу для одного хендлу.
- **Service_Catalog**: каталог сервісів у `@pmh/core` (`ServiceDescriptor`), єдине джерело правди про сервіси.
- **Browser_Service**: сервіс із `capability: "browser"` у Service_Catalog.
- **Driving_Mode**: спосіб проходження реєстрації Browser_Service. Значення: `agent` (Agent веде сторінку через Playwright) або `assist` (користувач заповнює форму сам у Default_Browser за допомогою Assist_Card).
- **Default_Driving_Mode**: значення Driving_Mode, яке Service_Catalog задає для Browser_Service за замовчуванням.
- **Ban_Prone_Service**: Browser_Service, позначений у Service_Catalog як такий, що блокує реєстрації, які веде агент. Початковий перелік: `x`, `instagram`, `facebook`, `linkedin`, `reddit`, `tiktok`.
- **Signup_Url**: офіційна HTTPS-адреса сторінки реєстрації сервісу, записана в Service_Catalog.
- **Default_Browser**: браузер, який операційна система користувача відкриває за замовчуванням для HTTPS-посилань.
- **Opener**: системний засіб відкриття посилань у Default_Browser (`xdg-open` на Linux, `open` на macOS, `start` на Windows).
- **Assist_Card**: картка у Web_UI для Node у режимі `assist`, що містить Prepared_Values, Assist_Checklist і кнопки завершення.
- **Prepared_Values**: значення, підготовлені для форми: username, display name, email, bio, links та Generated_Password.
- **Generated_Password**: пароль, згенерований Agent для Node (`generatePassword`) і збережений у Session_Registry.
- **Copy_Action**: копіювання одного значення з Assist_Card у буфер обміну одним натисканням.
- **Password_Reveal**: явна дія користувача, після якої Web_UI показує Generated_Password у відкритому вигляді.
- **Assist_Checklist**: впорядкований список кроків реєстрації для Assist_Card, які користувач позначає виконаними.
- **Completion_Action**: дія користувача в Assist_Card: «I did it» (реєстрацію виконано) або «Not possible» (реєстрація неможлива).
- **Plan_Preview**: екран перегляду плану перед підтвердженням запуску.
- **Session_Registry**: сховище сесій вузлів (`apps/agent/src/pipeline/sessionRegistry.ts`, `NodeSession`).
- **Registry_Export**: імпорт/експорт реєстру акаунтів (сервіс, хендл, URL, логін, статуси, посилання на запис менеджера паролів), що не містить секретів.
- **Registration_Status**: статус реєстрації Node (`unverified`, `done`, `failed` тощо) за правилами `agent-compliance-alignment`.
- **Platform_Challenge**: bot-check, CAPTCHA, екран «unusual activity» / «suspicious activity», екран блокування чи призупинення акаунта.
- **Rate_Limit_Signal**: відповідь або екран, що повідомляє про перевищення ліміту запитів чи тимчасове блокування (наприклад, HTTP 429, «too many attempts», «try again later»).
- **Platform_Refusal**: явна відмова сервісу зареєструвати акаунт (наприклад, «we can't create your account», «signup blocked»).
- **Hand_Off**: передача керування людині зі станом `NEEDS_HUMAN`.
- **Consent_Gate**: зупинка перед Consent_Step (прийняття ToS, фінальне «Create account») до явного підтвердження користувача.
- **Secrets_Rule**: правило, за яким Agent не вводить секрети (пароль, OTP/2FA, платіжні дані), а Registry_Export, логи та трасування не містять секретів.
- **Evasion_Measure**: будь-який механізм, мета якого приховати автоматизацію від сайту (визначення з `agent-compliance-alignment`).
- **Sandbox_Manager**: компонент Agent (`apps/agent/src/sandbox/manager.ts`), що запускає браузер для вузлів у режимі `agent`.
- **System_Chrome**: Google Chrome або Chromium, встановлений в операційній системі, а не завантажений Playwright.
- **Bundled_Chromium**: Chromium, який постачає Playwright.
- **Known_Browser_Paths**: фіксований список типових шляхів System_Chrome для Linux, macOS і Windows, зашитий у Sandbox_Manager.
- **GPU_Init_Failure**: стан, коли браузер, запущений без SwiftShader-прапорців, не надає WebGL-контекст або процес GPU аварійно завершується під час запуску.
- **SwiftShader_Flags**: аргументи `--use-angle=swiftshader` і `--enable-unsafe-swiftshader`.
- **Xvfb_Mode**: запуск headed-браузера на приватному Xvfb-дисплеї з трансляцією screencast у Web_UI.
- **Headless_Fallback**: запуск браузера в режимі headless, коли Xvfb_Mode недоступний.
- **Node_Profile**: persistent-профіль браузера (`userDataDir`) окремого Node.
- **Pacing_Policy**: правила Orchestrator, що обмежують кількість і частоту реєстрацій у режимі `agent`.
- **Agent_Signup_Slot**: єдиний дозвіл Orchestrator на виконання дій Agent на сторінці реєстрації. Node утримує Agent_Signup_Slot від початку Registration_Attempt до переходу в `NEEDS_HUMAN`, у кінцевий стан Registration_Status або до зупинки користувачем.
- **Signup_Gap**: мінімальний інтервал між звільненням Agent_Signup_Slot одним Node і початком наступного Registration_Attempt.
- **Registration_Attempt**: один запуск дій Agent на стадії реєстрації Node у режимі `agent` у межах одного Run. Продовження після Hand_Off або Stop/Continue належить до того самого Registration_Attempt.
- **Attempt_Cap**: максимальна кількість Registration_Attempt на один сервіс за один Run.
- **Run**: один запуск підтвердженого плану від натискання «Confirm» до завершення або скасування.

## Requirements

### Requirement 1: Driving_Mode у Service_Catalog

**User Story:** As a користувач PickMyHandle, I want кожен сервіс мав типовий спосіб реєстрації, so that сервіси, які блокують агента, за замовчуванням проходили без нього.

#### Acceptance Criteria

1. THE Service_Catalog SHALL задавати для кожного Browser_Service рівно одне значення Default_Driving_Mode з множини `agent`, `assist`.
2. THE Service_Catalog SHALL позначати як Ban_Prone_Service кожен із сервісів `x`, `instagram`, `facebook`, `linkedin`, `reddit`, `tiktok`, які є в Service_Catalog, і задавати Default_Driving_Mode `assist` для кожного Ban_Prone_Service.
3. THE Service_Catalog SHALL містити для кожного Browser_Service рівно один Signup_Url: абсолютну адресу зі схемою `https`, непорожнім іменем хоста, без облікових даних (user:password@) у адресі, без пробілів і керівних символів, довжиною не більше 2048 символів.
4. WHERE сервіс має `capability: "manual-app"` або `capability: "api"`, THE Orchestrator SHALL обробляти цей сервіс без Driving_Mode так само, як до цієї функції, а Plan_Preview SHALL не показувати для нього вибір Driving_Mode.
5. IF у Service_Catalog є Browser_Service без Default_Driving_Mode, зі значенням Default_Driving_Mode поза множиною `agent`, `assist`, або без Signup_Url, що відповідає критерію 3, THEN перевірка цілісності Service_Catalog у тестах `@pmh/core` SHALL завершуватися помилкою, у якій названо ідентифікатор сервісу та поле, що порушує правило.

### Requirement 2: Вибір Driving_Mode у Plan_Preview

**User Story:** As a користувач, I want змінити спосіб реєстрації для окремого сервісу перед запуском, so that я сам вирішував, де агент веде сторінку, а де я.

#### Acceptance Criteria

1. WHEN Plan_Preview показує Browser_Service, THE Web_UI SHALL показувати для цього сервісу перемикач Driving_Mode рівно з двома варіантами (`agent`, `assist`), у якому початково обрано Default_Driving_Mode з Service_Catalog.
2. WHEN користувач змінює Driving_Mode сервісу в Plan_Preview до підтвердження плану, THE Web_UI SHALL застосовувати нове значення до всіх Node цього сервісу в плані й не змінювати Driving_Mode жодного іншого сервісу.
3. WHILE Run триває, THE Web_UI SHALL показувати перемикач Driving_Mode у Plan_Preview недоступним для змін; змінити Driving_Mode після підтвердження плану можна лише дією «Switch to assist mode» (Requirement 8).
4. WHEN користувач підтверджує план, THE Orchestrator SHALL записувати обраний Driving_Mode кожного Node у Session_Registry до початку виконання першого Node цього Run.
5. WHEN Orchestrator відновлює Node із Session_Registry після перезавантаження Web_UI чи перезапуску Agent, THE Orchestrator SHALL використовувати Driving_Mode, записаний у Session_Registry, навіть якщо Default_Driving_Mode сервісу в Service_Catalog відрізняється.
6. FOR ALL записів NodeSession з полем Driving_Mode, серіалізація Session_Registry, а потім десеріалізація SHALL давати запис з тим самим Driving_Mode і тими самими іншими полями (round-trip).
7. IF запис NodeSession не містить Driving_Mode (запис, створений до цієї функції) або містить значення поза множиною `agent`, `assist`, THEN THE Orchestrator SHALL використовувати Default_Driving_Mode сервісу з Service_Catalog, записувати це значення в Session_Registry і, якщо значення було недопустимим, записувати попередження в лог.

### Requirement 3: Відкриття Signup_Url у Default_Browser

**User Story:** As a користувач, I want реєструватися у своєму звичайному браузері, so that сервіс бачив звичайного користувача, а не автоматизований браузер.

#### Acceptance Criteria

1. WHEN користувач натискає «Open signup page» в Assist_Card, THE Agent SHALL протягом 2 секунд запускати Opener рівно один раз для Signup_Url сервісу цього Node; кожне наступне натискання SHALL запускати Opener ще раз.
2. WHILE Node перебуває в режимі `assist`, THE Agent SHALL виконувати всі дії для цього Node без запуску Playwright, без запуску браузера через Sandbox_Manager і без підключення через CDP до будь-якого браузера.
3. THE Agent SHALL приймати від Web_UI через Control_Channel команду «Open signup page» лише з ідентифікатором Node, брати Signup_Url з Service_Catalog для сервісу цього Node і передавати Opener лише цей Signup_Url одним аргументом процесу без інтерпретації командною оболонкою, так що символи `&`, `|`, `^`, `<`, `>`, `"` у Signup_Url не запускають жодної додаткової команди.
4. IF Signup_Url не відповідає правилам Requirement 1 критерію 3 (абсолютна адреса зі схемою `https`, непорожній хост, без облікових даних, без пробілів і керівних символів, до 2048 символів), THEN THE Agent SHALL не запускати Opener і надсилати Web_UI повідомлення про помилку з причиною відмови, а Registration_Status і Driving_Mode цього Node SHALL лишатися незмінними.
5. WHEN Agent запускає Opener для Node, THE Web_UI SHALL показувати в Assist_Card Signup_Url з Copy_Action і підказкою відкрити посилання вручну, якщо сторінка не відкрилася в Default_Browser, незалежно від коду завершення Opener.
6. IF Opener відсутній у системі, завершується з ненульовим кодом або не завершується протягом 10 секунд, THEN THE Web_UI SHALL показувати поруч із Signup_Url повідомлення про помилку Opener, кнопка «Open signup page» SHALL лишатися доступною для повторного натискання, а Registration_Status цього Node SHALL лишатися незмінним.

### Requirement 4: Prepared_Values в Assist_Card

**User Story:** As a користувач, I want бачити всі підготовлені значення для форми й копіювати їх одним кліком, so that я швидко заповнював форму без помилок.

#### Acceptance Criteria

1. WHEN Node переходить у стадію реєстрації в режимі `assist`, THE Web_UI SHALL протягом 2 секунд показувати Assist_Card з полями username, display name, email, bio, links і Generated_Password цього Node.
2. THE Web_UI SHALL показувати окремий Copy_Action поруч із username, display name, email, bio, Generated_Password і поруч із кожним посиланням у links окремо.
3. WHEN користувач натискає Copy_Action значення, THE Web_UI SHALL записувати в буфер обміну рівно це значення без пробільних символів (пробілів, табуляцій, переносів рядка) на початку й у кінці, зберігаючи всі символи всередині значення, і показувати біля цього поля підтвердження копіювання.
4. IF значення Prepared_Values для Node відсутнє, порожнє або складається лише з пробільних символів, THEN THE Web_UI SHALL показувати це поле як «not prepared» без Copy_Action.
5. IF запис у буфер обміну не вдається (браузер відмовив у доступі або буфер обміну недоступний), THEN THE Web_UI SHALL показувати біля цього поля повідомлення про помилку копіювання і показувати значення у вигляді, з якого користувач може виділити й скопіювати його вручну.
6. THE Web_UI SHALL показувати для кожного поля Prepared_Values (крім Generated_Password) те саме значення, яке режим `agent` вводив би у форму для того самого Node з тих самих даних онбордингу email і налаштування бренду.

### Requirement 5: Generated_Password в Assist_Card

**User Story:** As a користувач, I want отримати згенерований пароль лише на свій явний запит, so that пароль не з'являвся на екрані й у логах без потреби.

#### Acceptance Criteria

1. THE Web_UI SHALL показувати Generated_Password в Assist_Card прихованим, у вигляді маски з фіксованої кількості символів, що не залежить від довжини пароля, доки користувач не виконає Password_Reveal.
2. WHEN користувач виконує Password_Reveal, THE Web_UI SHALL показувати Generated_Password у відкритому вигляді, а WHEN користувач виконує дію приховування, THE Web_UI SHALL знову показувати маску.
3. WHEN користувач натискає Copy_Action для пароля, THE Web_UI SHALL записувати Generated_Password у буфер обміну незалежно від того, прихований пароль чи відкритий, і не змінювати стан Password_Reveal.
4. THE Agent SHALL передавати Generated_Password у Web_UI лише як відповідь на запит Password_Reveal або Copy_Action з ідентифікатором конкретного Node і лише Generated_Password цього Node.
5. THE Agent SHALL виключати Generated_Password з логів, debug-трасувань (`.pmh/debug`), повідомлень про помилки, широкомовних подій Control_Channel і Registry_Export.
6. IF Session_Registry не містить Generated_Password для Node, коли Node переходить у стадію реєстрації в режимі `assist`, THEN THE Agent SHALL згенерувати Generated_Password через `generatePassword` і записати його в Session_Registry до першої відповіді на запит Password_Reveal або Copy_Action; наступні запити для цього Node SHALL повертати той самий Generated_Password.
7. WHEN Node переходить із режиму `agent` у режим `assist`, THE Agent SHALL повертати на запит Password_Reveal або Copy_Action той самий Generated_Password, що збережений для цього Node у Session_Registry, без генерації нового.
8. WHEN Node переходить із режиму `agent` у режим `assist`, THE Web_UI SHALL зберігати стан Password_Reveal цього Node (прихований чи відкритий) таким, яким він був до переходу.
9. IF Agent не повертає Generated_Password на запит Password_Reveal або Copy_Action протягом 5 секунд або повертає помилку, THEN THE Web_UI SHALL лишати пароль прихованим, не змінювати буфер обміну і показувати повідомлення про помилку отримання пароля.

### Requirement 6: Assist_Checklist

**User Story:** As a користувач, I want бачити кроки реєстрації як чекліст, so that я знав, що вже зроблено і що лишилося.

#### Acceptance Criteria

1. THE Web_UI SHALL показувати в Assist_Card Assist_Checklist рівно з п'яти кроків у такому порядку: (1) відкрити сторінку реєстрації, (2) заповнити поля з Prepared_Values, (3) пройти CAPTCHA чи код підтвердження, (4) прийняти умови, (5) створити акаунт; початково жоден крок не позначено.
2. WHEN користувач позначає крок Assist_Checklist або знімає з нього позначку, THE Web_UI SHALL зберігати новий стан кроку для цього Node у Session_Registry незалежно від стану інших кроків і їхнього порядку.
3. WHEN Web_UI перезавантажується або Agent перезапускається, THE Web_UI SHALL відновлювати позначки Assist_Checklist кожного Node із Session_Registry.
4. THE Orchestrator SHALL не змінювати Registration_Status Node через позначки Assist_Checklist, а Web_UI SHALL лишати обидві Completion_Action доступними незалежно від кількості позначених кроків.
5. IF збереження позначки в Session_Registry не вдається, THEN THE Web_UI SHALL повертати крок до останнього збереженого стану й показувати повідомлення про помилку збереження.

### Requirement 7: Завершення реєстрації в режимі `assist`

**User Story:** As a користувач, I want сам повідомити, чи вдалася реєстрація, so that статус акаунта відповідав дійсності.

#### Acceptance Criteria

1. WHILE Node у режимі `assist` не має записаного в Session_Registry Completion_Action, THE Orchestrator SHALL тримати Registration_Status цього Node у стані `unverified`, зокрема замінюючи на `unverified` будь-який інший статус, отриманий із зовнішньої перевірки (наприклад, проби існування акаунта).
2. WHEN користувач виконує Completion_Action «I did it», THE Orchestrator SHALL встановлювати Registration_Status `done` з джерелом «user-confirmed» і записувати Completion_Action та Registration_Status цього Node у Session_Registry.
3. WHEN користувач виконує Completion_Action «Not possible», THE Orchestrator SHALL встановлювати Registration_Status `failed` з причиною, яку вказав користувач (від 1 до 500 символів після обрізання пробілів на початку й у кінці), або з причиною «user reported not possible», якщо поле причини порожнє чи містить лише пробіли, і записувати Completion_Action та Registration_Status цього Node у Session_Registry.
4. THE Orchestrator SHALL встановлювати Registration_Status `done` для Node у режимі `assist` лише після Completion_Action «I did it».
5. WHEN Registration_Status Node у режимі `assist` стає `done`, THE Orchestrator SHALL продовжувати стадії налаштування бренду, налаштування безпеки та звіту за тими самими правилами, що й для режиму `agent`.
6. WHEN Orchestrator виконує Node у режимі `assist`, THE Orchestrator SHALL продовжувати інші Node плану без очікування Completion_Action цього Node.
7. WHEN Completion_Action для Node записано в Session_Registry, THE Web_UI SHALL робити обидві кнопки Completion_Action цього Node недоступними й показувати записаний Registration_Status, у тому числі після перезавантаження Web_UI чи перезапуску Agent.
8. IF Agent не підтверджує запис Completion_Action через Control_Channel протягом 10 секунд або повідомляє про помилку запису в Session_Registry, THEN THE Web_UI SHALL показувати повідомлення про помилку збереження, залишати кнопки Completion_Action доступними, а Registration_Status Node SHALL лишатися `unverified`.

### Requirement 8: Пропозиція перейти в режим `assist`

**User Story:** As a користувач, I want одним кліком перейти на ручну реєстрацію, коли сервіс опирається агенту, so that я не втрачав акаунт через блокування.

#### Acceptance Criteria

1. WHEN Node у режимі `agent` переходить у `NEEDS_HUMAN` через Platform_Challenge, THE Web_UI SHALL показувати в картці цього Node дію «Switch to assist mode», доки Node не має Registration_Status `done`.
2. WHEN Orchestrator завершує Registration_Attempt Node у режимі `agent` через Rate_Limit_Signal або Platform_Refusal, THE Web_UI SHALL показувати в картці цього Node дію «Switch to assist mode», доки Node не має Registration_Status `done`.
3. WHEN користувач обирає «Switch to assist mode» для Node, THE Orchestrator SHALL зупиняти дії Agent на сторінці цього Node так, щоб після підтвердження перемикання Agent не виконав жодної дії Playwright на цій сторінці, і звільняти Agent_Signup_Slot, якщо цей Node його утримує.
4. WHEN користувач обирає «Switch to assist mode» для Node, THE Orchestrator SHALL записувати Driving_Mode `assist` у Session_Registry, зберігаючи для цього Node Generated_Password, лічильник Registration_Attempt і Node_Profile без змін.
5. WHEN Orchestrator записав Driving_Mode `assist` для Node у Session_Registry, THE Web_UI SHALL показувати Assist_Card цього Node замість станів `NEEDS_HUMAN`, черги чи Agent_Signup_Slot.
6. IF Agent виконав Consent_Step для Node (користувач підтвердив Consent_Gate, і Agent надіслав фінальну дію «Create account») до перемикання в режим `assist`, THEN THE Web_UI SHALL показувати в Assist_Card попередження, що акаунт може вже існувати, і пропонувати спершу спробувати вхід на сервіс.
7. WHEN Node перемикається в режим `assist`, THE Orchestrator SHALL встановлювати й зберігати Registration_Status `unverified` до Completion_Action.
8. IF запис Driving_Mode `assist` у Session_Registry завершується помилкою, THEN THE Orchestrator SHALL залишати Node у режимі `agent` у стані, у якому він був до перемикання, а THE Web_UI SHALL показувати повідомлення про помилку перемикання та залишати дію «Switch to assist mode» доступною.

### Requirement 9: Вибір браузера для режиму `agent`

**User Story:** As a користувач, I want агент використовував встановлений Chrome, so that браузер був звичайним, а не тестовою збіркою.

#### Acceptance Criteria

1. IF змінна середовища `AGENT_BROWSER_PATH` задана непорожнім значенням і вказує на наявний файл, який поточний користувач ОС має право виконувати, THEN THE Sandbox_Manager SHALL запускати браузер із цього шляху.
2. IF `AGENT_BROWSER_PATH` не задано або задано порожнім рядком, THEN THE Sandbox_Manager SHALL запускати перший наявний виконуваний System_Chrome зі списку Known_Browser_Paths для поточної ОС у фіксованому порядку цього списку.
3. IF `AGENT_BROWSER_PATH` не задано або відхилено і жоден шлях Known_Browser_Paths поточної ОС не вказує на наявний виконуваний файл, THEN THE Sandbox_Manager SHALL запускати Bundled_Chromium.
4. IF `AGENT_BROWSER_PATH` задано, але файл за цим шляхом не існує або не є виконуваним для поточного користувача ОС, THEN THE Sandbox_Manager SHALL записувати в лог попередження з цим шляхом і причиною відхилення та переходити до Known_Browser_Paths.
5. WHEN Sandbox_Manager запустив браузер для Node, THE Web_UI SHALL показувати в картці цього Node тип браузера (System_Chrome або Bundled_Chromium) і абсолютний шлях виконуваного файлу, доки браузер цього Node працює.
6. THE Sandbox_Manager SHALL запускати System_Chrome і Bundled_Chromium з однаковим набором аргументів запуску й налаштувань контексту, що відрізняється лише шляхом виконуваного файлу, і без жодного Evasion_Measure.
7. IF запуск обраного System_Chrome завершується помилкою, а запуск Bundled_Chromium також завершується помилкою або Bundled_Chromium не встановлено, THEN THE Orchestrator SHALL переводити Node у `NEEDS_HUMAN` з причиною простою мовою, а THE Web_UI SHALL показувати для цього Node дію «Switch to assist mode».

### Requirement 10: GPU і SwiftShader_Flags

**User Story:** As a користувач, I want браузер використовував справжній GPU, коли він є, so that агент не нав'язував програмний рендеринг без потреби.

#### Acceptance Criteria

1. WHEN Sandbox_Manager запускає браузер для Node, THE Sandbox_Manager SHALL спершу запускати браузер без SwiftShader_Flags.
2. IF протягом 15 секунд після запуску без SwiftShader_Flags виникає GPU_Init_Failure, THEN THE Sandbox_Manager SHALL закривати цей браузер і один раз перезапускати браузер для цього Node із SwiftShader_Flags і тим самим Node_Profile.
3. WHILE браузер Node працює із SwiftShader_Flags, THE Web_UI SHALL показувати в картці цього Node позначку «software rendering».
4. IF після перезапуску із SwiftShader_Flags знову виникає GPU_Init_Failure або запуск завершується помилкою, THEN THE Orchestrator SHALL не робити подальших спроб запуску браузера для цього Node, переводити Node у `NEEDS_HUMAN` з причиною простою мовою, а THE Web_UI SHALL показувати для цього Node дію «Switch to assist mode».
5. THE Sandbox_Manager SHALL додавати при перезапуску лише SwiftShader_Flags і SHALL NOT змінювати значення WebGL vendor чи renderer, які повідомляє браузер.

### Requirement 11: Пріоритет headed-режиму

**User Story:** As a користувач, I want агент працював у видимому headed-браузері, so that я бачив його дії, а headless використовувався лише як крайній варіант.

#### Acceptance Criteria

1. WHEN Sandbox_Manager запускає браузер для Node, THE Sandbox_Manager SHALL обирати Xvfb_Mode, якщо виконуваний файл Xvfb наявний у системі й приватний Xvfb-дисплей запускається протягом 10 секунд.
2. IF виконуваний файл Xvfb відсутній, Xvfb-дисплей не запустився протягом 10 секунд або запуск браузера в Xvfb_Mode завершився помилкою, THEN THE Sandbox_Manager SHALL запускати Headless_Fallback з тими самими аргументами запуску й налаштуваннями контексту, без підміни userAgent і без жодного Evasion_Measure.
3. WHILE браузер Node працює в Headless_Fallback, THE Web_UI SHALL показувати в картці цього Node позначку «headless fallback» з однією з причин: «Xvfb not installed», «Xvfb failed to start» або «browser failed to start in Xvfb».
4. WHILE браузер Node працює в Headless_Fallback і Node не має Registration_Status `done`, THE Web_UI SHALL показувати для цього Node дію «Switch to assist mode».
5. IF запуск Headless_Fallback також завершується помилкою, THEN THE Orchestrator SHALL переводити Node у `NEEDS_HUMAN` з причиною простою мовою без подальших автоматичних спроб запуску браузера для цього Node, а THE Web_UI SHALL показувати для цього Node дію «Switch to assist mode».

### Requirement 12: Стабільний Node_Profile

**User Story:** As a користувач, I want кожен вузол мав один сталий профіль браузера, so that сервіс бачив ту саму сесію між перезапусками.

#### Acceptance Criteria

1. THE Sandbox_Manager SHALL зіставляти кожному Node рівно один Node_Profile, шлях якого визначається лише ідентифікатором сервісу та хендлом Node і не залежить від Run, часу запуску чи порядку Node у плані.
2. WHEN Sandbox_Manager повторно запускає браузер для того самого Node (після перезапуску із SwiftShader_Flags, переходу в Headless_Fallback, Hand_Off, Stop/Continue або перезапуску Agent), THE Sandbox_Manager SHALL використовувати той самий Node_Profile без видалення чи очищення його вмісту.
3. FOR ALL пар Node з різними парами (сервіс, хендл), THE Sandbox_Manager SHALL зіставляти різні Node_Profile.
4. THE Sandbox_Manager SHALL розміщувати кожен Node_Profile всередині кореневого каталогу профілів Agent для будь-якого значення хендлу, включно з хендлами, що містять `/`, `\` або `..`.
5. IF Node_Profile Node вже використовує інший запущений процес браузера, THEN THE Sandbox_Manager SHALL не запускати другий браузер і не створювати новий Node_Profile для цього Node, а THE Orchestrator SHALL переводити Node у `NEEDS_HUMAN` з причиною, що профіль зайнятий.

### Requirement 13: Видимі сигнали автоматизації

**User Story:** As a відповідальний за продукт, I want режим `agent` залишав сигнали автоматизації видимими, so that продукт не обходив виявлення ботів.

#### Acceptance Criteria

1. WHEN Sandbox_Manager запускає браузер для Node у режимі `agent`, THE Sandbox_Manager SHALL передавати браузеру стандартні аргументи Playwright за замовчуванням, включно з `--enable-automation`, без параметра `ignoreDefaultArgs` і без аргументу `--disable-blink-features=AutomationControlled`, незалежно від того, чи це Xvfb_Mode чи Headless_Fallback, System_Chrome чи Bundled_Chromium.
2. WHEN Sandbox_Manager створює контекст браузера для Node у режимі `agent`, THE Sandbox_Manager SHALL не задавати параметр `userAgent`, щоб значення `navigator.userAgent` на сторінці збігалося із заголовком User-Agent мережевих запитів цього браузера.
3. WHEN сторінка Node у режимі `agent` завантажена, THE Agent SHALL залишати `navigator.webdriver` зі значенням `true` і не додавати init-скриптів, що змінюють `navigator`, WebGL чи інші властивості fingerprint.
4. THE Agent SHALL виконувати кожну затримку Pacing_Policy і кожну паузу між діями на сторінці у режимі `agent` з тривалістю, що визначається лише конфігурацією, без випадкової складової і без імітації людського темпу введення чи траєкторій миші.
5. WHEN Sandbox_Manager запускає браузер для Node у режимі `agent`, THE Sandbox_Manager SHALL не задавати параметр `proxy`, і THE Agent SHALL не змінювати мережеве підключення чи IP-адресу користувача протягом Run.
6. IF на сторінці Node у режимі `agent` з'являється CAPTCHA чи інший Platform_Challenge, THEN THE Agent SHALL не передавати його жодному автоматичному розв'язувачу і SHALL переводити Node у Hand_Off.

### Requirement 14: Один Agent_Signup_Slot

**User Story:** As a користувач, I want агент реєстрував не більше одного акаунта одночасно, so that сервіси не бачили сплеску автоматизованих реєстрацій.

#### Acceptance Criteria

1. THE Orchestrator SHALL видавати Agent_Signup_Slot не більше ніж одному Node одночасно протягом усього Run, у тому числі після перезапуску Agent.
2. WHILE Agent_Signup_Slot утримує один Node, THE Orchestrator SHALL тримати в черзі кожен інший Node у режимі `agent`, що дійшов до стадії реєстрації, без виконання дій Agent на його сторінці реєстрації.
3. WHEN Node звільняє Agent_Signup_Slot (перехід у `NEEDS_HUMAN`, кінцевий Registration_Status, «Switch to assist mode», зупинка користувачем або помилка Registration_Attempt), THE Orchestrator SHALL видавати Agent_Signup_Slot першому Node черги в порядку плану після завершення Signup_Gap.
4. WHEN користувач продовжує Node після Hand_Off або Stop/Continue, THE Orchestrator SHALL ставити цей Node у чергу за Agent_Signup_Slot за тими самими правилами, що й інші Node, і продовжувати той самий Registration_Attempt після отримання Agent_Signup_Slot.
5. WHILE Node у режимі `agent` чекає в черзі, THE Web_UI SHALL показувати для нього стан «queued», сервіс Node, що утримує Agent_Signup_Slot (якщо такий є), і цілу кількість секунд, що лишилася до кінця Signup_Gap, з оновленням не рідше ніж раз на 1 секунду.
6. WHEN користувач скасовує Run, THE Orchestrator SHALL звільняти Agent_Signup_Slot і прибирати всі Node з черги без запуску нових Registration_Attempt.
7. THE Orchestrator SHALL виконувати Node у режимі `assist` поза Agent_Signup_Slot, і такий Node SHALL не займати місце в черзі.
8. WHILE Node перебуває в режимі `assist`, THE Web_UI SHALL показувати для цього Node лише стан Assist_Card і Registration_Status, без станів черги чи Agent_Signup_Slot.

### Requirement 15: Signup_Gap

**User Story:** As a користувач, I want задати мінімальний інтервал між реєстраціями агента, so that навантаження на сервіси було помірним.

#### Acceptance Criteria

1. WHEN Run починається, THE Orchestrator SHALL один раз читати Signup_Gap у секундах зі змінної середовища `PMH_AGENT_SIGNUP_GAP_SECONDS` і використовувати 60 секунд, якщо змінну не задано; зміни змінної під час Run SHALL не впливати на цей Run.
2. IF значення `PMH_AGENT_SIGNUP_GAP_SECONDS` не є десятковим цілим числом від 0 до 3600 включно, THEN THE Orchestrator SHALL використовувати 60 секунд і записувати в лог попередження з отриманим значенням і використаним значенням 60.
3. WHEN Node звільняє Agent_Signup_Slot і черга не порожня, THE Orchestrator SHALL починати наступний Registration_Attempt не раніше ніж через Signup_Gap секунд і не пізніше ніж через Signup_Gap + 2 секунди від моменту звільнення.
4. WHEN Orchestrator видає Agent_Signup_Slot першому Node у Run, THE Orchestrator SHALL починати Registration_Attempt без очікування Signup_Gap.
5. WHERE Signup_Gap дорівнює 0, THE Orchestrator SHALL видавати Agent_Signup_Slot наступному Node черги одразу після звільнення, зберігаючи обмеження одного Agent_Signup_Slot.

### Requirement 16: Без автоматичних повторів

**User Story:** As a користувач, I want агент не повторював реєстрацію сам після відмови сервісу, so that сервіс не сприймав повтори як атаку.

#### Acceptance Criteria

1. IF Node у режимі `agent` отримує Platform_Refusal або Rate_Limit_Signal, THEN THE Orchestrator SHALL завершувати поточний Registration_Attempt без повторного надсилання форми і без автоматичного запуску нового Registration_Attempt для цього сервісу в межах Run.
2. IF Node у режимі `agent` отримує Platform_Challenge, THEN THE Orchestrator SHALL переводити Node у Hand_Off без завершення поточного Registration_Attempt і без автоматичного запуску нового Registration_Attempt.
3. IF Registration_Attempt Node у режимі `agent` завершується помилкою (помилка завантаження сторінки, тайм-аут дії, аварійне завершення браузера), THEN THE Orchestrator SHALL завершувати Registration_Attempt без автоматичного повтору і показувати у Web_UI для Node причину помилки та дію повтору за правилами критерію 5.
4. WHEN Node у режимі `agent` отримує Rate_Limit_Signal, THE Orchestrator SHALL записувати Registration_Status `unverified` з причиною і часом backoff, як визначено в `agent-compliance-alignment`; час backoff SHALL бути невід'ємним цілим числом секунд, і значення 0 є допустимим.
5. WHEN користувач явно запускає повтор для Node після завершення backoff, THE Orchestrator SHALL запускати новий Registration_Attempt за умови, що Attempt_Cap для сервісу не вичерпано.
6. IF користувач запускає повтор для Node до завершення backoff, THEN THE Orchestrator SHALL відхиляти запуск без нового Registration_Attempt, і THE Web_UI SHALL показувати цілу кількість секунд до завершення backoff.
7. WHEN користувач виконує «I did it» після Hand_Off, викликаного Platform_Challenge, THE Orchestrator SHALL продовжувати той самий Registration_Attempt без збільшення лічильника Registration_Attempt.

### Requirement 17: Attempt_Cap

**User Story:** As a користувач, I want обмежити кількість спроб агента на сервіс за запуск, so that обсяг реєстрацій лишався малим.

#### Acceptance Criteria

1. WHEN Run починається, THE Orchestrator SHALL один раз читати Attempt_Cap зі змінної середовища `PMH_AGENT_MAX_ATTEMPTS_PER_SERVICE` і використовувати 1, якщо змінну не задано; зміни змінної під час Run SHALL не впливати на цей Run.
2. IF значення `PMH_AGENT_MAX_ATTEMPTS_PER_SERVICE` не є десятковим цілим числом від 1 до 10 включно, THEN THE Orchestrator SHALL використовувати 1 і записувати в лог попередження з отриманим значенням і використаним значенням 1.
3. WHEN Orchestrator починає новий Registration_Attempt для Node, THE Orchestrator SHALL збільшувати лічильник Registration_Attempt цього Node на 1; продовження після Hand_Off або Stop/Continue SHALL не збільшувати лічильник.
4. FOR ALL послідовностей подій Run, сума лічильників Registration_Attempt усіх Node одного сервісу SHALL не перевищувати Attempt_Cap.
5. IF сума лічильників Registration_Attempt сервісу дорівнює Attempt_Cap, THEN THE Orchestrator SHALL відхиляти кожен запит на новий Registration_Attempt для Node цього сервісу, отриманий через Control_Channel, без дій Agent на сторінці реєстрації.
6. WHEN сума лічильників Registration_Attempt сервісу досягає Attempt_Cap і Node цього сервісу не має Registration_Status `done`, THE Web_UI SHALL робити повтор у режимі `agent` недоступним для цього Node і пропонувати «Switch to assist mode».
7. THE Orchestrator SHALL записувати лічильник Registration_Attempt кожного Node у Session_Registry до початку дій Agent у цьому Registration_Attempt, щоб перезапуск Agent не обнуляв лічильник у межах Run; новий Run SHALL починати лічильники з 0.

### Requirement 18: Збереження поведінки `agent-compliance-alignment`

**User Story:** As a відповідальний за продукт, I want нова функція не порушила вже виправлену поведінку, so that гарантії документації лишалися в силі.

#### Acceptance Criteria

1. WHEN на сторінці Node у режимі `agent` з'являється видимий Platform_Challenge, THE Orchestrator SHALL переводити Node у `NEEDS_HUMAN` з причиною, що називає сервіс і тип Platform_Challenge (bot-check, CAPTCHA, «unusual activity» / «suspicious activity», блокування чи призупинення акаунта).
2. WHEN Node у режимі `agent` доходить до Consent_Step, THE Orchestrator SHALL зупинятися на Consent_Gate без натискання елементів Consent_Step, доки користувач явно не підтвердить цей крок для цього Node.
3. THE Agent SHALL дотримуватися Secrets_Rule в режимах `agent` і `assist`; у режимі `assist` THE Agent SHALL передавати Generated_Password у Web_UI лише за правилами Requirement 5.
4. THE Agent SHALL повертати для перевірки доступності рівно один із чотирьох станів (`available`, `taken`, `invalid`, `unverified`) незалежно від Driving_Mode.
5. WHEN Node проходить Hand_Off, перемикання Driving_Mode або перезапуск, THE Orchestrator SHALL записувати в Session_Registry Driving_Mode, Registration_Status, лічильник Registration_Attempt і позначки Assist_Checklist цього Node до того, як Web_UI отримає подію про зміну стану.
6. THE Registry_Export SHALL містити Driving_Mode і Registration_Status кожного акаунта та SHALL виключати Generated_Password, OTP/2FA-коди і платіжні дані.
7. FOR ALL реєстрів без секретів, експорт, а потім імпорт Registry_Export SHALL давати реєстр з тими самими сервісами, хендлами, URL, логінами, статусами та Driving_Mode (round-trip).
8. IF запис імпортованого Registry_Export не містить Driving_Mode (експорт, створений до цієї функції), THEN THE Agent SHALL імпортувати запис з Default_Driving_Mode сервісу з Service_Catalog без помилки імпорту.
