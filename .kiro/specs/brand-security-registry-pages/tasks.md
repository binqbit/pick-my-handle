# Implementation Plan: Сторінки Brand, Security і Registry

## Overview

План реалізує функціональність Brand (автоматизація агентом), Security (ручний чекліст) і доповнення Registry (три статуси). Мова реалізації — TypeScript. Порядок: спочатку чиста логіка `@pmh/core` і типи протоколу, потім агент (`runBrandSetup`, `upload`, маршрутизація), потім веб-стан (контексти), аватар, сторінка Brand, сторінка Security, зміни Registry, видалення застарілого `PlaceholderPages.test.tsx`, і наскрізні/інтеграційні тести наприкінці.

## Task Dependency Graph

```mermaid
graph TD
    T1[1. Типи та протокол core] --> T2[2. Checkpoint core]
    T2 --> T3[3. Агент: протокол і маршрутизація]
    T3 --> T4[4. Агент: runBrandSetup]
    T4 --> T5[5. Checkpoint agent]
    T5 --> T6[6. Веб-стан: контексти]
    T6 --> T7[7. Аватар]
    T7 --> T8[8. Checkpoint веб-стан/аватар]
    T8 --> T9[9. Сторінка Brand]
    T8 --> T10[10. Сторінка Security]
    T9 --> T11[11. Checkpoint Brand/Security]
    T10 --> T11
    T11 --> T12[12. Зміни Registry]
    T12 --> T13[13. Видалення PlaceholderPages.test.tsx]
    T13 --> T14[14. Фінальний checkpoint]
```

```json
{
  "waves": [
    { "wave": 1, "tasks": ["1"] },
    { "wave": 2, "tasks": ["2"] },
    { "wave": 3, "tasks": ["3"] },
    { "wave": 4, "tasks": ["4"] },
    { "wave": 5, "tasks": ["5"] },
    { "wave": 6, "tasks": ["6"] },
    { "wave": 7, "tasks": ["7"] },
    { "wave": 8, "tasks": ["8"] },
    { "wave": 9, "tasks": ["9", "10"] },
    { "wave": 10, "tasks": ["11"] },
    { "wave": 11, "tasks": ["12"] },
    { "wave": 12, "tasks": ["13"] },
    { "wave": 13, "tasks": ["14"] }
  ]
}
```

## Tasks

- [x] 1. Типи та протокол у `@pmh/core`
  - [x] 1.1 Додати типи бренду в `packages/core/src/types.ts` або новий `packages/core/src/brand.ts`
    - Визначити `AvatarMime`, `BrandAvatar`, `BrandSetupInput`, константи `BRAND_DESCRIPTION_MAX`, `BRAND_LINKS_MAX`, `BRAND_LINK_MAX_LENGTH`, `AVATAR_MAX_BYTES`, `AVATAR_MIME_TYPES`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.5, 3.6_
  - [x] 1.2 Реалізувати `validateBrandInput`, `normalizeLinks`, `isAllowedLink`, `base64DecodedSize` у `packages/core/src/brand.ts`
    - Правила довжини опису, кількості й довжини посилань, дозволених схем, відсутності `user:pass@`, дедуплікації з нормалізацією регістру хоста
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x]* 1.3 Написати property-тести для валідації бренду
    - **Property 1: Опис поза межами довжини завжди дає проблему валідації** — **Validates: Requirements 2.1**
    - **Property 2: Перевищення кількості посилань завжди дає проблему валідації** — **Validates: Requirements 2.2**
    - **Property 3: `isAllowedLink` відхиляє недозволені схеми, облікові дані в URL та надто довгі посилання** — **Validates: Requirements 2.3, 2.4, 2.5**
    - **Property 4: Валідний ввід бренду не має проблем** — **Validates: Requirements 2.6**
    - **Property 5: `normalizeLinks` ідемпотентна, прибирає дублікати й зберігає порядок** — **Validates: Requirements 2.7**
  - [x] 1.4 Реалізувати `brandApplied` у `packages/core/src/brand.ts`
    - Перевірка видимого тексту на перші 40 символів опису (нормалізація пробілів, без урахування регістру) і хости всіх посилань
    - _Requirements: 7.2_
  - [x]* 1.5 Написати property-тест для `brandApplied`
    - **Property 17: `brandApplied` істинна тоді й лише тоді, коли текст містить опис і всі хости** — **Validates: Requirements 7.2**
  - [x] 1.6 Додати варіант `startBrandSetup` у `UiToAgent` та мапінг статусу вузла в `packages/core/src/types.ts` / `packages/core/src/status.ts`
    - Поля `handle`, `brand: BrandSetupInput`, `viewKeys: ServiceId[]`
    - Функція мапінгу `PipelineNodeView.status -> StatusValue` для `registration` (таблиця з design.md)
    - _Requirements: 13.1, 11.3_
  - [x]* 1.7 Написати property-тест для мапінгу статусу вузла
    - **Property 25: Мапінг статусу вузла конвеєра на `registration` відповідає таблиці** — **Validates: Requirements 11.3**

- [x] 2. Checkpoint — переконатися, що всі тести `packages/core` проходять
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Агент: протокол, маршрутизація та обмеження дій
  - [x] 3.1 Додати дію `upload` у `FormActionCmd` (`apps/agent/src/sandbox/types.ts`) та підтримку в `apps/agent/src/sandbox/browserSandbox.ts`
    - `{ kind: 'upload'; ref: string; file: 'avatar' }`; запис аватара у тимчасовий файл у `dataDir`, викликати `setInputFiles`, видалити файл одразу після дії незалежно від результату
    - _Requirements: 6.3, 13.3_
  - [x]* 3.2 Написати property-тест для очищення тимчасового файлу аватара
    - **Property 15: Тимчасовий файл аватара видаляється після дії `upload`** — **Validates: Requirements 6.3**
  - [x] 3.3 Створити `apps/agent/src/pipeline/brandSettings.ts`
    - Експортувати `BRAND_SETTINGS_URLS: Readonly<Record<ServiceId, string>>` і функцію вибору URL (таблиця або `lastKnownUrl`)
    - _Requirements: 13.4_
  - [x]* 3.4 Написати property-тест для вибору URL налаштувань бренду
    - **Property 28: Вибір URL налаштувань бренду** — **Validates: Requirements 13.4**
  - [x] 3.5 Розширити `extra.goal` у `apps/agent/src/pipeline/decision/pipeline.ts` на `'brand'`
    - Додати побудову фактів (`bio`, `links`, `displayName`, `avatar: 'attached' | 'none'`) без байтів зображення; доповнити `PLANNER_SYSTEM_PROMPT` забороною змінювати пароль, e-mail, телефон, 2FA, налаштування безпеки та видаляти акаунт для `goal = brand`
    - _Requirements: 6.1, 6.2, 6.4_
  - [x]* 3.6 Написати property-тест побудови фактів бренду
    - **Property 16: Факти промпту ніколи не містять байтів аватара** — **Validates: Requirements 6.4**
  - [x]* 3.7 Доповнити статичний compliance-тест (`apps/agent/src/compliance.static.test.ts`)
    - Перевірити присутність заборонених формулювань у промпті для `goal = brand`
    - _Requirements: 6.1, 6.2_

- [x] 4. Агент: `runBrandSetup` в оркестраторі
  - [x] 4.1 Реалізувати `PipelineOrchestrator.runBrandSetup(handle, prep, brand, viewKeys)` у `apps/agent/src/pipeline/orchestrator.ts`
    - Валідація вводу перед стартом (`error`, без відкриття sandbox при проблемах); послідовна обробка `viewKeys`; пропуск ключів без вузла або без `registration = done` без надсилання статусу; `status(inProgress)` на старті акаунта; відкриття sandbox з workspace-профілем вузла та `BRAND_SETTINGS_URLS`/`lastKnownUrl`
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 4.6, 4.8, 13.5_
  - [x]* 4.2 Написати property-тест невалідного вводу
    - **Property 11: Невалідний ввід ніколи не відкриває sandbox** — **Validates: Requirements 4.3**
  - [x]* 4.3 Написати property-тест послідовної обробки та пропуску вузлів
    - **Property 12: Обробка акаунтів послідовна, пропускає невідомі та неготові вузли, зберігає фінальні статуси необроблених** — **Validates: Requirements 4.4, 4.5, 13.5**
  - [x] 4.4 Реалізувати перевірку авторизації сесії та очікування `userCompleted`/`abort`
    - При неавторизованій сесії — `needsHuman(credentials)` і статус `needsHuman`, без введення паролю; повторна перевірка авторизації після `userCompleted` для `brand:<viewKey>`
    - _Requirements: 5.1, 5.2, 5.3, 5.4_
  - [x]* 4.5 Написати property-тест неавторизованої сесії
    - **Property 14: Неавторизована сесія завжди призводить до `needsHuman (credentials)` без введення секретів** — **Validates: Requirements 5.1**
  - [x] 4.6 Реалізувати обробку відсутності file-input при завантаженні аватара
    - `needsHuman(consent)` з інструкцією завантажити аватар вручну, продовження після `userCompleted`
    - _Requirements: 5.5_
  - [x] 4.7 Реалізувати завершення прогону: перезавантаження сторінки, виклик `brandApplied`, визначення фінального статусу
    - `done` лише коли `brandApplied = true`; `failed` коли `false` або `rateLimited`; статуси `registration`/`securitySetup` не змінюються
    - _Requirements: 7.1, 7.3, 7.4, 7.5, 7.6, 7.7_
  - [x]* 4.8 Написати property-тест відповідності статусу результату перевірки
    - **Property 18: Статус `brandSetup` акаунта точно відображає результат перевірки** — **Validates: Requirements 7.3, 7.4, 7.6**
  - [x] 4.9 Додати маршрутизацію `brand:`-префіксних `taskId` у `apps/agent/src/server.ts`
    - `userCompleted`/`abort`/`error` з `taskId`, що починається на `brand:`, передаються в обробник Brand-прогону, а не в обробник реєстрації
    - _Requirements: 4.7_
  - [x]* 4.10 Написати property-тест маршрутизації за префіксом `taskId`
    - **Property 13: Маршрутизація за префіксом `taskId`** — **Validates: Requirements 4.7**
  - [x]* 4.11 Написати інтеграційний тест WebSocket-потоку `startBrandSetup`
    - Перевірити, що повідомлення доходить до оркестратора, а `userCompleted` з `brand:` не потрапляє у старий обробник реєстрації
    - _Requirements: 4.1, 4.7_

- [x] 5. Checkpoint — переконатися, що всі тести `apps/agent` проходять
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Веб-стан: контексти
  - [x] 6.1 Створити `apps/web/src/state/BrandDraftContext.tsx`
    - Інтерфейс `BrandDraft` (`displayName`, `description`, `links`, `avatar`, `avatarAccepted`); зберігання в localStorage `pmh.brand.v1`; дія зміни аватара завжди скидає `avatarAccepted`; обробка недоступного localStorage без винятків
    - _Requirements: 3.7, 9.1, 9.4, 9.6_
  - [x]* 6.2 Написати property-тест round-trip серіалізації `BrandDraft`
    - **Property 20: Round-trip серіалізації `BrandDraft`** — **Validates: Requirements 9.2, 9.3**
  - [x]* 6.3 Написати property-тест скидання схвалення аватара
    - **Property 9: Зміна аватара завжди скидає схвалення** — **Validates: Requirements 3.7**
  - [x] 6.4 Створити `apps/web/src/state/AccountStatusContext.tsx`
    - `AccountStatusMap`, чистий редʼюсер `applyStatusEvent` (оновлює лише `[service][brandSetup]`), `accountStatuses(node, agentMap, security)` для трьох незалежних статусів
    - _Requirements: 8.2, 8.3, 11.4_
  - [x]* 6.5 Написати property-тест незалежності статусів у редʼюсері
    - **Property 19: `applyStatusEvent` змінює лише вказаний вид статусу вказаного акаунта** — **Validates: Requirements 8.2, 8.3**
  - [x]* 6.6 Написати property-тест незалежності трьох статусів акаунта
    - **Property 26: Три статуси акаунта обчислюються незалежно** — **Validates: Requirements 11.4**
  - [x] 6.7 Створити `apps/web/src/state/SecurityChecklistContext.tsx`
    - `SecurityChecklistState`, збереження в localStorage `pmh.security.v1`
    - _Requirements: 10.4_
  - [x]* 6.8 Написати property-тест round-trip серіалізації чекліста Security
    - **Property 21: Round-trip серіалізації чекліста Security** — **Validates: Requirements 10.4**
  - [x] 6.9 Додати очищення всіх трьох сховищ у `LaunchContext.reset()` (`apps/web/src/state/LaunchContext.tsx`)
    - _Requirements: 9.5_
  - [x]* 6.10 Написати unit-тест `LaunchContext.reset()` для Brand/Security/AccountStatus
    - _Requirements: 9.5_
  - [x] 6.11 Реалізувати функцію побудови повідомлення `startBrandSetup` з чернетки (включення `avatar` лише коли `avatarAccepted`)
    - _Requirements: 4.2_
  - [x]* 6.12 Написати property-тест включення аватара в повідомлення
    - **Property 10: Повідомлення `startBrandSetup` включає аватар лише після схвалення** — **Validates: Requirements 4.2**

- [x] 7. Аватар
  - [x] 7.1 Створити `apps/web/src/stages/brand/avatar.ts`
    - `AvatarSpec`, `generateAvatarSpec` (детермінована, `hue ∈ [0, 360)`, `initials` 1-2 символи), `avatarSvg` (валідний `viewBox`, без `<script>`), `rasterizeAvatar` (canvas → PNG base64), `validateAvatarFile` (тип і розмір)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x]* 7.2 Написати property-тест детермінованості та діапазонів `generateAvatarSpec`
    - **Property 6: `generateAvatarSpec` детермінована й у межах діапазонів** — **Validates: Requirements 3.2, 3.3**
  - [x]* 7.3 Написати property-тест безпечності `avatarSvg`
    - **Property 7: `avatarSvg` завжди повертає безпечний SVG з `viewBox`** — **Validates: Requirements 3.4**
  - [x]* 7.4 Написати property-тест `validateAvatarFile`
    - **Property 8: `validateAvatarFile` відхиляє недозволений тип і завеликий розмір** — **Validates: Requirements 3.5, 3.6**
  - [x]* 7.5 Написати unit-тест генерації прев'ю без мережевих звернень та звільнення object URL при заміні
    - _Requirements: 3.1, 3.9_

- [x] 8. Checkpoint — переконатися, що всі тести веб-стану й аватара проходять
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Сторінка Brand
  - [x] 9.1 Реалізувати `apps/web/src/pages/BrandPage.tsx`: стан `locked`
    - `StageEmpty variant="locked"` з кнопкою переходу до `/launch`, коли немає жодного вузла `done`
    - _Requirements: 1.1_
  - [x] 9.2 Реалізувати форму бренду та список акаунтів
    - Поля ім'я/опис (з лічильником)/посилання, вибір акаунтів чекбоксами; показ повідомлень валідації біля полів і вимкнення кнопки запуску при проблемах
    - _Requirements: 1.2, 2.8, 14.3_
  - [x] 9.3 Реалізувати блок аватара на сторінці Brand
    - Перемикач «Згенерувати / Завантажити», кнопка «Інший варіант», прев'ю через `avatarSvg`, чекбокс схвалення; кнопка запуску неактивна, поки аватар не схвалений і не обрано «Без аватара»
    - _Requirements: 3.8_
  - [x] 9.4 Реалізувати стан офлайн-агента
    - Попередження і вимкнена кнопка запуску при `useAgent().status !== 'online'`, форма лишається редагованою
    - _Requirements: 1.3, 1.4_
  - [x] 9.5 Реалізувати відправку `startBrandSetup` і підписку на статуси прогону
    - Відправка повідомлення з `handle`, `brand`, `viewKeys`; картки акаунтів зі статусом `brandSetup` і `currentAction`; кнопки «Готово» (`userCompleted`) і «Зупинити» (`abort`) для `needsHuman`; дозвіл повторного запуску для акаунтів `failed`
    - _Requirements: 4.1, 5.6, 5.7, 7.7, 8.1_
  - [x] 9.6 Реалізувати відновлення після перезавантаження
    - Відновлення `BrandDraft` і статусів з localStorage, відправка `pipelineSync`, без автоматичного продовження незавершеного прогону
    - _Requirements: 8.4, 8.5_
  - [x]* 9.7 Написати тести `BrandPage.test.tsx`
    - Стани: locked, форма з валідними/невалідними даними, блок аватара (схвалення/скидання), офлайн-агент, відправка `startBrandSetup` із фейковим `AgentProvider`, оновлення карток за подіями `status`, повторний запуск після `failed`, доступність підписів полів
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.8, 3.8, 4.1, 5.6, 5.7, 7.7, 8.1, 8.5, 14.3_

- [x] 10. Сторінка Security
  - [x] 10.1 Створити `apps/web/src/stages/security/guidance.ts`
    - `SecurityItemId`, `SecurityItem`, `SecurityGuidance`, `guidanceFor(viewKey, kind)` для email/реєстратора/відомих сервісів/загального випадку
    - _Requirements: 10.2, 10.7_
  - [x] 10.2 Реалізувати `deriveSecurityStatus` у `apps/web/src/stages/security/guidance.ts`
    - `notStarted`/`inProgress`/`done` за правилом обов'язкових пунктів; `source = manual`
    - _Requirements: 10.8, 10.9, 10.10, 10.11_
  - [x]* 10.3 Написати property-тест коректності `deriveSecurityStatus`
    - **Property 23: `deriveSecurityStatus` коректно визначає значення статусу за правилом «тоді й лише тоді»** — **Validates: Requirements 10.8, 10.9, 10.10, 10.11**
  - [x]* 10.4 Написати property-тест монотонності `deriveSecurityStatus`
    - **Property 24: `deriveSecurityStatus` монотонна відносно доданих позначок** — **Validates: Requirements 10.12**
  - [x] 10.5 Реалізувати `apps/web/src/pages/SecurityPage.tsx`
    - Стан `locked` без жодного `done`-вузла; картка з чеклістом (`Checkbox`) для кожного акаунта, включно з e-mail і реєстратором; прогрес «N з M»; посилання на налаштування безпеки з `target="_blank"` і `rel="noopener noreferrer"`; жодних викликів Agent/sandbox
    - _Requirements: 10.1, 10.2, 10.3, 10.5, 10.7, 14.4_
  - [x] 10.6 Реалізувати оновлення прогресу з живим регіоном
    - Збереження позначок у `SecurityChecklistContext`, оголошення зміни прогресу через `useLiveRegion`/`summaryAnnouncer`
    - _Requirements: 10.4, 10.6_
  - [x]* 10.7 Написати property-тест обчислення прогресу «N з M»
    - **Property 22: Прогрес чекліста Security обчислюється коректно** — **Validates: Requirements 10.5**
  - [x]* 10.8 Написати тести `SecurityPage.test.tsx`
    - Стани: locked, рендер карток і прогресу, позначення пунктів і збереження, посилання з правильними атрибутами, живий регіон, відсутність викликів агента, доступність чекбоксів з клавіатури
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 14.4_

- [x] 11. Checkpoint — переконатися, що всі тести сторінок Brand і Security проходять
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Зміни Registry
  - [x] 12.1 Створити `apps/web/src/stages/registry/safeRegistry.ts`
    - Винести `buildSafeRegistry(handle, rows, now)` із `RegistryPage.tsx` у чисту функцію з типами `SafeRegistryRow`
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_
  - [x]* 12.2 Написати property-тест коректності `buildSafeRegistry`
    - **Property 27: `buildSafeRegistry` коректно формує `passwordRef` і ніколи не розкриває пароль** — **Validates: Requirements 12.2, 12.3, 12.4**
  - [x] 12.3 Оновити `apps/web/src/pages/RegistryPage.tsx`: використання `buildSafeRegistry` і показ трьох статусів
    - Значок для кожного з `registration`, `brandSetup`, `securitySetup` (текст + іконка, не лише колір); підключення `AccountStatusContext`; експорт облікових даних (CSV) залишається без змін
    - _Requirements: 11.1, 11.2, 12.1, 12.5_
  - [x]* 12.4 Доповнити `RegistryPage.test.tsx`
    - Перевірка відображення трьох значків статусу з текстом, незмінність поведінки експорту credentials
    - _Requirements: 11.1, 11.2, 12.5_

- [x] 13. Прибирання застарілих заглушок
  - [x] 13.1 Видалити `apps/web/src/pages/PlaceholderPages.test.tsx`
    - Переконатися, що всі перевірені в ньому стани вже покриті `BrandPage.test.tsx` і `SecurityPage.test.tsx`
    - _Requirements: 1.1, 10.1_

- [x] 14. Фінальний checkpoint — повний прогін тестів
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Завдання з позначкою `*` є опціональними (тести) і можуть бути пропущені для швидшого MVP, але рекомендовані для властивостей безпеки (Property 11, 14, 15, 16, 27).
- Кожне завдання посилається на конкретні пункти вимог із `requirements.md` для трасування.
- Checkpoint-завдання забезпечують інкрементну перевірку перед переходом до наступного блоку.
- Property-тести перевіряють універсальні властивості з розділу Correctness Properties у `design.md` (мінімум 100 ітерацій на властивість, бібліотека `fast-check`).
- Unit- та інтеграційні тести перевіряють конкретні приклади, межові випадки та інтеграцію компонентів.
