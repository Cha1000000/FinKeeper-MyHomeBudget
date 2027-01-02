const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const serverPath = path.resolve(__dirname, '..', 'index.js');
const dbSetupPath = path.resolve(__dirname, '..', 'db_setup.js');
const port = '3226';
const dbPath = path.resolve(__dirname, '.rate-limit-test.sqlite');
const baseUrl = `http://127.0.0.1:${port}`;

let serverProc = null;

function cleanupDb() {
    for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
}

async function waitForHealth(timeoutMs = 10000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch (_) {
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('Server did not become healthy in time');
}

before(async () => {
    cleanupDb();
    const setup = spawnSync(process.execPath, [dbSetupPath], {
        env: { ...process.env, DB_PATH: dbPath },
        stdio: 'inherit',
    });
    if (setup.status !== 0) {
        throw new Error(`db_setup failed with code ${setup.status}`);
    }

    serverProc = spawn(process.execPath, [serverPath], {
        env: {
            ...process.env,
            NODE_ENV: 'development',
            PORT: port,
            DB_PATH: dbPath,
            JWT_SECRET: 'rate-limit-test-secret',
            ALLOWED_ORIGINS: 'http://localhost:5174',
            AUTH_RATE_LIMIT_MAX: '3',
            SOCIAL_AUTH_RATE_LIMIT_MAX: '6',
            GOOGLE_OAUTH_ENABLED: 'true',
            GOOGLE_OAUTH_CLIENT_ID: 'real-test-google-client-id',
            GOOGLE_OAUTH_CLIENT_SECRET: 'real-test-google-client-secret',
            YANDEX_OAUTH_ENABLED: 'true',
            YANDEX_OAUTH_CLIENT_ID: 'real-test-yandex-client-id',
            YANDEX_OAUTH_CLIENT_SECRET: 'real-test-yandex-client-secret',
            PUBLIC_API_BASE_URL: `http://localhost:${port}`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    await waitForHealth();
});

after(async () => {
    if (serverProc && serverProc.exitCode === null) {
        serverProc.kill('SIGTERM');
        await new Promise((resolve) => serverProc.once('exit', resolve));
    }
    cleanupDb();
});

test('trust proxy разделяет лимиты OAuth по X-Forwarded-For, а start и exchange не делят один бакет', async () => {
    // 6 стартов с IP 203.0.113.10 должны пройти (SOCIAL_AUTH_RATE_LIMIT_MAX=6, больше чем AUTH_RATE_LIMIT_MAX=3)
    for (let i = 0; i < 6; i += 1) {
        const res = await fetch(`${baseUrl}/api/auth/oauth/yandex/native/start`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': '203.0.113.10',
            },
            body: JSON.stringify({ clientType: 'android' }),
        });
        assert.equal(res.status, 200, `attempt ${i + 1} should succeed`);
    }

    // 7-й старт с того же IP получает 429 с Retry-After и сообщением на русском
    const blocked = await fetch(`${baseUrl}/api/auth/oauth/yandex/native/start`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.10',
        },
        body: JSON.stringify({ clientType: 'android' }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    const blockedBody = await blocked.json();
    assert.equal(blockedBody.code, 'rate_limit_exceeded');
    assert.match(blockedBody.error, /Слишком много/);

    // Другой пользователь с другого IP НЕ заблокирован (до фикса trust proxy все падали в 127.0.0.1)
    const otherUser = await fetch(`${baseUrl}/api/auth/oauth/yandex/native/start`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.20',
        },
        body: JSON.stringify({ clientType: 'android' }),
    });
    assert.equal(otherUser.status, 200);

    // /oauth/exchange использует отдельный скоуп и не заблокирован лимитом /native/start
    const exchangeAttempt = await fetch(`${baseUrl}/api/auth/oauth/exchange`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.10',
        },
        body: JSON.stringify({ code: 'non-existent-code' }),
    });
    assert.equal(exchangeAttempt.status, 400);
});

test('успешные входы по паролю не сжигают brute-force лимит, а неверные пароли блокируются на 429', async () => {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.5',
        },
        body: JSON.stringify({ username: 'rate_user', password: 'password123' }),
    });
    assert.equal(reg.status, 200);

    // 5 успешных входов подряд (при AUTH_RATE_LIMIT_MAX=3) не должны блокироваться
    for (let i = 0; i < 5; i += 1) {
        const ok = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': '198.51.100.5',
            },
            body: JSON.stringify({ username: 'rate_user', password: 'password123' }),
        });
        assert.equal(ok.status, 200);
    }

    // 3 неверных пароля подряд достигают лимита, 4-й возвращает 429 на русском с Retry-After
    for (let i = 0; i < 3; i += 1) {
        const bad = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': '198.51.100.5',
            },
            body: JSON.stringify({ username: 'rate_user', password: 'wrongpassword' }),
        });
        assert.equal(bad.status, 401);
    }

    const throttled = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.5',
        },
        body: JSON.stringify({ username: 'rate_user', password: 'wrongpassword' }),
    });
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
    const body = await throttled.json();
    assert.match(body.error, /Слишком много/);
});

test('native OAuth callback редиректит на finkeeper24://auth/callback и блокирует посторонние redirectUri', async () => {
    const startOk = await fetch(`${baseUrl}/api/auth/oauth/yandex/native/start`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.77',
        },
        body: JSON.stringify({
            clientType: 'android',
            redirectUri: 'finkeeper24://auth/callback',
        }),
    });
    assert.equal(startOk.status, 200);
    const { authorizeUrl } = await startOk.json();
    const state = new URL(authorizeUrl).searchParams.get('state');
    assert.ok(state);

    const cbOk = await fetch(
        `${baseUrl}/api/auth/oauth/yandex/callback?state=${encodeURIComponent(state)}&error=access_denied`,
        { redirect: 'manual' },
    );
    assert.equal(cbOk.status, 302);
    const loc = cbOk.headers.get('location');
    assert.ok(loc && loc.startsWith('finkeeper24://auth/callback?'), `unexpected location: ${loc}`);
    assert.match(loc, /provider=yandex/);
    assert.match(loc, /status=error/);

    // Небезопасный redirectUri должен игнорироваться (отдаётся HTML-страница, не open redirect)
    const startEvil = await fetch(`${baseUrl}/api/auth/oauth/yandex/native/start`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.78',
        },
        body: JSON.stringify({
            clientType: 'android',
            redirectUri: 'https://evil.example/steal',
        }),
    });
    assert.equal(startEvil.status, 200);
    const evilState = new URL((await startEvil.json()).authorizeUrl).searchParams.get('state');
    const cbEvil = await fetch(
        `${baseUrl}/api/auth/oauth/yandex/callback?state=${encodeURIComponent(evilState)}&error=access_denied`,
        { redirect: 'manual' },
    );
    assert.equal(cbEvil.status, 400);
    assert.equal(cbEvil.headers.get('location'), null);
});
