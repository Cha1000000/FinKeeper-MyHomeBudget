const express = require('express');
const router = express.Router();

const config = require('../config');
const { authenticateToken } = require('../middleware/authenticate');
const {
    promoRedeemRateLimiter,
    billingCreatePaymentRateLimiter,
} = require('../middleware/rateLimit');
const {
    getUserEntitlements,
    startFreeTrial,
    redeemPromoCode,
} = require('../services/entitlementService');
const {
    getBillingCatalog,
    createPayment,
    applyFinalPaymentStatus,
    syncPaymentStatus,
    handleYooKassaWebhook,
    getMockPaymentForCheckout,
    getUserPayments,
} = require('../services/billingService');
const { renderMockCheckoutHtml } = require('../services/billing/providers/mockProvider');
const logger = require('../logger');

function notifyEntitlementUpdated(req, userId, entitlements, affectedMemberIds = []) {
    const broadcastEntitlements = req.app.get('broadcastEntitlements');
    const broadcast = req.app.get('broadcast');
    if (broadcastEntitlements) {
        broadcastEntitlements(userId, entitlements);
    }
    if (broadcast) {
        broadcast(userId, 'entitlements', 'updated');
    }
    for (const memberId of affectedMemberIds) {
        const memberEnt = getUserEntitlements(memberId);
        if (broadcastEntitlements) {
            broadcastEntitlements(memberId, memberEnt);
        }
        if (broadcast) {
            broadcast(memberId, 'entitlements', 'updated');
        }
    }
}

function resolvePublicBaseUrl(req) {
    if (config.publicApiBaseUrl) {
        return config.publicApiBaseUrl;
    }
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.get('host');
    return host ? `${proto}://${host}` : '';
}

function getClientIp(req) {
    const raw = (req.headers['x-forwarded-for']?.split(',')[0] || req.ip || req.socket?.remoteAddress || '').trim();
    return raw.replace(/^::ffff:/, '');
}

// ── Публичные роуты (вебхуки провайдера и локальный Sandbox checkout) ──

router.post('/webhook/yookassa', async (req, res) => {
    try {
        if (config.isProduction && config.yookassaWebhookAllowIps.length > 0) {
            const clientIp = getClientIp(req);
            if (!config.yookassaWebhookAllowIps.includes(clientIp)) {
                logger.warn('yookassa_webhook_ip_rejected', { clientIp });
                return res.status(403).json({ error: 'Forbidden' });
            }
        }

        const result = await handleYooKassaWebhook(req.body);
        if (!result.ignored && result.activated) {
            notifyEntitlementUpdated(req, result.userId, result.entitlements, result.affectedMemberIds || []);
            logger.info('yookassa_payment_succeeded', {
                userId: result.userId,
                paymentId: result.payment?.id,
                planId: result.payment?.planId,
                expiresAt: result.entitlements?.expiresAt,
            });
        }
        return res.status(200).json({ ok: true });
    } catch (error) {
        logger.error('yookassa_webhook_failed', { error });
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({
            error: error.message || 'Webhook processing failed',
            code: error.code || 'webhook_failed',
        });
    }
});

router.get('/mock-checkout/:externalPaymentId', (req, res) => {
    if (config.isProduction || config.billingProvider !== 'mock') {
        return res.status(404).send('Not found');
    }
    const info = getMockPaymentForCheckout(req.params.externalPaymentId);
    if (!info) {
        return res.status(404).send('Платёж не найден');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline'; form-action *;");
    return res.send(renderMockCheckoutHtml({
        externalPaymentId: req.params.externalPaymentId,
        planTitle: info.planTitle,
        amountRub: info.amountRub,
        status: info.status,
        returnUrl: info.returnUrl,
    }));
});

router.post('/mock-checkout/:externalPaymentId/complete', express.urlencoded({ extended: false }), (req, res) => {
    if (config.isProduction || config.billingProvider !== 'mock') {
        return res.status(404).json({ error: 'Not found' });
    }
    try {
        const action = String(req.body?.action || '').trim().toLowerCase();
        if (!['succeed', 'cancel'].includes(action)) {
            return res.status(400).json({ error: 'Invalid action', code: 'INVALID_ACTION' });
        }

        const nextStatus = action === 'succeed' ? 'succeeded' : 'canceled';
        const result = applyFinalPaymentStatus(req.params.externalPaymentId, nextStatus, {
            provider: 'mock',
            action,
            completedAt: new Date().toISOString(),
        });

        if (result.activated) {
            notifyEntitlementUpdated(req, result.userId, result.entitlements, result.affectedMemberIds || []);
        }

        const acceptsHtml = String(req.headers.accept || '').includes('text/html') && !req.is('application/json');
        if (acceptsHtml) {
            const info = getMockPaymentForCheckout(req.params.externalPaymentId);
            if (info?.returnUrl && /^https?:\/\//i.test(info.returnUrl)) {
                try {
                    const redirectUrl = new URL(info.returnUrl);
                    redirectUrl.searchParams.set('status', nextStatus);
                    return res.redirect(303, redirectUrl.toString());
                } catch (_) {
                    // fallback to HTML rendering below
                }
            }
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            return res.send(renderMockCheckoutHtml({
                externalPaymentId: req.params.externalPaymentId,
                planTitle: info?.planTitle || result.payment.planTitle,
                amountRub: info?.amountRub || result.payment.amountRub,
                status: result.payment.status,
                returnUrl: info?.returnUrl || '',
            }));
        }

        return res.json({
            success: true,
            status: result.payment.status,
            payment: result.payment,
            entitlements: result.entitlements,
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({
            error: error.message || 'Не удалось завершить тестовый платёж',
            code: error.code || 'mock_complete_failed',
        });
    }
});

// ── Защищённые роуты (требуют JWT) ──
router.use(authenticateToken);

router.get('/status', (req, res) => {
    const entitlements = getUserEntitlements(req.user.id);
    return res.json({ entitlements });
});

router.get('/plans', (req, res) => {
    return res.json(getBillingCatalog());
});

router.post('/create-payment', billingCreatePaymentRateLimiter, async (req, res) => {
    try {
        const { planId, clientPlatform, returnUrl } = req.body || {};
        const payment = await createPayment(req.user.id, planId, {
            clientPlatform: clientPlatform || req.headers['x-app-platform'] || 'web',
            returnUrl: returnUrl || '',
            publicBaseUrl: resolvePublicBaseUrl(req),
        });
        logger.info('billing_payment_created', {
            requestId: req.requestId,
            userId: req.user.id,
            paymentId: payment.paymentId,
            planId: payment.planId,
            provider: payment.provider,
        });
        return res.json(payment);
    } catch (error) {
        const statusCode = error.statusCode || 500;
        if (statusCode >= 500) {
            logger.error('billing_create_payment_failed', {
                requestId: req.requestId,
                userId: req.user.id,
                error,
            });
        }
        return res.status(statusCode).json({
            error: error.message || 'Не удалось создать платёж',
            code: error.code || 'payment_creation_failed',
        });
    }
});

router.get('/payments', (req, res) => {
    const payments = getUserPayments(req.user.id);
    return res.json({ payments });
});

router.get('/payments/:paymentId/sync', async (req, res) => {
    try {
        const paymentId = Number(req.params.paymentId);
        if (!Number.isInteger(paymentId) || paymentId <= 0) {
            return res.status(400).json({ error: 'Некорректный ID платежа', code: 'INVALID_PAYMENT_ID' });
        }
        const result = await syncPaymentStatus(req.user.id, paymentId);
        if (result.activated) {
            notifyEntitlementUpdated(req, req.user.id, result.entitlements, result.affectedMemberIds || []);
        }
        return res.json({
            payment: result.payment,
            entitlements: result.entitlements,
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        return res.status(statusCode).json({
            error: error.message || 'Не удалось проверить статус платежа',
            code: error.code || 'payment_sync_failed',
        });
    }
});

router.post('/start-trial', (req, res) => {
    try {
        const entitlements = startFreeTrial(req.user.id);
        notifyEntitlementUpdated(req, req.user.id, entitlements);
        logger.info('trial_started', {
            requestId: req.requestId,
            userId: req.user.id,
            expiresAt: entitlements.expiresAt,
        });
        return res.json({
            success: true,
            entitlements,
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        if (statusCode >= 500) {
            logger.error('start_trial_failed', {
                requestId: req.requestId,
                userId: req.user.id,
                error,
            });
        }
        return res.status(statusCode).json({
            error: error.message || 'Не удалось активировать пробный период',
            code: error.code || 'trial_activation_failed',
        });
    }
});

router.post('/redeem-promo', promoRedeemRateLimiter, (req, res) => {
    try {
        const entitlements = redeemPromoCode(req.user.id, req.body?.code);
        notifyEntitlementUpdated(req, req.user.id, entitlements);
        logger.info('promo_redeemed', {
            requestId: req.requestId,
            userId: req.user.id,
            code: req.body?.code,
            expiresAt: entitlements.expiresAt,
        });
        return res.json({
            success: true,
            entitlements,
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        if (statusCode >= 500) {
            logger.error('redeem_promo_failed', {
                requestId: req.requestId,
                userId: req.user.id,
                error,
            });
        }
        return res.status(statusCode).json({
            error: error.message || 'Не удалось активировать промокод',
            code: error.code || 'promo_redemption_failed',
        });
    }
});

module.exports = router;
