# План монетизации FinKeeper24 (`Семейный PRO`)

**Статус:** Вехи 1, 2 и 3 реализованы и протестированы; самозанятость (НПД) оформлена (`2026-12-28`) — переходим к финализации релиза `2.4.0` и подключению боевой ЮKassa.
**Линейка тарифов `Семейный PRO` (разовые предоплаченные периоды без автосписаний):**
- `month_1` — **1 месяц:** `199 ₽` (30 дней)
- `month_3` — **3 месяца:** `588 ₽` (90 дней, ~196 ₽/мес)
- `month_6` — **Полгода (6 месяцев):** `999 ₽` (180 дней, ~167 ₽/мес, выгода 16%)
- `year_1` — **1 год (12 месяцев):** `1 989 ₽` (365 дней, ~166 ₽/мес, выгода 17%)

---

## 1. Продуктовые принципы

1. **Не забирать существующий бесплатный функционал (`Free`):**
   - Учёт доходов и расходов, категории, источники дохода, лимиты по категориям, умные копилки, виртуальный план-слой (фиксированные платежи), офлайн-режим, синхронизация и базовые облачные авто-бэкапы (до 5 снимков) остаются **бесплатными навсегда**.
2. **Честное выполнение обещаний с лендинга (`finkeeper24.ru`):**
   - Первым приоритетом реализуются ровно те 5 пунктов, которые заявлены в карточке `Семейный PRO` на лендинге:
     1. Глубокая аналитика и экспорт отчётов (`.xlsx` / `.csv`, горизонты 12+ месяцев, сравнение периодов).
     2. Расширенный архив резервных копий (до 30 снимков, закрепление `pin`, скачивание/загрузка `.json` на диск).
     3. Неограниченно устройств + управление активными сессиями в Настройках (в `Free` — мягкий лимит 2 активных устройства).
     4. Совместный семейный доступ с ролями (до 5 участников по одной подписке владельца).
     5. Приоритетная поддержка (формат канала связи и ИИ-ассистента проектируется отдельным шагом — см. Раздел 6).
3. **Мягкий онбординг в PRO:**
   - **14 дней бесплатного Триала PRO** в один клик без привязки карты (`canUseTrial`).
   - **Жест лояльности для ранних пользователей (~154 аккаунта):** возможность начислить 30–60 дней бонусного PRO всем активным пользователям, зарегистрированным до запуска монетизации.
   - **Закладка фундамента под промокоды/ручную выдачу:** в схеме БД сразу предусматривается источник `source = 'promo' | 'manual_grant'` и таблица `promo_codes` (без публичного UI на старте, чтобы включить в любой момент).

---

## 2. Архитектура разделения Free / PRO (`Entitlements`)

### 2.1. Бэкенд (`server/`) — единый источник правды

Все миграции добавляются в `server/db/connection.js` → `ensureSchemaUpToDate()`:

1. **Таблица `subscriptions`:**
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `user_id INTEGER NOT NULL UNIQUE REFERENCES users(id)`
   - `plan TEXT NOT NULL DEFAULT 'free'` (`'free' | 'pro' | 'pro_family'`)
   - `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'trial' | 'grace_period' | 'canceled' | 'expired'`)
   - `source TEXT NOT NULL DEFAULT 'system'` (`'system' | 'trial' | 'yookassa' | 'robokassa' | 'rustore' | 'promo' | 'family_member' | 'manual_grant'`)
   - `trial_used INTEGER NOT NULL DEFAULT 0`
   - `started_at TEXT`
   - `expires_at TEXT` (ISO-8601 UTC; `NULL` для `free` или `lifetime`)
   - `family_group_id INTEGER` (ссылка на семейную группу, если пользователь — владелец или участник семьи)
   - `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`

2. **Таблица `billing_transactions` (журнал платежей и активаций):**
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `user_id INTEGER NOT NULL REFERENCES users(id)`
   - `provider TEXT NOT NULL` (`'yookassa' | 'robokassa' | 'rustore' | 'trial' | 'promo'`)
   - `external_payment_id TEXT UNIQUE` (ID платежа в кассе для идемпотентности вебхуков)
   - `plan_period TEXT NOT NULL` (`'month' | 'year' | 'lifetime' | 'trial_14d'`)
   - `amount_rub REAL NOT NULL DEFAULT 0`
   - `status TEXT NOT NULL` (`'pending' | 'succeeded' | 'canceled' | 'refunded'`)
   - `raw_payload TEXT`
   - `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`

3. **Таблица `promo_codes` (фундамент на будущее):**
   - `code TEXT PRIMARY KEY`, `duration_days INTEGER NOT NULL`, `max_uses INTEGER`, `used_count INTEGER DEFAULT 0`, `expires_at TEXT`, `is_active INTEGER DEFAULT 1`.

4. **Сервис `server/services/entitlementService.js`:**
   - Вычисляет для `userId` (с учётом его личной подписки или членства в активной семейной группе владельца PRO) единый объект `entitlements` и включает его в ответ `/api/auth/me`, `/api/auth/login`, `/api/auth/refresh`:
     ```json
     {
       "plan": "pro",
       "status": "trial",
       "isPro": true,
       "isTrial": true,
       "canStartTrial": false,
       "expiresAt": "2026-12-10T12:00:00.000Z",
       "source": "trial",
       "features": {
         "exportReports": true,
         "extendedAnalytics": true,
         "extendedBackups": true,
         "unlimitedDevices": true,
         "familyAccess": true,
         "prioritySupport": true
       },
       "limits": {
         "maxBackups": 30,
         "maxDevices": 99,
         "analyticsMonths": 36,
         "maxFamilyMembers": 5
       }
     }
     ```
   - Middleware `requireEntitlement(featureKey)` для защиты PRO-роутов на сервере (`HTTP 403` с `{ code: 'PRO_REQUIRED', feature: featureKey }`).

### 2.2. KMP-клиент (`mobile_app_client/`) с поддержкой Offline-First

1. **Кэширование и Offline Grace Period:**
   - `Entitlements` сохраняются локально при каждом обновлении профиля/синке.
   - Если устройство офлайн, а сохранённый `isPro == true`, действует **льготный офлайн-период 7 дней (`OFFLINE_GRACE_DAYS = 7`)** после `expiresAt`, чтобы у платящего пользователя без интернета не отключались PRO-функции.
2. **Единый `ProFeatureGate` и `ProPaywallDialog`:**
   - Компонент/хелпер в `commonMain`, который при клике на PRO-функцию проверяет `entitlements.features.<key>`.
   - Если `false` — открывает модалку `ProPaywallDialog` в стиле Liquid Glass с описанием конкретной фичи, списком преимуществ `Семейный PRO` и кнопкой **«Попробовать 14 дней бесплатно»** (или переходом к оплате).

### 2.3. Веб-клиент (`client/`)

1. Поле `user.entitlements` в `AuthContext` + хук `useEntitlements()`.
2. Единый компонент `<ProPaywallModal />` с запуском 14-дневного триала (`POST /api/billing/start-trial`) и выбором тарифа.

---

## 3. План реализации по вехам

### Веха 1 — Фундамент `Entitlements`, 14-дневный Триал и быстрые PRO-фичи
1. **Сервер (`Entitlements` + Триал):**
   - Миграция таблиц `subscriptions`, `billing_transactions`, `promo_codes` в `ensureSchemaUpToDate()`.
   - Расширение `auth_refresh_sessions` метаданными устройства (`platform`, `device_name`, `user_agent`, `ip`).
   - Эндпоинты `GET /api/billing/status`, `POST /api/billing/start-trial` (активация 14 дней PRO один раз на аккаунт), `POST /api/billing/redeem-promo` (базовый обработчик).
   - Выдача `entitlements` в `/api/auth/me` и broadcast `entitlement_updated` по WebSocket.
2. **Глубокая аналитика и экспорт отчётов (`exportReports`, `extendedAnalytics`):**
   - Серверный и/или клиентский экспорт в **Excel (`.xlsx` / `.csv`)** за месяц, квартал или год (сводка, расходы, доходы, копилки).
   - Расширение `/api/analytics/trend?months=12|24|36` (в `Free` — 6 месяцев, в `PRO` — переключатель `6 мес / 12 мес / По годам`, карточка сравнения с прошлым месяцем и `Burn Rate`).
3. **Расширенный архив резервных копий (`extendedBackups`):**
   - В `Free` — ротация до 5 авто-бэкапов; в `PRO` — до 30 бэкапов + флаг `is_pinned` (защита снимка от автоудаления).
   - Скачивание бэкапа в `.json` файл на устройство и загрузка/восстановление из локального `.json` файла.
4. **Контроль устройств и сессий (`unlimitedDevices`):**
   - Список активных сессий/устройств в Настройках (Web + KMP) с кнопкой «Завершить сеанс».
   - Мягкий лимит в `Free` (2 активных устройства: при входе на 3-м либо вытесняется самая старая сессия, либо предлагается PRO).
5. **UI Paywall & Trial (Web + KMP):**
   - Карточка статуса подписки в Настройках («Базовый / Триал PRO (осталось X дн.) / Семейный PRO»).
   - Модалка `ProPaywallModal` / `ProPaywallDialog` с активацией 14-дневного триала в один клик.

---

### Веха 2 — Платёжный шлюз (Mock Sandbox + ЮKassa REST API v3, СБП / карты)

**Принятые решения (2026-11-29):**
- **Провайдер:** чистый интерфейс `PaymentProvider` с двумя реализациями: **`mock`** (локальный Sandbox для разработки и полного QA без ЛК) и **`yookassa`** (REST API v3, ставка на СБП ~0,7% и карты ~3,5%). Переключение через переменную окружения `BILLING_PROVIDER=mock|yookassa|disabled` (в `NODE_ENV=production` режим `mock` заблокирован).
- **Модель оплаты:** разовые предоплаченные периоды **без автосписаний** (продление вручную + мягкое напоминание в UI за 5 дней до окончания подписки). При продлении активной подписки или триала дни **приплюсовываются** к текущему `expires_at` (`max(now, expires_at) + durationDays`).
- **4 тарифа (единый серверный каталог `GET /api/billing/plans`):**
  - `month_1` — **1 месяц** (`199 ₽`, 30 дней)
  - `month_3` — **3 месяца** (`588 ₽`, 90 дней)
  - `month_6` — **Полгода** (`999 ₽`, 180 дней)
  - `year_1` — **1 год** (`1 989 ₽`, 365 дней)
- **Оплата в KMP (Android / Desktop):** открытие `confirmationUrl` в системном браузере (`LocalUriHandler`), активация PRO мгновенно по вебхуку через WebSocket `entitlement_updated` + резервная проверка статуса платежа при возврате в приложение.

#### 2.1. Пошаговый план реализации Вехи 2

1. **Шаг 1 — Сервер (`server/`): провайдеры оплаты, сервис и роуты `/api/billing/*`**
   - Расширение `server/config.js`: переменные `BILLING_PROVIDER` (`mock` в dev по умолчанию / `disabled` в prod без ключей), `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY`, `YOOKASSA_WEBHOOK_ALLOW_IPS`, `BILLING_RETURN_URL_WEB`, `BILLING_RETURN_URL_APP`.
   - Каталог тарифов и провайдеры в `server/services/billing/`:
     - `plans.js` — единый каталог 4 тарифов (`month_1`, `month_3`, `month_6`, `year_1`) с `id`, `title`, `amountRub`, `durationDays`, `pricePerMonthRub`, `discountPercent`, `badge`.
     - `providers/mockProvider.js` — локальный Sandbox: создаёт `pending`-платёж, отдаёт `confirmationUrl` на встроенную тестовую страницу `/api/billing/mock-checkout/:paymentId` с кнопками «Оплатить успешно (СБП / Карта)» и «Отменить платёж».
     - `providers/yookassaProvider.js` — REST API v3: `POST https://api.yookassa.ru/v3/payments` (Basic Auth, `Idempotence-Key`, `capture: true`, `confirmation.type = 'redirect'`, `metadata: { userId, planId, transactionId }`) + `GET /v3/payments/{id}` для обязательной серверной верификации статуса перед активацией PRO.
   - Сервис `server/services/billingService.js`:
     - `createPayment(userId, planId, { clientPlatform, returnUrl })` — валидация тарифа (запрет покупки, если у пользователя уже `lifetime` или он участник чужой семьи с унаследованным PRO — с понятной подсказкой), создание записи `pending` в `billing_transactions`, вызов провайдера.
     - `handlePaymentStatusSync(externalPaymentId, provider)` — **идемпотентная** транзакционная обработка: проверяет статус у провайдера; если `succeeded` и транзакция ещё не обработана → переводит в `succeeded`, продлевает `subscriptions.expires_at` от `max(now, currentExpiresAt) + durationDays`, сбрасывает `status = 'active'`, `source = provider`, рассылает `entitlement_updated` по WebSocket самому пользователю **и всем участникам его семейной группы**.
     - `getUserPayments(userId)` — история платежей пользователя (последние 20 записей без `raw_payload`).
   - Роуты в `server/routes/billing.js` (публичный вебхук и mock-checkout до `authenticateToken`, остальные — защищены):
     - `GET /api/billing/plans` — каталог тарифов + `provider`, `paymentsEnabled`, `isSandbox`.
     - `POST /api/billing/create-payment` (rate-limited) — создание платежа, возвращает `{ paymentId, externalPaymentId, status, confirmationUrl, provider, isSandbox }`.
     - `GET /api/billing/payments` — история платежей текущего пользователя.
     - `GET /api/billing/payments/:paymentId/sync` — принудительная синхронизация статуса `pending`-платежа с провайдером (резерв, если пользователь вернулся быстрее вебхука).
     - `POST /api/billing/webhook/yookassa` — приём вебхуков `payment.succeeded` / `payment.canceled` (проверка IP allowlist в prod + обязательная перепроверка статуса через `GET /v3/payments/{id}`).
     - `GET /api/billing/mock-checkout/:externalPaymentId` и `POST /api/billing/mock-checkout/:externalPaymentId/complete` — только при `BILLING_PROVIDER=mock` и `NODE_ENV !== 'production'`.
   - Автотесты `server/test/monetization-m2-billing.test.js` (TDD): каталог 4 тарифов, создание платежа, успешное завершение и идемпотентность повторного вебхука (дни не начисляются дважды!), суммирование дней к существующему триалу/подписке, отмена платежа, наследование PRO участниками семьи после оплаты владельцем, запрет mock-роутов в prod, верификация ЮKassa-вебхука (с моком `fetch`).

2. **Шаг 2 — Web-клиент (`client/`)**
   - API-методы в `client/src/api/index.ts` (`getBillingPlans`, `createBillingPayment`, `getBillingPayments`, `syncBillingPayment`).
   - Обновление `client/src/components/ProPaywallModal.tsx`:
     - Выбор одного из **4 тарифов** (`199 ₽ / мес`, `588 ₽ / 3 мес`, `999 ₽ / 6 мес`, `1 989 ₽ / год`) с отображением цены за месяц и бейджа выгоды.
     - Кнопка **«Оплатить через СБП или картой»** → создаёт платёж и перенаправляет на `confirmationUrl` (в Sandbox-режиме отображается пометка «Тестовый режим оплаты»).
     - Кнопка 14-дневного триала (если `canStartTrial`) и ввод промокода остаются на месте.
   - Обновление `client/src/pages/Settings.tsx`:
     - Автоматическая обработка возврата после оплаты (`?billing_return=1&paymentId=...`) → вызов `syncBillingPayment`, обновление `AuthContext` и тост об успешной активации/продлении PRO.
     - Компактный блок **«История платежей»** в карточке подписки (дата, тариф, сумма, статус).
     - Мягкий баннер-напоминание о продлении за 5 дней до `expiresAt` (если не lifetime и не унаследовано от семьи).

3. **Шаг 3 — KMP-клиент (`mobile_app_client/` — Android / Desktop / iOS)**
   - DTO в `Models.kt` и методы в `ApiClient.kt` (`getBillingPlans`, `createBillingPayment`, `getBillingPayments`, `syncBillingPayment`).
   - Обновление `SettingsViewModel.kt` (загрузка планов и истории платежей, создание платежа, отслеживание `pendingPaymentId` и синхронизация статуса при возврате из браузера).
   - Обновление `ProPaywallDialog.kt`:
     - Карточки выбора **4 тарифов** в стиле Liquid Glass (адаптивно 2×2 на мобильном и в ряд на десктопе).
     - Кнопка оплаты открывает `confirmationUrl` через `LocalUriHandler.current.openUri(...)`, а в диалоге появляется состояние «Ожидание оплаты» с кнопкой **«Я оплатил — проверить статус»** (помимо авто-обновления по WebSocket `entitlement_updated`).
   - Обновление `SettingsScreen.kt`: отображение истории платежей и мягкого напоминания о продлении за 5 дней до окончания подписки.

4. **Шаг 4 — Верификация и сквозное ручное QA**
   - `server`: `npm test` (все тесты, включая `monetization-m2-billing.test.js`).
   - `client`: `npm run lint && npm run build`.
   - `mobile_app_client`: `./gradlew :composeApp:desktopTest :composeApp:assembleDebug`.
   - Ручное сквозное QA через `mock`-провайдер на всех 3 платформах: Web (Playwright), Desktop KMP и Android-эмулятор (`emulator-5554`): выбор тарифа → переход на mock-checkout → успешная оплата → мгновенное обновление PRO по WebSocket → проверка истории платежей и суммирования срока при повторной оплате.
   - Инструкция по переключению на боевую ЮKassa в `.env` (после оформления самозанятости НПД Володей).

---

### Веха 3 — Совместный семейный доступ с гибкими ролями и личным пространством (`familyAccess`)

#### 3.1. Архитектура данных и схема БД (Server SQLite + KMP SQLDelight)
1. **Таблицы семейной группы на сервере (`ensureSchemaUpToDate` + `db_setup.js`):**
   - `family_groups`:
     - `id INTEGER PRIMARY KEY AUTOINCREMENT`
     - `owner_user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE`
     - `name TEXT NOT NULL` (название семьи, например «Семья Милешко»)
     - `hidden_totals_mode TEXT NOT NULL DEFAULT 'exclude'` (`'exclude'` — Вариант 1: считать итоги месяца/копилок только по видимым участнику записям; `'masked_row'` — Вариант 2: учитывать скрытые записи в общем балансе и отображать свёрнутой обезличенной строкой «Скрытые операции»)
     - `role_permissions_json TEXT NOT NULL` — JSON с правами по умолчанию для ролей `partner` и `member` в этой группе (настраивает владелец `owner`)
     - `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`
   - `family_members`:
     - `id INTEGER PRIMARY KEY AUTOINCREMENT`
     - `group_id INTEGER NOT NULL REFERENCES family_groups(id) ON DELETE CASCADE`
     - `user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE`
     - `role TEXT NOT NULL` (`'owner' | 'partner' | 'member'`)
     - `permissions_override_json TEXT` (опциональное переопределение прав конкретного участника владельцем поверх настроек роли)
     - `personal_sharing_json TEXT NOT NULL` — личные настройки **самого участника**: кому из членов семьи видны его личные категории/источники, личные доходы, личные расходы и личные копилки
     - `joined_at TEXT NOT NULL`
   - `family_invites`:
     - `id INTEGER PRIMARY KEY AUTOINCREMENT`
     - `group_id INTEGER NOT NULL REFERENCES family_groups(id) ON DELETE CASCADE`
     - `code TEXT NOT NULL UNIQUE` (короткий читаемый код вида `FAM-7K4M-92`)
     - `role TEXT NOT NULL DEFAULT 'partner'` (`'partner' | 'member'`)
     - `created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE`
     - `expires_at TEXT NOT NULL` (срок действия 7 дней)
     - `max_uses INTEGER NOT NULL DEFAULT 1`, `used_count INTEGER NOT NULL DEFAULT 0`
     - `created_at TEXT NOT NULL`

2. **Атрибуция автора и уровень видимости записей (`author_user_id` + `visibility`):**
   - В таблицах `expenses`, `incomes`, `savings_goals`, `savings_transactions`, `categories`, `income_sources` добавляются колонки:
     - `author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL` (кто создал запись/категорию/копилку; для старых записей бэкфиллится `user_id`)
     - `visibility TEXT NOT NULL DEFAULT 'family'` (`'family'` — общая семейная запись, видна по правилам группы; `'personal'` — личная запись участника, видна автору + тем членам семьи, которым автор открыл доступ в `personal_sharing_json`; `'private'` — строго только автор)
   - В KMP (`mobile_app_client/`):
     - Обновление `.sq`-схем (`Expense.sq`, `Income.sq`, `Category.sq`, `IncomeSource.sq`, `SavingsGoal.sq`, `SavingsTransaction.sq`) + **обязательные ручные `ALTER TABLE` миграции в `DatabaseProvider`** для `author_user_id`, `author_name` и `visibility`, чтобы не ломать базы существующих пользователей.

---

#### 3.2. Двухсторонняя система прав и приватности

##### Уровень А. Настройки семейной группы (управляет только Владелец `owner`)
1. **Настройка прав ролей `Партнёр (partner)` и `Участник (member)` (с возможностью переопределить для конкретного участника):**
   - **Видимость общих разделов:**
     - `expensesView`: `'all' | 'own' | 'none'` (по умолч.: `partner = 'all'`, `member = 'all'`)
     - `incomesView`: `'all' | 'own' | 'none'` (по умолч.: `partner = 'all'`, `member = 'none'`)
     - `savingsView`: `true | false` — видеть общие копилки и плашку «Всего активов» (по умолч.: `partner = true`, `member = false`)
   - **Права на операции и структуру:**
     - `canAddExpenses`: `true | false` (по умолч.: `partner = true`, `member = true`)
     - `canAddIncomes`: `true | false` (по умолч.: `partner = true`, `member = false`)
     - `editDeleteScope`: `'all' | 'own' | 'none'` — какие записи можно редактировать и удалять (по умолч.: `partner = 'all'`, `member = 'own'`)
     - `canManageCategoriesAndBudgets`: `true | false` — создание/правка общих категорий, источников и месячных лимитов (по умолч.: `partner = true`, `member = false`)
     - `canManageSavingsAndPlanned`: `true | false` — управление общими копилками и плановыми платежами (по умолч.: `partner = true`, `member = false`)
2. **Настройка режима подсчёта итогов при скрытых/личных записях (`hidden_totals_mode`):**
   - **Вариант 1 (`'exclude'` — «Не включать в общие итоги для тех, от кого запись скрыта»):** карточки «Доходы», «Расходы», «Доступный остаток», «Копилки» и графики для каждого участника рассчитываются строго по видимым ему записям (арифметика списка и карточек всегда сходится 1-в-1).
   - **Вариант 2 (`'masked_row'` — «Учитывать в общем балансе свёрнутой строкой»):** общий баланс сходится у всех до рубля, а скрытые операции выводятся одной обезличенной агрегированной строкой `Скрытые операции (Имя): X ₽` без категорий и комментариев.

##### Уровень Б. Блок «Мои личные финансы и видимость для семьи» (доступен КАЖДОМУ участнику семьи в его Настройках)
Каждый член семьи (`owner`, `partner`, `member`) может создавать свои **личные категории/источники**, **личные доходы**, **личные расходы** и **личные копилки** и в своих Настройках задавать, кто из остальных членов семьи их видит (`personal_sharing_json`):
1. **Мои личные категории и источники доходов** (`categories`): `'none'` (только я) | `'selected'` (`allowedUserIds: number[]`) | `'all'` (вся семья).
2. **Мои личные доходы** (`incomes`): `'none'` | `'selected'` (`allowedUserIds`) | `'all'`.
3. **Мои личные расходы** (`expenses`): `'none'` | `'selected'` (`allowedUserIds`) | `'all'`.
4. **Мои личные копилки** (`savings`): `'none'` | `'selected'` (`allowedUserIds`) | `'all'`.
- *Правило наследования:* если операция добавляется в **личную** категорию или личный источник дохода, её переключатель видимости автоматически ставится в `Личная (personal)` по умолчанию (но автор всегда может переключить конкретную запись в `Семейная (family)` или `Строго только я (private)`).
- *Сохранение личного бюджета до/после семьи:* личные данные пользователя, созданные до вступления в семью, не удаляются — при выходе из семейной группы пользователь сразу возвращается к своему личному бюджету.

---

#### 3.3. Пошаговый план реализации Вехи 3

1. **Шаг 1 — Серверное ядро (`server/`):**
   - Миграции таблиц `family_groups`, `family_members`, `family_invites` и колонок `author_user_id`, `visibility` в `connection.js` и `db_setup.js`.
   - Сервис `server/services/familyService.js`:
     - `resolveFamilyContext(userId)` (возвращает `budgetOwnerId`, роль, эффективные права участника, список членов семьи и правила `personal_sharing_json`).
     - Функция фильтрации `canUserSeeEntity(context, entityType, record)` и `canUserMutateEntity(context, entityType, record, action)`.
     - Расчёт итогов в दोनों режимах `hidden_totals_mode` (`'exclude'` и `'masked_row'`).
   - Интеграция в `entitlementService.js` (автонаследование `Семейный PRO` всеми участниками семьи до 5 человек от подписки `owner`).
   - Роутер `server/routes/family.js` (`/api/family`: `GET /status`, `POST /create`, `PUT /settings`, `PUT /role-permissions`, `PUT /personal-sharing`, `POST /invites`, `DELETE /invites/:id`, `POST /join`, `PUT /members/:userId`, `DELETE /members/:userId`, `POST /leave`, `DELETE /group`).
   - Интеграция контекста семьи, фильтрации видимости и проверки прав во все роуты `server/routes/data.js` (`months`, `categories`, `income_sources`, `expenses`, `incomes`, `budgets`, `savings`, `planned`, `analytics`, `export`) + рассылка WebSocket всем членам семьи.
   - Интеграционные тесты `server/test/monetization-m3-family.test.js` (создание семьи, инвайты, наследование PRO, матрица прав `partner`/`member`, личные категории/доходы/расходы/копилки и `personal_sharing_json`, оба режима `exclude` и `masked_row`, выход из семьи).

2. **Шаг 2 — Web-клиент (`client/`):**
   - Раздел **«Семейный доступ»** в `Settings.tsx`:
     - Создание семьи / вступление по коду `FAM-XXXX-XX`, список участников, инвайты, смена ролей и исключение.
     - Панель владельца: настройка прав ролей `Партнёр` / `Участник` и переключатель режима подсчёта скрытых записей (`Исключать из видимых итогов` / `Свёрнутая строка`).
     - Панель каждого участника: **«Мои личные финансы и видимость для семьи»** (4 настройки: личные категории/источники, личные доходы, личные расходы, личные копилки с чекбоксами участников).
   - Переключатель видимости (`Семейная` / `Личная` / `Только я`) при создании и редактировании категорий, источников доходов, расходов, доходов и копилок.
   - Бейджи автора и видимости + фильтр (`Все доступные` / `Общие` / `Мои личные` / по участникам) на экранах «Месяц», «Категории» и «Копилки», плюс скрытие недоступных разделов и кнопок по правам роли.

3. **Шаг 3 — KMP-клиент (`mobile_app_client/` — Android / Desktop / iOS):**
   - Миграции SQLDelight `.sq` + `DatabaseProvider` (`author_user_id`, `author_name`, `visibility`).
   - Модели, `ApiClient`, `SyncManager` и `WebSocketService` для семейного контекста и прав.
   - UI в `SettingsScreen.kt` (карточка «Семейный доступ», матрица прав ролей для владельца, блок «Мои личные финансы и видимость для семьи» с 4 пунктами для каждого участника, диалоги создания/вступления по коду).
   - Переключатель `Семейная / Личная / Только я` в диалогах категорий, операций и копилок + бейджи авторов и фильтры на `MonthViewScreen`, `CategoriesScreen`, `SavingsScreen` и `DashboardScreen`.

---

## 4. Чеклист подготовки релиза `2.4.0` и шаги после релиза (обновлено 2026-12-28)

1. **Финализация кода в ветке `feature/monetization-milestone-2-billing` перед релизом `2.4.0`:**
   - **Yandex AppMetrica (KMP):** события воронки монетизации и атрибуты профиля (`paywall_opened`, `trial_started`, `billing_checkout_started`, `pro_activated`, `promo_redeemed`, `family_created`, `family_joined`, атрибуты `is_pro` / `pro_source` / `pro_plan`).
   - **`RuStore Review SDK` (Android):** мягкий запрос оценки в RuStore после позитивного действия (5+ добавленных записей, кулдаун 30 дней, не чаще 1 раза на версию), чтобы сдвинуться с `0,0★`.
   - **Web-клиент (`client/`):** поддержка deep-link покупки с лендинга (`?open_pro=1&plan=month_1|month_3|month_6|year_1` с сохранением через авторизацию) и заметная ссылка на сайт `finkeeper24.ru` и страницу загрузок ПК/Android.
2. **Обновление лендинга `lending/` (`finkeeper24.ru`) под модерацию ЮKassa и релиз `2.4.0`:**
   - Убрать плашку «В разработке» у тарифа `Семейный PRO`, вывести 4 тарифа (`199 ₽ / 1 мес`, `588 ₽ / 3 мес`, `999 ₽ / 6 мес`, `1 989 ₽ / 1 год`) с кнопками покупки прямо с лендинга (переход на `https://app.finkeeper24.ru/settings?open_pro=1&plan=...`).
   - Добавить **Публичную оферту самозанятого (`offer.html`)** с ФИО, ИНН, условиями оплаты, сроками активации и возврата, а также обновить `privacy.html` и `terms.html` (требуется для модерации ЮKassa и 152-ФЗ).
3. **Настройка боевой ЮKassa (НПД) и выкат `2.4.0`:**
   - Подключить боевой магазин в ЛК ЮKassa (СБП + карты, URL вебхука `https://app.finkeeper24.ru/api/billing/webhook/yookassa`) и прописать `BILLING_PROVIDER=yookassa`, `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` в `.env` на сервере.
   - *Учёт ФЗ-422:* ЮKassa не пробивает чеки НПД автоматически (опция «Чеки от ЮKassa» только для ИП/ООО с ККТ); чек формируется в приложении «Мой налог» и передаётся покупателю не позднее 9-го числа следующего месяца.
   - Влить ветку в `main`, поднять версию до `2.4.0` по всей экосистеме и выпустить релизы на все платформы (сервер/веб через `AdminVPS_server`, лендинг, Android RuStore, Desktop `.deb`/`.rpm`/`.msi`/`.dmg`/`.pkg`, AUR `finkeeper24-bin`).
4. **Обязательные шаги ПОСЛЕ выката `2.4.0` с PRO и рабочей оплатой:**
   - **НАПОМИНАНИЕ (продвижение и публикации):** после выката `2.4.0` и рабочей оплаты PRO напомнить Владимиру вычитать подготовленные черновики статей и постов в `docs_and_instructions/promotion/` (`habr_article.md`, `vc_pikabu_post.md`, `4pda_topic.md`, `linux_and_telegram_posts.md`), актуализировать в них версию `2.4.0` и новые возможности (`Семейный PRO`, семейный доступ, экспорт Excel/CSV), после чего оформить и опубликовать их.
   - **«Приоритетная поддержка» (см. Раздел 5):** вернуться к выбору архитектуры и реализации после появления первых пользователей, купивших PRO (по статистике AppMetrica и БД).

---

## 5. Отдельное проектирование: «Приоритетная поддержка» (после появления первых PRO-пользователей)

Перед реализацией блока поддержки отдельно обсудить и выбрать архитектуру:
- **Канал связи в Настройках приложения:**
  - Вариант А: встроенная форма тикета / кнопка перехода в **Telegram-бота поддержки FinKeeper24** (с автоматической передачей привязанного `userId` и статуса `[PRO]`).
  - Вариант Б: отправка обращения на выделенный email с метаданными аккаунта и приоритетным флагом.
- **ИИ-помощник первой линии в Telegram-боте:**
  - Подключение бесплатного LLM API (например, **Google Gemini API Free Tier** — `gemini-2.5-flash`, либо бесплатные модели через **Groq / OpenRouter**) с системным промптом по документации и FAQ FinKeeper24.
  - Сценарий: бот мгновенно отвечает на 80% типовых вопросов («как работают копилки», «как настроить фиксированный платёж», «как восстановить бэкап»), а если вопрос требует участия разработчика или пользователь нажимает «Позвать Володю» — пересылает диалог Володе в Telegram с пометкой `⚡ [PRO Support]`.
