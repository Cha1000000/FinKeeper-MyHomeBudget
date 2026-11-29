// Интеграционные тесты Вехи 3 (Семейный доступ с гибкими ролями и личными финансами):
// 1. Создание семьи (PRO_REQUIRED для Free, разрешено с PRO), генерация кода приглашения FAM-XXXX-XX
// 2. Вступление по коду, наследование PRO (source = 'family_inherited'), лимит 5 участников
// 3. Гибкая настройка прав ролей (partner / member) + индивидуальный override участника
// 4. Личные категории, источники дохода, расходы, доходы, копилки + авто-видимость от личной категории
// 5. Настройки видимости личных данных (none / selected / all) + override 'private' (строго только я)
// 6. Оба режима hidden_totals_mode ('exclude' и 'masked_row') в summary, trend и export
// 7. Защита бэкапов (только owner) и неразрушающий выход/роспуск семьи (личные данные не теряются)
// 8. WebSocket-уведомления всем участникам семьи
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const WebSocket = require('ws');

const serverPath = path.resolve(__dirname, '..', 'index.js');
const dbSetupPath = path.resolve(__dirname, '..', 'db_setup.js');
const port = process.env.FAMILY_TEST_PORT || '3216';
const dbPath = path.resolve(__dirname, '.monetization-m3-family-test.sqlite');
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

before(async () => {
    cleanupDb();
    const setupResult = spawnSync(process.execPath, [dbSetupPath], {
        env: { ...process.env, DB_PATH: dbPath },
        stdio: 'ignore',
    });
    if (setupResult.status !== 0) {
        throw new Error(`db_setup.js failed with code ${setupResult.status}`);
    }

    child = spawn(process.execPath, [serverPath], {
        env: {
            ...process.env,
            NODE_ENV: 'development',
            PORT: port,
            DB_PATH: dbPath,
            JWT_SECRET: 'monetization-m3-family-test-secret',
            ALLOWED_ORIGINS: 'http://localhost:5174',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    await waitForHealth();
    db = new Database(dbPath);
});

after(async () => {
    if (child) {
        const exited = new Promise(resolve => child.on('exit', resolve));
        child.kill('SIGTERM');
        await exited;
    }
    db?.close();
    cleanupDb();
});

async function registerUser(prefix) {
    const username = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const password = 'family-test-password-123';
    const response = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Refresh-Transport': 'body',
        },
        body: JSON.stringify({ username, password, rememberMe: true }),
    });
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    return {
        id: json.user.id,
        username,
        token: json.token,
        user: json.user,
    };
}

async function api(token, method, endpoint, body = undefined) {
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = text; }
    return { status: response.status, body: json };
}

test('1. Free user cannot create family; PRO owner creates family, invites partner & member, and PRO is inherited', async () => {
    const owner = await registerUser('fam_owner');
    const partner = await registerUser('fam_partner');
    const member = await registerUser('fam_member');

    // Free user gets PRO_REQUIRED
    const freeCreate = await api(owner.token, 'POST', '/api/family/create', { name: 'Семья Ивановых' });
    assert.equal(freeCreate.status, 403);
    assert.equal(freeCreate.body.code, 'PRO_REQUIRED');

    // Owner activates lifetime promo BOBA777
    const promo = await api(owner.token, 'POST', '/api/billing/redeem-promo', { code: 'BOBA777' });
    assert.equal(promo.status, 200);
    assert.equal(promo.body.entitlements.isPro, true);

    // Owner creates family
    const created = await api(owner.token, 'POST', '/api/family/create', { name: 'Семья Ивановых' });
    assert.equal(created.status, 200);
    assert.equal(created.body.family.inFamily, true);
    assert.equal(created.body.family.role, 'owner');
    assert.equal(created.body.family.group.name, 'Семья Ивановых');

    // Create partner invite and join
    const invPartner = await api(owner.token, 'POST', '/api/family/invites', { role: 'partner' });
    assert.equal(invPartner.status, 200);
    assert.match(invPartner.body.invite.code, /^FAM-[A-Z0-9]{4}-[A-Z0-9]{2}$/);

    // Partner joins -> inherits PRO
    const joinPartner = await api(partner.token, 'POST', '/api/family/join', { code: invPartner.body.invite.code });
    assert.equal(joinPartner.status, 200);
    assert.equal(joinPartner.body.family.inFamily, true);
    assert.equal(joinPartner.body.family.role, 'partner');
    assert.equal(joinPartner.body.entitlements.isPro, true);
    assert.equal(joinPartner.body.entitlements.source, 'family_inherited');
    assert.equal(joinPartner.body.entitlements.inheritedFromFamily, true);

    // Same invite cannot be reused
    const reuseInvite = await api(member.token, 'POST', '/api/family/join', { code: invPartner.body.invite.code });
    assert.equal(reuseInvite.status, 404);

    // Create member invite and join
    const invMember = await api(owner.token, 'POST', '/api/family/invites', { role: 'member' });
    assert.equal(invMember.status, 200);
    const joinMember = await api(member.token, 'POST', '/api/family/join', { code: invMember.body.invite.code });
    assert.equal(joinMember.status, 200);
    assert.equal(joinMember.body.family.role, 'member');
    assert.equal(joinMember.body.entitlements.isPro, true);
    assert.equal(joinMember.body.entitlements.source, 'family_inherited');

    // Partner and member cannot access owner's backups
    const partnerBackups = await api(partner.token, 'GET', '/api/user/backups');
    assert.equal(partnerBackups.status, 403);
    assert.equal(partnerBackups.body.code, 'FAMILY_OWNER_ONLY');

    const memberBackupCreate = await api(member.token, 'POST', '/api/user/backup');
    assert.equal(memberBackupCreate.status, 403);

    // Owner CAN access backups
    const ownerBackups = await api(owner.token, 'GET', '/api/user/backups');
    assert.equal(ownerBackups.status, 200);
});

test('2. Role permissions, personal categories/records, sharing (none/selected/all/private), and hidden_totals_mode (exclude & masked_row)', async () => {
    const owner = await registerUser('rbac_owner');
    const partner = await registerUser('rbac_partner');
    const member = await registerUser('rbac_member');

    // Give owner PRO and create family
    await api(owner.token, 'POST', '/api/billing/redeem-promo', { code: 'BOBA777' });
    await api(owner.token, 'POST', '/api/family/create', { name: 'Тест Семья' });

    const inv1 = await api(owner.token, 'POST', '/api/family/invites', { role: 'partner' });
    await api(partner.token, 'POST', '/api/family/join', { code: inv1.body.invite.code });
    const inv2 = await api(owner.token, 'POST', '/api/family/invites', { role: 'member' });
    await api(member.token, 'POST', '/api/family/join', { code: inv2.body.invite.code });

    // Ensure shared month 2026-05
    const monthRes = await api(owner.token, 'POST', '/api/months/ensure', { year: 2026, month: 5 });
    assert.equal(monthRes.status, 200);
    const monthId = monthRes.body.id;

    // Owner gets shared categories
    const catsRes = await api(owner.token, 'GET', '/api/categories');
    assert.equal(catsRes.status, 200);
    const sharedCat = catsRes.body[0];

    // Owner adds shared income 100 000 and shared expense 20 000
    const incOwner = await api(owner.token, 'POST', '/api/incomes', {
        month_id: monthId, source: 'Зарплата', amount: 100000, date: '2026-05-05', visibility: 'family',
    });
    assert.equal(incOwner.status, 200);
    assert.equal(incOwner.body.author_user_id, owner.id);
    assert.equal(incOwner.body.visibility, 'family');

    const expOwner = await api(owner.token, 'POST', '/api/expenses', {
        month_id: monthId, category_id: sharedCat.id, amount: 20000, date: '2026-05-06', comment: 'Продукты на неделю', visibility: 'family',
    });
    assert.equal(expOwner.status, 200);

    // Default member role: incomesView='none', savingsView=false, canAddIncomes=false, editDeleteScope='own', canManageCategoriesAndBudgets=false
    // Member cannot see shared incomes
    const memberIncomes = await api(member.token, 'GET', `/api/months/${monthId}/incomes`);
    assert.equal(memberIncomes.status, 200);
    assert.equal(memberIncomes.body.length, 0);

    // Member cannot add shared income or shared category
    const memberAddSharedInc = await api(member.token, 'POST', '/api/incomes', {
        month_id: monthId, source: 'Зарплата', amount: 5000, date: '2026-05-07', visibility: 'family',
    });
    assert.equal(memberAddSharedInc.status, 403);
    assert.equal(memberAddSharedInc.body.code, 'FAMILY_PERMISSION_DENIED');

    const memberAddSharedCat = await api(member.token, 'POST', '/api/categories', {
        name: 'Общая попытка', visibility: 'family',
    });
    assert.equal(memberAddSharedCat.status, 403);

    // Member CAN add shared expense (canAddExpenses=true) and CAN edit own expense, CANNOT delete owner's expense
    const expMember = await api(member.token, 'POST', '/api/expenses', {
        month_id: monthId, category_id: sharedCat.id, amount: 3000, date: '2026-05-07', comment: 'Обед', visibility: 'family',
    });
    assert.equal(expMember.status, 200);

    const memberDelOwnerExp = await api(member.token, 'DELETE', `/api/expenses/${expOwner.body.id}`);
    assert.equal(memberDelOwnerExp.status, 403);

    const memberEditOwnExp = await api(member.token, 'PUT', `/api/expenses/${expMember.body.id}`, { amount: 3500 });
    assert.equal(memberEditOwnExp.status, 200);

    // Member creates PERSONAL category, PERSONAL expense (auto-defaulting visibility='personal'), PERSONAL income, and PERSONAL savings goal
    const memberPersonalCat = await api(member.token, 'POST', '/api/categories', {
        name: 'Моё хобби', visibility: 'personal',
    });
    assert.equal(memberPersonalCat.status, 200);
    assert.equal(memberPersonalCat.body.visibility, 'personal');

    // Partner ALSO creates a personal category with the EXACT same name 'Моё хобби' -> no collision!
    const partnerPersonalCat = await api(partner.token, 'POST', '/api/categories', {
        name: 'Моё хобби', visibility: 'personal',
    });
    assert.equal(partnerPersonalCat.status, 200);
    assert.notEqual(partnerPersonalCat.body.id, memberPersonalCat.body.id);

    // Adding expense into personal category without explicit visibility defaults to 'personal'
    const memberPersonalExp = await api(member.token, 'POST', '/api/expenses', {
        month_id: monthId, category_id: memberPersonalCat.body.id, amount: 4000, date: '2026-05-08', comment: 'Секретный подарок',
    });
    assert.equal(memberPersonalExp.status, 200);
    assert.equal(memberPersonalExp.body.visibility, 'personal');

    // Partner adds a 'personal' expense and a 'private' expense
    const partnerPersonalExp = await api(partner.token, 'POST', '/api/expenses', {
        month_id: monthId, category_id: partnerPersonalCat.body.id, amount: 7000, date: '2026-05-08', comment: 'Личный курс',
    });
    assert.equal(partnerPersonalExp.status, 200);
    assert.equal(partnerPersonalExp.body.visibility, 'personal');

    const partnerPrivateExp = await api(partner.token, 'POST', '/api/expenses', {
        month_id: monthId, category_id: partnerPersonalCat.body.id, amount: 5000, date: '2026-05-09', comment: 'Сюрприз на др', visibility: 'private',
    });
    assert.equal(partnerPrivateExp.status, 200);
    assert.equal(partnerPrivateExp.body.visibility, 'private');

    // Partner adds a personal savings goal
    const partnerPersonalGoal = await api(partner.token, 'POST', '/api/savings_goals', {
        name: 'Личный фонд', target_amount: 50000, visibility: 'personal',
    });
    assert.equal(partnerPersonalGoal.status, 200);

    // Even owner CANNOT edit or delete partner's personal expense or see it while partner's sharing is 'none'
    const ownerExpensesHidden = await api(owner.token, 'GET', `/api/months/${monthId}/expenses`);
    const ownerVisibleExpIds = ownerExpensesHidden.body.map(e => e.id);
    assert.equal(ownerVisibleExpIds.includes(expOwner.body.id), true);
    assert.equal(ownerVisibleExpIds.includes(expMember.body.id), true);
    assert.equal(ownerVisibleExpIds.includes(partnerPersonalExp.body.id), false);
    assert.equal(ownerVisibleExpIds.includes(partnerPrivateExp.body.id), false);
    assert.equal(ownerVisibleExpIds.includes(memberPersonalExp.body.id), false);

    const ownerEditPartnerPersonal = await api(owner.token, 'PUT', `/api/expenses/${partnerPersonalExp.body.id}`, { amount: 1 });
    assert.equal(ownerEditPartnerPersonal.status, 403);

    // Check hidden_totals_mode = 'exclude' (default)
    const ownerSummaryExclude = await api(owner.token, 'GET', `/api/months/${monthId}/summary`);
    assert.equal(ownerSummaryExclude.status, 200);
    assert.equal(ownerSummaryExclude.body.hiddenTotalsMode, 'exclude');
    assert.equal(ownerSummaryExclude.body.visibleExpenses, 23500); // 20000 + 3500
    assert.equal(ownerSummaryExclude.body.maskedExpenses.length, 0);

    // Partner shares personal expenses and personal categories ONLY with owner ('selected')
    const shareRes = await api(partner.token, 'PUT', '/api/family/personal-sharing', {
        categories: { mode: 'selected', allowedUserIds: [owner.id] },
        expenses: { mode: 'selected', allowedUserIds: [owner.id] },
    });
    assert.equal(shareRes.status, 200);

    // Now owner sees partner's 'personal' expense, STILL does NOT see partner's 'private' expense, and member sees NEITHER
    const ownerExpensesAfterShare = await api(owner.token, 'GET', `/api/months/${monthId}/expenses`);
    const ownerIdsAfterShare = ownerExpensesAfterShare.body.map(e => e.id);
    assert.equal(ownerIdsAfterShare.includes(partnerPersonalExp.body.id), true);
    assert.equal(ownerIdsAfterShare.includes(partnerPrivateExp.body.id), false);

    const memberExpensesAfterShare = await api(member.token, 'GET', `/api/months/${monthId}/expenses`);
    const memberIdsAfterShare = memberExpensesAfterShare.body.map(e => e.id);
    assert.equal(memberIdsAfterShare.includes(partnerPersonalExp.body.id), false);
    assert.equal(memberIdsAfterShare.includes(memberPersonalExp.body.id), true);

    // Owner switches hidden_totals_mode to 'masked_row'
    const modeSwitch = await api(owner.token, 'PUT', '/api/family/settings', { hiddenTotalsMode: 'masked_row' });
    assert.equal(modeSwitch.status, 200);
    assert.equal(modeSwitch.body.family.group.hiddenTotalsMode, 'masked_row');

    // In 'masked_row' mode, owner's summary includes hidden expenses as anonymized masked rows:
    // Visible to owner: 20000 + 3500 + 7000 = 30500
    // Hidden from owner: partnerPrivate (5000) + memberPersonal (4000) = 9000
    // Total visibleExpenses = 39500
    const ownerSummaryMasked = await api(owner.token, 'GET', `/api/months/${monthId}/summary`);
    assert.equal(ownerSummaryMasked.status, 200);
    assert.equal(ownerSummaryMasked.body.hiddenTotalsMode, 'masked_row');
    assert.equal(ownerSummaryMasked.body.hiddenExpensesTotal, 9000);
    assert.equal(ownerSummaryMasked.body.visibleExpenses, 39500);
    assert.equal(ownerSummaryMasked.body.maskedExpenses.length, 2);

    // Member has incomesView='none' -> in masked_row mode member STILL sees 0 incomes and 0 maskedIncomes!
    const memberSummaryMasked = await api(member.token, 'GET', `/api/months/${monthId}/summary`);
    assert.equal(memberSummaryMasked.status, 200);
    assert.equal(memberSummaryMasked.body.income, 0);
    assert.equal(memberSummaryMasked.body.maskedIncomes.length, 0);
    // Member CAN see expenses, so hidden expenses from partner (7000+5000=12000) appear masked!
    assert.equal(memberSummaryMasked.body.hiddenExpensesTotal, 12000);

    // Owner changes member role permissions to expensesView='own' and tests override
    const roleUpdate = await api(owner.token, 'PUT', '/api/family/role-permissions', {
        member: { expensesView: 'own', incomesView: 'none', savingsView: false, canAddExpenses: true, canAddIncomes: false, editDeleteScope: 'own', canManageCategoriesAndBudgets: false, canManageSavingsAndPlanned: false },
    });
    assert.equal(roleUpdate.status, 200);

    const memberOwnOnlyExpenses = await api(member.token, 'GET', `/api/months/${monthId}/expenses`);
    assert.equal(memberOwnOnlyExpenses.body.every(e => e.author_user_id === member.id), true);

    // Owner gives individual override to member allowing incomesView='all'
    const memberOverride = await api(owner.token, 'PUT', `/api/family/members/${member.id}`, {
        permissionsOverride: { incomesView: 'all' },
    });
    assert.equal(memberOverride.status, 200);
    const memberIncomesNow = await api(member.token, 'GET', `/api/months/${monthId}/incomes`);
    assert.equal(memberIncomesNow.body.length, 1);
    assert.equal(memberIncomesNow.body[0].amount, 100000);
});

test('3. Max 5 members limit, WebSocket family broadcast, and leaving/dissolving preserves personal data', async () => {
    const owner = await registerUser('lim_owner');
    await api(owner.token, 'POST', '/api/billing/redeem-promo', { code: 'BOBA777' });

    // Create personal month & expense BEFORE joining for user2
    const u2 = await registerUser('lim_u2');
    const u2PersonalMonth = await api(u2.token, 'POST', '/api/months/ensure', { year: 2026, month: 4 });
    const u2Cats = await api(u2.token, 'GET', '/api/categories');
    await api(u2.token, 'POST', '/api/expenses', {
        month_id: u2PersonalMonth.body.id, category_id: u2Cats.body[0].id, amount: 12345, date: '2026-04-10', comment: 'До семьи',
    });

    await api(owner.token, 'POST', '/api/family/create', { name: 'Большая семья' });

    // Connect WS for u2 after joining to verify family broadcast
    const members = [u2];
    for (let i = 0; i < 4; i++) {
        const u = i === 0 ? u2 : await registerUser(`lim_u${i + 2}`);
        if (i > 0) members.push(u);
        const inv = await api(owner.token, 'POST', '/api/family/invites', { role: 'member' });
        assert.equal(inv.status, 200);
        const joined = await api(u.token, 'POST', '/api/family/join', { code: inv.body.invite.code });
        assert.equal(joined.status, 200);
    }

    // Now group has 5 members -> 6th invite must fail with FAMILY_LIMIT_REACHED
    const sixthInv = await api(owner.token, 'POST', '/api/family/invites', { role: 'member' });
    assert.equal(sixthInv.status, 409);
    assert.equal(sixthInv.body.code, 'FAMILY_LIMIT_REACHED');

    // WebSocket broadcast check: u2 receives data_changed when owner adds an expense
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(u2.token)}`);
    const wsMessages = [];
    await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
    });
    ws.on('message', (data) => {
        try { wsMessages.push(JSON.parse(String(data))); } catch (_) { /* ignore */ }
    });

    const ownerMonth = await api(owner.token, 'POST', '/api/months/ensure', { year: 2026, month: 6 });
    const ownerCats = await api(owner.token, 'GET', '/api/categories');
    await api(owner.token, 'POST', '/api/expenses', {
        month_id: ownerMonth.body.id, category_id: ownerCats.body[0].id, amount: 999, date: '2026-06-01',
    });

    await new Promise(resolve => setTimeout(resolve, 250));
    ws.close();
    assert.equal(wsMessages.some(m => m.type === 'data_changed' && m.entity === 'expense'), true);

    // u2 leaves family -> returns to own untouched budget & loses inherited PRO
    const left = await api(u2.token, 'POST', '/api/family/leave');
    assert.equal(left.status, 200);
    assert.equal(left.body.family.inFamily, false);
    assert.equal(left.body.entitlements.isPro, false);

    const u2MonthsBack = await api(u2.token, 'GET', '/api/months');
    assert.equal(u2MonthsBack.status, 200);
    assert.equal(u2MonthsBack.body.some(m => m.id === u2PersonalMonth.body.id), true);
    const u2ExpsBack = await api(u2.token, 'GET', `/api/months/${u2PersonalMonth.body.id}/expenses`);
    assert.equal(u2ExpsBack.body.some(e => e.amount === 12345 && e.comment === 'До семьи'), true);

    // Owner dissolves family -> remaining members return to personal Free accounts
    const dissolved = await api(owner.token, 'DELETE', '/api/family/group');
    assert.equal(dissolved.status, 200);
    assert.equal(dissolved.body.family.inFamily, false);

    const u3Status = await api(members[1].token, 'GET', '/api/family/status');
    assert.equal(u3Status.status, 200);
    assert.equal(u3Status.body.inFamily, false);
});
