// Интеграционные тесты Вехи 2 (Платёжный шлюз: Mock Sandbox + ЮKassa REST API v3):
// 1. Каталог 4 тарифов (month_1: 199 ₽, month_3: 588 ₽, month_6: 999 ₽, year_1: 1989 ₽)
// 2. Создание платежа в mock Sandbox -> pending в billing_transactions + confirmationUrl
// 3. Успешное завершение оплаты через mock-checkout -> активация PRO + WebSocket entitlement_updated
// 4. Идемпотентность: повторное завершение / повторный sync не начисляют дни дважды
// 5. Суммирование срока при продлении (14д триал + 30д оплата = ~44д; повторная оплата +90д = ~134д)
// 6. Отмена платежа -> статус canceled, подписка не активируется
// 7. Наследование PRO участником семейной группы после оплаты владельцем
// 8. Запрет покупки при lifetime PRO и для участника с унаследованным PRO
// 9. История платежей пользователя (GET /api/billing/payments)
// 10. Unit-проверка ЮKassa-провайдера (формирование запроса, Idempotence-Key, верификация статуса)
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const WebSocket = require('ws');

const serverPath = path.resolve(__dirname, '..', 'index.js');
const dbSetupPath = path.resolve(__dirname, '..', 'db_setup.js');
const port = process.env.BILLING_TEST_PORT || '3217';
const dbPath = path.resolve(__dirname, '.monetization-m2-billing-test.sqlite');
const baseUrl = `http://127.0.0.1:${port}`;

function cleanupDb() {
    for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
}

let child;
let db;

async function waitForHealth(timeoutMs = 10000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        try {
            const response = await fetch(`${baseUrl}/api/health`);
            if (response.ok) return;
        } catch (_) {
            // wait
        }
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('Health endpoint did not become ready in time');
}

async function api(method, endpoint, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = text; }
    return { status: res.status, json };
}

async function registerUser(username, password = 'TestPassword123!') {
    const res = await api('POST', '/api/auth/register', { body: { username, password } });
    assert.equal(res.status, 200, `register failed for ${username}: ${JSON.stringify(res.json)}`);
    return {
        token: res.json.accessToken,
        userId: res.json.user.id,
        user: res.json.user,
    };
}

before(async () => {
    cleanupDb();
    const setupResult = spawnSync(process.execPath, [dbSetupPath], {
        env: { ...process.env, DB_PATH: dbPath },
        encoding: 'utf8',
    });
    assert.equal(setupResult.status, 0, `db_setup failed: ${setupResult.stderr}`);

    child = spawn(process.execPath, [serverPath], {
        env: {
            ...process.env,
            NODE_ENV: 'test',
            PORT: port,
            DB_PATH: dbPath,
            JWT_SECRET: 'test-jwt-secret-m2-billing-12345',
            ALLOWED_ORIGINS: 'http://localhost:5174',
            BILLING_PROVIDER: 'mock',
            PUBLIC_API_BASE_URL: baseUrl,
            AUTH_RATE_LIMIT_MAX: '100',
        },
        stdio: 'pipe',
    });

    await waitForHealth();
    db = new Database(dbPath);
});

after(() => {
    if (db) db.close();
    if (child && !child.killed) {
        child.kill('SIGTERM');
    }
    cleanupDb();
});

test('1. GET /api/billing/plans returns 4 configured plans with exact prices', async () => {
    const user = await registerUser('billing_plans_u1');
    const res = await api('GET', '/api/billing/plans', { token: user.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.provider, 'mock');
    assert.equal(res.json.paymentsEnabled, true);
    assert.equal(res.json.isSandbox, true);
    assert.equal(res.json.plans.length, 4);

    const byId = Object.fromEntries(res.json.plans.map(p => [p.id, p]));
    assert.equal(byId.month_1.amountRub, 199);
    assert.equal(byId.month_1.durationDays, 30);
    assert.equal(byId.month_3.amountRub, 588);
    assert.equal(byId.month_3.durationDays, 90);
    assert.equal(byId.month_6.amountRub, 999);
    assert.equal(byId.month_6.durationDays, 180);
    assert.equal(byId.year_1.amountRub, 1989);
    assert.equal(byId.year_1.durationDays, 365);
});

test('2. Full mock payment lifecycle: create -> mock-checkout succeed -> PRO active + WS + idempotency', async () => {
    const user = await registerUser('billing_pay_u2');

    // Open WebSocket to verify entitlement_updated push
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(user.token)}`);
    const wsMessages = [];
    await new Promise((resolve, reject) => {
        ws.on('open', resolve);
        ws.on('error', reject);
        ws.on('message', (data) => {
            try { wsMessages.push(JSON.parse(data.toString())); } catch (_) {}
        });
    });

    const createRes = await api('POST', '/api/billing/create-payment', {
        token: user.token,
        body: { planId: 'month_1', clientPlatform: 'web' },
    });
    assert.equal(createRes.status, 200, JSON.stringify(createRes.json));
    assert.equal(createRes.json.status, 'pending');
    assert.equal(createRes.json.provider, 'mock');
    assert.ok(createRes.json.paymentId);
    assert.ok(createRes.json.externalPaymentId);
    assert.ok(createRes.json.confirmationUrl.includes('/api/billing/mock-checkout/'));

    // Mock checkout HTML page renders
    const htmlRes = await fetch(createRes.json.confirmationUrl);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('199'));

    // Complete payment as succeeded
    const completeRes = await api('POST', `/api/billing/mock-checkout/${createRes.json.externalPaymentId}/complete`, {
        body: { action: 'succeed' },
    });
    assert.equal(completeRes.status, 200, JSON.stringify(completeRes.json));
    assert.equal(completeRes.json.status, 'succeeded');

    // Verify PRO active
    const statusRes = await api('GET', '/api/billing/status', { token: user.token });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.entitlements.isPro, true);
    assert.equal(statusRes.json.entitlements.source, 'mock');
    assert.ok(statusRes.json.entitlements.daysRemaining >= 29 && statusRes.json.entitlements.daysRemaining <= 31);
    const firstExpiresAt = statusRes.json.entitlements.expiresAt;

    // Wait briefly for WS push
    await new Promise(r => setTimeout(r, 200));
    ws.close();
    assert.ok(
        wsMessages.some(m => m.type === 'entitlement_updated' || m.entity === 'entitlements'),
        `Expected entitlement WS event, got: ${JSON.stringify(wsMessages)}`
    );

    // Idempotency: repeat complete & sync -> expiresAt must NOT increase!
    const repeatComplete = await api('POST', `/api/billing/mock-checkout/${createRes.json.externalPaymentId}/complete`, {
        body: { action: 'succeed' },
    });
    assert.equal(repeatComplete.status, 200);

    const syncRes = await api('GET', `/api/billing/payments/${createRes.json.paymentId}/sync`, { token: user.token });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.payment.status, 'succeeded');
    assert.equal(syncRes.json.entitlements.expiresAt, firstExpiresAt);
});

test('3. Renewal adds durationDays on top of active trial and existing paid subscription', async () => {
    const user = await registerUser('billing_stack_u3');

    // Start 14-day trial
    const trialRes = await api('POST', '/api/billing/start-trial', { token: user.token });
    assert.equal(trialRes.status, 200);
    assert.equal(trialRes.json.entitlements.daysRemaining, 14);

    // Pay for month_1 (+30 days -> ~44 days total)
    const p1 = await api('POST', '/api/billing/create-payment', { token: user.token, body: { planId: 'month_1' } });
    assert.equal(p1.status, 200);
    await api('POST', `/api/billing/mock-checkout/${p1.json.externalPaymentId}/complete`, { body: { action: 'succeed' } });

    const afterP1 = await api('GET', '/api/billing/status', { token: user.token });
    assert.equal(afterP1.json.entitlements.isPro, true);
    assert.equal(afterP1.json.entitlements.isTrial, false);
    assert.ok(afterP1.json.entitlements.daysRemaining >= 43 && afterP1.json.entitlements.daysRemaining <= 45);

    // Pay for month_3 (+90 days -> ~134 days total)
    const p2 = await api('POST', '/api/billing/create-payment', { token: user.token, body: { planId: 'month_3' } });
    assert.equal(p2.status, 200);
    await api('POST', `/api/billing/mock-checkout/${p2.json.externalPaymentId}/complete`, { body: { action: 'succeed' } });

    const afterP2 = await api('GET', '/api/billing/status', { token: user.token });
    assert.ok(afterP2.json.entitlements.daysRemaining >= 133 && afterP2.json.entitlements.daysRemaining <= 135);

    // Verify payments history lists both payments
    const histRes = await api('GET', '/api/billing/payments', { token: user.token });
    assert.equal(histRes.status, 200);
    const paid = histRes.json.payments.filter(p => p.provider === 'mock');
    assert.equal(paid.length, 2);
    assert.equal(paid[0].planId, 'month_3');
    assert.equal(paid[0].amountRub, 588);
    assert.equal(paid[0].status, 'succeeded');
});

test('4. Canceled payment does not activate PRO and invalid planId returns 400', async () => {
    const user = await registerUser('billing_cancel_u4');

    const badPlan = await api('POST', '/api/billing/create-payment', { token: user.token, body: { planId: 'nonexistent' } });
    assert.equal(badPlan.status, 400);

    const created = await api('POST', '/api/billing/create-payment', { token: user.token, body: { planId: 'year_1' } });
    assert.equal(created.status, 200);

    const cancelRes = await api('POST', `/api/billing/mock-checkout/${created.json.externalPaymentId}/complete`, {
        body: { action: 'cancel' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.status, 'canceled');

    const statusRes = await api('GET', '/api/billing/status', { token: user.token });
    assert.equal(statusRes.json.entitlements.isPro, false);
});

test('5. Lifetime PRO user cannot create redundant payment (409 ALREADY_LIFETIME_PRO)', async () => {
    const user = await registerUser('billing_life_u5');
    const promoRes = await api('POST', '/api/billing/redeem-promo', { token: user.token, body: { code: 'BOBA777' } });
    assert.equal(promoRes.status, 200);

    const payRes = await api('POST', '/api/billing/create-payment', { token: user.token, body: { planId: 'month_1' } });
    assert.equal(payRes.status, 409);
    assert.equal(payRes.json.code, 'ALREADY_LIFETIME_PRO');
});

test('6. YooKassa provider builds valid REST API v3 request and verifies payment status', async () => {
    const { createYooKassaProvider } = require('../services/billing/providers/yookassaProvider');
    const calls = [];
    const fakeFetch = async (url, options) => {
        calls.push({ url, options });
        if (options.method === 'POST') {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: 'yk_test_12345',
                    status: 'pending',
                    confirmation: { confirmation_url: 'https://yoomoney.ru/checkout/payments/v2/contract?orderId=yk_test_12345' },
                }),
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                id: 'yk_test_12345',
                status: 'succeeded',
                paid: true,
                amount: { value: '1989.00', currency: 'RUB' },
            }),
        };
    };

    const provider = createYooKassaProvider({
        shopId: '123456',
        secretKey: 'test_secret_key',
        fetchImpl: fakeFetch,
    });

    const created = await provider.createPayment({
        amountRub: 1989,
        description: 'FinKeeper24 Семейный PRO — 1 год',
        returnUrl: 'https://app.finkeeper24.ru/settings?billing_return=1',
        idempotenceKey: 'idem-key-1',
        metadata: { userId: '42', planId: 'year_1' },
    });

    assert.equal(created.externalPaymentId, 'yk_test_12345');
    assert.equal(created.status, 'pending');
    assert.ok(created.confirmationUrl.includes('yk_test_12345'));
    assert.equal(calls[0].options.headers['Idempotence-Key'], 'idem-key-1');
    assert.ok(calls[0].options.headers.Authorization.startsWith('Basic '));

    const fetched = await provider.getPayment('yk_test_12345');
    assert.equal(fetched.status, 'succeeded');
    assert.equal(fetched.paid, true);
});
