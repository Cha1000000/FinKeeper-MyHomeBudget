const config = require('../config');

const rateLimitBuckets = new Map();

function buildRateLimitKey(req, scope) {
    const normalizedUsername = typeof req.body?.username === 'string' && req.body.username.trim().length > 0
        ? req.body.username.trim().toLowerCase()
        : null;
    const normalizedEmail = typeof req.body?.email === 'string' && req.body.email.trim().length > 0
        ? req.body.email.trim().toLowerCase()
        : null;
    const identity = req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
    if (normalizedEmail) {
        return `${scope}:${identity}:email:${normalizedEmail}`;
    }
    if (normalizedUsername) {
        return `${scope}:${identity}:username:${normalizedUsername}`;
    }
    return `${scope}:${identity}`;
}

const createRateLimiter = (options) => {
    const {
        scope,
        max,
        windowMs,
        message = 'Слишком много запросов. Попробуйте немного позже.',
        skipSuccessfulRequests = false,
    } = options;

    return (req, res, next) => {
        const key = buildRateLimitKey(req, scope);
        const now = Date.now();

        let bucket = rateLimitBuckets.get(key) || [];
        bucket = bucket.filter(timestamp => now - timestamp < windowMs);

        if (bucket.length >= max) {
            const oldest = bucket[0] || now;
            const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
            res.set('Retry-After', String(retryAfterSeconds));
            return res.status(429).json({
                error: message,
                code: 'rate_limit_exceeded',
                retryAfterSeconds,
            });
        }

        const entryTimestamp = now;
        bucket.push(entryTimestamp);
        rateLimitBuckets.set(key, bucket);

        if (skipSuccessfulRequests) {
            res.on('finish', () => {
                if (res.statusCode < 400) {
                    const current = rateLimitBuckets.get(key);
                    if (!current) return;
                    const idx = current.indexOf(entryTimestamp);
                    if (idx !== -1) {
                        current.splice(idx, 1);
                        if (current.length === 0) {
                            rateLimitBuckets.delete(key);
                        }
                    }
                }
            });
        }

        next();
    };
};

const authRateLimiter = createRateLimiter({
    scope: 'auth',
    max: config.authRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток входа. Попробуйте через несколько минут.',
});

// Успешный вход не должен сжигать лимит защиты от перебора пароля
const loginRateLimiter = createRateLimiter({
    scope: 'auth_login',
    max: config.authRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много неудачных попыток входа. Попробуйте через несколько минут.',
    skipSuccessfulRequests: true,
});

// Отдельные скоупы и более высокий лимит для OAuth (Google/Яндекс): один вход не тратит 2 попытки
// из одного бакета и не блокирует пользователей за общим Wi-Fi / мобильным CGNAT.
const socialAuthStartRateLimiter = createRateLimiter({
    scope: 'social_auth_start',
    max: config.socialAuthRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток входа через соцсети. Попробуйте через пару минут.',
});

const socialAuthExchangeRateLimiter = createRateLimiter({
    scope: 'social_auth_exchange',
    max: config.socialAuthRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток входа через соцсети. Попробуйте через пару минут.',
    skipSuccessfulRequests: true,
});

const passwordRateLimiter = createRateLimiter({
    scope: 'password',
    max: config.passwordRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток смены пароля. Попробуйте позже.',
});

const restoreRateLimiter = createRateLimiter({
    scope: 'restore',
    max: config.restoreRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток восстановления копии. Попробуйте позже.',
});

const emailVerificationRateLimiter = createRateLimiter({
    scope: 'email_verification',
    max: config.emailVerificationRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много запросов подтверждения email. Попробуйте позже.',
});

const passwordRecoveryRequestRateLimiter = createRateLimiter({
    scope: 'password_recovery_request',
    max: config.passwordRecoveryRequestRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много запросов восстановления пароля. Попробуйте позже.',
});

const passwordRecoveryConfirmRateLimiter = createRateLimiter({
    scope: 'password_recovery_confirm',
    max: config.passwordRecoveryConfirmRateLimitMax,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток сброса пароля. Попробуйте позже.',
});

const promoRedeemRateLimiter = createRateLimiter({
    scope: 'promo_redeem',
    max: 10,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток ввода промокода. Попробуйте позже.',
});

const familyJoinRateLimiter = createRateLimiter({
    scope: 'family_join',
    max: 15,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток ввода кода приглашения. Попробуйте позже.',
});

const billingCreatePaymentRateLimiter = createRateLimiter({
    scope: 'billing_create_payment',
    max: 20,
    windowMs: config.rateLimitWindowMs,
    message: 'Слишком много попыток создания платежа. Попробуйте через несколько минут.',
});

// Periodic cleanup of expired rate-limit buckets to prevent memory leaks
setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of rateLimitBuckets) {
        const activeBucket = bucket.filter(ts => now - ts < config.rateLimitWindowMs);
        if (activeBucket.length === 0) {
            rateLimitBuckets.delete(key);
        } else {
            rateLimitBuckets.set(key, activeBucket);
        }
    }
}, 60 * 1000).unref();

module.exports = {
    authRateLimiter,
    loginRateLimiter,
    socialAuthStartRateLimiter,
    socialAuthExchangeRateLimiter,
    passwordRateLimiter,
    restoreRateLimiter,
    emailVerificationRateLimiter,
    passwordRecoveryRequestRateLimiter,
    passwordRecoveryConfirmRateLimiter,
    promoRedeemRateLimiter,
    familyJoinRateLimiter,
    billingCreatePaymentRateLimiter,
};
