const crypto = require('crypto');
const config = require('../config');
const { db, nowIso, hasTable } = require('../db/connection');
const { getUserEntitlements } = require('./entitlementService');
const { getBillingPlans, getBillingPlanById } = require('./billing/plans');
const { createMockProvider } = require('./billing/providers/mockProvider');
const { createYooKassaProvider } = require('./billing/providers/yookassaProvider');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function createBillingError(message, code, statusCode = 400) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

function getActiveProvider() {
    const providerName = config.billingProvider;
    if (providerName === 'mock') {
        if (config.isProduction) {
            return null;
        }
        return createMockProvider();
    }
    if (providerName === 'yookassa') {
        if (!config.yookassaShopId || !config.yookassaSecretKey) {
            return null;
        }
        return createYooKassaProvider({
            shopId: config.yookassaShopId,
            secretKey: config.yookassaSecretKey,
        });
    }
    return null;
}

function getBillingCatalog() {
    const provider = getActiveProvider();
    return {
        provider: provider ? provider.name : 'disabled',
        paymentsEnabled: Boolean(provider),
        isSandbox: provider ? Boolean(provider.isSandbox) : false,
        plans: getBillingPlans(),
    };
}

function resolveReturnUrl({ clientPlatform, requestedReturnUrl, paymentId }) {
    // Для безопасности разрешаем только доверенные origin'ы (из ALLOWED_ORIGINS или настроенные returnUrl)
    const normalizedPlatform = String(clientPlatform || 'web').toLowerCase();
    let baseReturn = '';

    if (normalizedPlatform === 'web') {
        if (typeof requestedReturnUrl === 'string' && requestedReturnUrl.trim()) {
            try {
                const parsed = new URL(requestedReturnUrl.trim());
                if (config.allowedOrigins.includes(parsed.origin)) {
                    baseReturn = `${parsed.origin}${parsed.pathname}`;
                }
            } catch (_) {
                // ignore invalid url
            }
        }
        if (!baseReturn) {
            baseReturn = config.billingReturnUrlWeb || (config.allowedOrigins[0] ? `${config.allowedOrigins[0]}/settings` : '');
        }
    } else {
        baseReturn = config.billingReturnUrlApp || '';
    }

    if (!baseReturn) return '';
    try {
        const url = new URL(baseReturn);
        url.searchParams.set('billing_return', '1');
        if (paymentId) {
            url.searchParams.set('paymentId', String(paymentId));
        }
        return url.toString();
    } catch (_) {
        return baseReturn;
    }
}

function getFamilyMemberUserIds(ownerUserId) {
    if (!hasTable('family_groups') || !hasTable('family_members')) {
        return [];
    }
    const group = db.prepare('SELECT id FROM family_groups WHERE owner_user_id = ?').get(ownerUserId);
    if (!group) return [];
    const rows = db.prepare('SELECT user_id FROM family_members WHERE family_group_id = ?').all(group.id);
    return rows.map(r => Number(r.user_id)).filter(id => id && id !== Number(ownerUserId));
}

function formatPaymentRow(row) {
    if (!row) return null;
    const plan = getBillingPlanById(row.plan_period);
    return {
        id: row.id,
        provider: row.provider,
        externalPaymentId: row.external_payment_id || null,
        planId: row.plan_period,
        planTitle: plan ? plan.title : (row.plan_period === 'trial_14d' ? 'Пробный период 14 дней' : row.plan_period === 'lifetime' ? 'Навсегда (Промокод)' : row.plan_period),
        amountRub: Number(row.amount_rub || 0),
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function createPayment(userId, planId, { clientPlatform = 'web', returnUrl = '', publicBaseUrl = '' } = {}) {
    const provider = getActiveProvider();
    if (!provider) {
        throw createBillingError(
            'Онлайн-оплата временно недоступна. Попробуйте позже или используйте промокод.',
            'BILLING_DISABLED',
            503
        );
    }

    const plan = getBillingPlanById(planId);
    if (!plan) {
        throw createBillingError('Выбран неизвестный тариф', 'INVALID_PLAN', 400);
    }

    const currentEntitlements = getUserEntitlements(userId);
    if (currentEntitlements.isLifetime) {
        throw createBillingError(
            'У вас уже активирован бессрочный доступ Семейный PRO',
            'ALREADY_LIFETIME_PRO',
            409
        );
    }
    if (currentEntitlements.inheritedFromFamily) {
        throw createBillingError(
            'У вас уже активен Семейный PRO от владельца семейной группы. Оплачивать подписку повторно не нужно.',
            'INHERITED_FAMILY_PRO',
            409
        );
    }

    const nowStr = nowIso();
    const idempotenceKey = crypto.randomUUID();
    const insertResult = db.prepare(`
        INSERT INTO billing_transactions (user_id, provider, external_payment_id, plan_period, amount_rub, status, raw_payload, created_at, updated_at)
        VALUES (?, ?, NULL, ?, ?, 'pending', ?, ?, ?)
    `).run(
        userId,
        provider.name,
        plan.id,
        plan.amountRub,
        JSON.stringify({ idempotenceKey, clientPlatform }),
        nowStr,
        nowStr
    );

    const paymentId = Number(insertResult.lastInsertRowid);
    const resolvedReturnUrl = resolveReturnUrl({ clientPlatform, requestedReturnUrl: returnUrl, paymentId });

    try {
        const created = await provider.createPayment({
            amountRub: plan.amountRub,
            description: `FinKeeper24 Семейный PRO — ${plan.title}`,
            returnUrl: resolvedReturnUrl || `${(publicBaseUrl || '').replace(/\/+$/, '')}/settings?billing_return=1&paymentId=${paymentId}`,
            publicBaseUrl: publicBaseUrl || config.publicApiBaseUrl,
            idempotenceKey,
            metadata: {
                userId: String(userId),
                planId: plan.id,
                paymentId: String(paymentId),
                clientPlatform: String(clientPlatform),
            },
        });

        const updatedPayload = JSON.stringify({
            idempotenceKey,
            clientPlatform,
            returnUrl: resolvedReturnUrl || null,
            providerResponse: created.raw || null,
        });

        db.prepare(`
            UPDATE billing_transactions
            SET external_payment_id = ?, status = ?, raw_payload = ?, updated_at = ?
            WHERE id = ?
        `).run(created.externalPaymentId, created.status || 'pending', updatedPayload, nowIso(), paymentId);

        return {
            paymentId,
            externalPaymentId: created.externalPaymentId,
            planId: plan.id,
            planTitle: plan.title,
            amountRub: plan.amountRub,
            status: created.status || 'pending',
            confirmationUrl: created.confirmationUrl,
            provider: provider.name,
            isSandbox: Boolean(provider.isSandbox),
        };
    } catch (error) {
        db.prepare(`
            UPDATE billing_transactions
            SET status = 'canceled', raw_payload = ?, updated_at = ?
            WHERE id = ?
        `).run(
            JSON.stringify({ idempotenceKey, error: error.message || 'provider_error' }),
            nowIso(),
            paymentId
        );
        throw error;
    }
}

function applyFinalPaymentStatus(externalPaymentId, nextStatus, providerMeta = {}, now = new Date()) {
    if (!externalPaymentId) {
        throw createBillingError('Не указан идентификатор платежа', 'PAYMENT_ID_REQUIRED', 400);
    }

    const applyTx = db.transaction(() => {
        const txRow = db.prepare('SELECT * FROM billing_transactions WHERE external_payment_id = ?').get(externalPaymentId);
        if (!txRow) {
            throw createBillingError('Платёж не найден', 'PAYMENT_NOT_FOUND', 404);
        }

        // Идемпотентность: если платёж уже завершён (succeeded), повторная обработка ничего не меняет
        if (txRow.status === 'succeeded') {
            return {
                alreadyProcessed: true,
                activated: false,
                payment: formatPaymentRow(txRow),
                userId: txRow.user_id,
                entitlements: getUserEntitlements(txRow.user_id, now),
                affectedMemberIds: [],
            };
        }

        const nowTime = now.getTime();
        const nowStr = now.toISOString();

        let existingPayload = {};
        try {
            existingPayload = txRow.raw_payload ? JSON.parse(txRow.raw_payload) : {};
        } catch (_) {
            existingPayload = {};
        }

        const mergedPayload = JSON.stringify({
            ...existingPayload,
            finalEvent: providerMeta,
        });

        if (nextStatus === 'canceled') {
            db.prepare(`
                UPDATE billing_transactions
                SET status = 'canceled', raw_payload = ?, updated_at = ?
                WHERE id = ?
            `).run(mergedPayload, nowStr, txRow.id);

            const updated = db.prepare('SELECT * FROM billing_transactions WHERE id = ?').get(txRow.id);
            return {
                alreadyProcessed: false,
                activated: false,
                payment: formatPaymentRow(updated),
                userId: txRow.user_id,
                entitlements: getUserEntitlements(txRow.user_id, now),
                affectedMemberIds: [],
            };
        }

        if (nextStatus !== 'succeeded') {
            return {
                alreadyProcessed: false,
                activated: false,
                payment: formatPaymentRow(txRow),
                userId: txRow.user_id,
                entitlements: getUserEntitlements(txRow.user_id, now),
                affectedMemberIds: [],
            };
        }

        const plan = getBillingPlanById(txRow.plan_period);
        if (!plan) {
            throw createBillingError('Неизвестный тариф в транзакции', 'INVALID_PLAN', 500);
        }

        const subRow = db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(txRow.user_id);
        const currentExpiresMs = subRow?.expires_at ? new Date(subRow.expires_at).getTime() : 0;
        const baseTime = (Number.isFinite(currentExpiresMs) && currentExpiresMs > nowTime)
            ? currentExpiresMs
            : nowTime;
        const newExpiresAt = new Date(baseTime + plan.durationDays * MS_PER_DAY).toISOString();
        const startedAt = subRow?.started_at || nowStr;
        const trialUsed = subRow?.trial_used ? 1 : 0;

        db.prepare(`
            INSERT INTO subscriptions (user_id, plan, status, source, trial_used, started_at, expires_at, created_at, updated_at)
            VALUES (?, 'pro_family', 'active', ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                plan = 'pro_family',
                status = 'active',
                source = excluded.source,
                expires_at = excluded.expires_at,
                updated_at = excluded.updated_at
        `).run(txRow.user_id, txRow.provider, trialUsed, startedAt, newExpiresAt, nowStr, nowStr);

        db.prepare(`
            UPDATE billing_transactions
            SET status = 'succeeded', raw_payload = ?, updated_at = ?
            WHERE id = ?
        `).run(mergedPayload, nowStr, txRow.id);

        const updatedTx = db.prepare('SELECT * FROM billing_transactions WHERE id = ?').get(txRow.id);
        const affectedMemberIds = getFamilyMemberUserIds(txRow.user_id);

        return {
            alreadyProcessed: false,
            activated: true,
            payment: formatPaymentRow(updatedTx),
            userId: txRow.user_id,
            entitlements: getUserEntitlements(txRow.user_id, now),
            affectedMemberIds,
        };
    });

    return applyTx();
}

async function syncPaymentStatus(userId, paymentId) {
    const txRow = db.prepare('SELECT * FROM billing_transactions WHERE id = ? AND user_id = ?').get(paymentId, userId);
    if (!txRow) {
        throw createBillingError('Платёж не найден', 'PAYMENT_NOT_FOUND', 404);
    }

    if (txRow.status === 'succeeded' || txRow.status === 'canceled' || !txRow.external_payment_id) {
        return {
            activated: false,
            payment: formatPaymentRow(txRow),
            entitlements: getUserEntitlements(userId),
            affectedMemberIds: [],
        };
    }

    const provider = getActiveProvider();
    if (!provider || provider.name !== txRow.provider) {
        return {
            activated: false,
            payment: formatPaymentRow(txRow),
            entitlements: getUserEntitlements(userId),
            affectedMemberIds: [],
        };
    }

    const remote = await provider.getPayment(txRow.external_payment_id, txRow);
    if (remote.status === 'succeeded' || remote.status === 'canceled') {
        return applyFinalPaymentStatus(txRow.external_payment_id, remote.status, remote.raw || {});
    }

    return {
        activated: false,
        payment: formatPaymentRow(txRow),
        entitlements: getUserEntitlements(userId),
        affectedMemberIds: [],
    };
}

async function handleYooKassaWebhook(body) {
    const event = body?.event;
    const externalPaymentId = body?.object?.id;
    if (!externalPaymentId || !['payment.succeeded', 'payment.canceled'].includes(event)) {
        return { ignored: true };
    }

    const provider = getActiveProvider();
    if (!provider || provider.name !== 'yookassa') {
        throw createBillingError('Провайдер ЮKassa не активирован', 'YOOKASSA_DISABLED', 503);
    }

    // Обязательная серверная верификация статуса платежа напрямую в API ЮKassa
    const verified = await provider.getPayment(externalPaymentId);
    if (verified.status === 'succeeded' && verified.paid) {
        return applyFinalPaymentStatus(externalPaymentId, 'succeeded', verified.raw || {});
    }
    if (verified.status === 'canceled') {
        return applyFinalPaymentStatus(externalPaymentId, 'canceled', verified.raw || {});
    }
    return { ignored: true };
}

function getMockPaymentForCheckout(externalPaymentId) {
    const txRow = db.prepare(
        "SELECT * FROM billing_transactions WHERE external_payment_id = ? AND provider = 'mock'"
    ).get(externalPaymentId);
    if (!txRow) return null;
    const plan = getBillingPlanById(txRow.plan_period);
    let parsedPayload = {};
    try {
        parsedPayload = txRow.raw_payload ? JSON.parse(txRow.raw_payload) : {};
    } catch (_) {
        parsedPayload = {};
    }
    return {
        row: txRow,
        planTitle: plan ? plan.title : txRow.plan_period,
        amountRub: txRow.amount_rub,
        status: txRow.status,
        returnUrl: parsedPayload.returnUrl || '',
    };
}

function getUserPayments(userId, limit = 20) {
    const rows = db.prepare(`
        SELECT *
        FROM billing_transactions
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ?
    `).all(userId, limit);
    return rows.map(formatPaymentRow);
}

module.exports = {
    getBillingCatalog,
    createPayment,
    applyFinalPaymentStatus,
    syncPaymentStatus,
    handleYooKassaWebhook,
    getMockPaymentForCheckout,
    getUserPayments,
};
