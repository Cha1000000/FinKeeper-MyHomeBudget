const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { db, nowIso } = require('../db/connection');
const config = require('../config');
const { initialCategories, initialSavings, initialIncomeSources } = require('../default_data');
const { getUserEntitlements } = require('./entitlementService');
const { resolveFamilyContext, buildFamilyStatusPayload } = require('./familyService');
const {
    validateOptionalEmail,
    validateRequiredEmail,
    validateTokenOnlyPayload,
    validatePasswordResetConfirmPayload,
    validateAuthPayload,
    validateRenamePayload,
    validatePasswordUpdatePayload,
} = require('../validation/authValidation');

function hashRefreshToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function createAccessToken(user, sessionId = null) {
    const payload = { id: user.id, username: user.username, type: 'access' };
    if (sessionId) {
        payload.sid = Number(sessionId);
    }
    return jwt.sign(
        payload,
        config.jwtSecret,
        { expiresIn: config.accessTokenTtl }
    );
}

function generateRefreshToken() {
    return crypto.randomBytes(48).toString('hex');
}

function getRefreshSessionExpiryIso() {
    return new Date(Date.now() + config.refreshTokenTtlMs).toISOString();
}

function cleanupExpiredRefreshSessions() {
    db.prepare(`
        DELETE FROM auth_refresh_sessions
        WHERE revoked_at IS NOT NULL OR expires_at <= ?
    `).run(nowIso());
}

function decodeHeaderValueSafely(rawValue) {
    if (typeof rawValue !== 'string') return '';
    const trimmed = rawValue.trim();
    if (!trimmed) return '';
    if (trimmed.includes('%')) {
        try {
            return decodeURIComponent(trimmed).trim();
        } catch (_) {
            return trimmed;
        }
    }
    return trimmed;
}

function inferPlatformAndDeviceName(rawPlatform, rawDeviceName, userAgent) {
    const ua = String(userAgent || '');
    let platform = String(rawPlatform || '').trim().toLowerCase();
    if (!platform) {
        if (/android/i.test(ua)) platform = 'android';
        else if (/iphone|ipad|ios/i.test(ua)) platform = 'ios';
        else if (/windows/i.test(ua)) platform = 'windows';
        else if (/macintosh|mac os x/i.test(ua)) platform = 'macos';
        else if (/linux/i.test(ua)) platform = 'linux';
        else platform = 'web';
    }

    let deviceName = decodeHeaderValueSafely(rawDeviceName).replace(/\s+-\s+/g, ' • ');
    if (!deviceName) {
        let browser = '';
        if (/edg\//i.test(ua)) browser = 'Edge';
        else if (/YaBrowser/i.test(ua)) browser = 'Yandex Browser';
        else if (/chrome\//i.test(ua)) browser = 'Chrome';
        else if (/firefox\//i.test(ua)) browser = 'Firefox';
        else if (/safari\//i.test(ua)) browser = 'Safari';

        const platformLabels = {
            web: 'Web',
            android: 'Android',
            ios: 'iOS',
            windows: 'Windows Desktop',
            macos: 'macOS Desktop',
            linux: 'Linux Desktop',
            desktop: 'Desktop',
        };
        const baseLabel = platformLabels[platform] || 'FinKeeper24';
        deviceName = browser ? `${baseLabel} • ${browser}` : baseLabel;
    }

    return {
        platform: platform.slice(0, 32),
        deviceName: deviceName.slice(0, 120),
    };
}

function extractDeviceMetadata(req) {
    if (!req || typeof req.get !== 'function') {
        return {
            platform: 'web',
            deviceName: 'FinKeeper24',
            userAgent: null,
            ip: null,
        };
    }
    const rawPlatform = typeof req.body?.platform === 'string'
        ? req.body.platform
        : (req.get('X-App-Platform') || '');
    const rawDeviceName = typeof req.body?.deviceName === 'string'
        ? req.body.deviceName
        : (req.get('X-Device-Name') || '');
    const userAgent = req.get('user-agent') || null;
    const ip = req.ip || null;
    const { platform, deviceName } = inferPlatformAndDeviceName(rawPlatform, rawDeviceName, userAgent);
    return {
        platform,
        deviceName,
        rawDeviceName,
        userAgent,
        ip,
    };
}

function issueRefreshSession(userId, isPersistent = false, deviceMeta = {}) {
    cleanupExpiredRefreshSessions();
    const refreshToken = generateRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);
    const timestamp = nowIso();
    const expiresAt = getRefreshSessionExpiryIso();
    const platform = deviceMeta.platform || 'web';
    const deviceName = deviceMeta.deviceName || 'FinKeeper24';
    const userAgent = deviceMeta.userAgent || null;
    const ip = deviceMeta.ip || null;

    const info = db.prepare(`
        INSERT INTO auth_refresh_sessions (user_id, token_hash, expires_at, created_at, last_used_at, revoked_at, is_persistent, platform, device_name, user_agent, ip)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
    `).run(userId, tokenHash, expiresAt, timestamp, timestamp, isPersistent ? 1 : 0, platform, deviceName, userAgent, ip);

    // Мягкий лимит активных устройств (в Free — 2 устройства, в PRO — безлимит):
    // при входе на новом устройстве сверх лимита автоматически отзываются самые старые по last_used_at сессии
    const entitlements = getUserEntitlements(userId);
    const maxDevices = entitlements.limits.maxDevices;
    const activeSessions = db.prepare(`
        SELECT id
        FROM auth_refresh_sessions
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC
    `).all(userId, timestamp);

    if (activeSessions.length > maxDevices) {
        const toRevoke = activeSessions.slice(maxDevices).map(s => s.id);
        const placeholders = toRevoke.map(() => '?').join(',');
        db.prepare(`
            UPDATE auth_refresh_sessions
            SET revoked_at = ?
            WHERE id IN (${placeholders}) AND revoked_at IS NULL
        `).run(timestamp, ...toRevoke);
    }

    return {
        sessionId: Number(info.lastInsertRowid),
        refreshToken,
        expiresAt,
    };
}

function updateRefreshSessionDeviceMetadata(sessionId, userId, deviceMeta = {}) {
    if (!sessionId || !userId) return;
    const rawHeaderName = decodeHeaderValueSafely(deviceMeta.rawDeviceName || '');
    if (!rawHeaderName) return;
    const formattedName = rawHeaderName.replace(/\s+-\s+/g, ' • ').slice(0, 120);
    db.prepare(`
        UPDATE auth_refresh_sessions
        SET device_name = ?
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND COALESCE(device_name, '') != ?
    `).run(formattedName, sessionId, userId, formattedName);
}

function listActiveRefreshSessions(userId, currentSessionId = null) {
    cleanupExpiredRefreshSessions();
    const rows = db.prepare(`
        SELECT id, platform, device_name, user_agent, ip, created_at, last_used_at, expires_at, is_persistent
        FROM auth_refresh_sessions
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC
    `).all(userId, nowIso());

    return rows.map((row) => ({
        id: row.id,
        platform: row.platform || 'web',
        deviceName: row.device_name || 'FinKeeper24',
        ip: row.ip || null,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at || row.created_at,
        expiresAt: row.expires_at,
        isCurrent: currentSessionId != null && Number(row.id) === Number(currentSessionId),
    }));
}

function revokeUserRefreshSessionById(userId, sessionId) {
    const result = db.prepare(`
        UPDATE auth_refresh_sessions
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
    `).run(nowIso(), sessionId, userId);
    return result.changes > 0;
}

function revokeRefreshSessionByToken(refreshToken) {
    if (!refreshToken) return;
    db.prepare(`
        UPDATE auth_refresh_sessions
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE token_hash = ? AND revoked_at IS NULL
    `).run(nowIso(), hashRefreshToken(refreshToken));
}

function revokeRefreshSessionById(sessionId) {
    db.prepare(`
        UPDATE auth_refresh_sessions
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE id = ? AND revoked_at IS NULL
    `).run(nowIso(), sessionId);
}

function revokeAllRefreshSessionsForUser(userId) {
    db.prepare(`
        UPDATE auth_refresh_sessions
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE user_id = ? AND revoked_at IS NULL
    `).run(nowIso(), userId);
}

function touchRefreshSession(sessionId) {
    db.prepare(`
        UPDATE auth_refresh_sessions
        SET last_used_at = ?
        WHERE id = ? AND revoked_at IS NULL
    `).run(nowIso(), sessionId);
}

function getValidRefreshSession(refreshToken) {
    if (!refreshToken) return null;
    cleanupExpiredRefreshSessions();
    return db.prepare(`
        SELECT id, user_id, expires_at, revoked_at, is_persistent
        FROM auth_refresh_sessions
        WHERE token_hash = ?
    `).get(hashRefreshToken(refreshToken));
}

function parseCookies(cookieHeader) {
    if (!cookieHeader || typeof cookieHeader !== 'string') return {};
    return cookieHeader.split(';').map(part => part.trim()).filter(Boolean).reduce((acc, part) => {
        const separatorIndex = part.indexOf('=');
        if (separatorIndex === -1) return acc;
        const key = part.slice(0, separatorIndex).trim();
        const value = part.slice(separatorIndex + 1).trim();
        if (!key) return acc;
        acc[key] = decodeURIComponent(value);
        return acc;
    }, {});
}

function getRefreshTokenFromRequest(req) {
    const bodyRefreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    if (bodyRefreshToken) return bodyRefreshToken;
    const cookies = parseCookies(req.headers.cookie);
    const cookieRefreshToken = cookies[config.REFRESH_TOKEN_COOKIE_NAME];
    return typeof cookieRefreshToken === 'string' && cookieRefreshToken.trim().length > 0 ? cookieRefreshToken.trim() : null;
}

function shouldReturnRefreshTokenInBody(req) {
    return req.get('X-Refresh-Transport') === 'body';
}

function setRefreshTokenCookie(res, refreshToken, rememberMe = true) {
    const cookieOptions = {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'lax',
        path: '/api/auth',
    };
    if (rememberMe) {
        cookieOptions.maxAge = config.refreshTokenTtlMs;
    }
    res.cookie(config.REFRESH_TOKEN_COOKIE_NAME, refreshToken, cookieOptions);
}

function clearRefreshTokenCookie(res) {
    res.clearCookie(config.REFRESH_TOKEN_COOKIE_NAME, {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'lax',
        path: '/api/auth',
    });
}

function setOAuthStateCookie(res, stateValue) {
    res.cookie(config.OAUTH_STATE_COOKIE_NAME, stateValue, {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'lax',
        path: '/api/auth/oauth',
        maxAge: 15 * 60 * 1000,
    });
}

function clearOAuthStateCookie(res) {
    res.clearCookie(config.OAUTH_STATE_COOKIE_NAME, {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'lax',
        path: '/api/auth/oauth',
    });
}

function getOAuthStateCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    return typeof cookies[config.OAUTH_STATE_COOKIE_NAME] === 'string' && cookies[config.OAUTH_STATE_COOKIE_NAME].trim().length > 0
        ? cookies[config.OAUTH_STATE_COOKIE_NAME].trim()
        : null;
}

function normalizeInputString(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeEmail(value) {
    return normalizeInputString(value).toLowerCase();
}

function isValidEmail(value) {
    return config.EMAIL_REGEX.test(value);
}

function listAuthProvidersForUser(userId) {
    return db.prepare(`
        SELECT provider, provider_email, provider_email_verified, last_login_at
        FROM auth_identities
        WHERE user_id = ?
        ORDER BY last_login_at DESC, provider ASC
    `).all(userId).map((identity) => ({
        provider: identity.provider,
        email: normalizeInputString(identity.provider_email) || null,
        emailVerified: Boolean(identity.provider_email_verified),
    }));
}

function getUserRecoveryInfo(user) {
    const accountEmail = normalizeEmail(user?.email);
    if (accountEmail && user?.email_confirmed_at) {
        return { email: accountEmail, confirmed: true, source: 'account', provider: null };
    }
    const linkedProviders = user?.id ? listAuthProvidersForUser(user.id) : [];
    const verifiedProvider = linkedProviders.find((provider) => provider.email && provider.emailVerified);
    if (verifiedProvider) {
        return { email: verifiedProvider.email, confirmed: true, source: 'social', provider: verifiedProvider.provider };
    }
    return { email: null, confirmed: false, source: null, provider: null };
}

function buildUserPayload(user) {
    const email = typeof user?.email === 'string' && user.email.trim().length > 0 ? user.email.trim() : null;
    const emailConfirmed = Boolean(email && user?.email_confirmed_at);
    const linkedAuthProviders = listAuthProvidersForUser(user.id);
    const recoveryInfo = getUserRecoveryInfo({ ...user, linkedAuthProviders });
    const recoverabilityStatus = recoveryInfo.email && recoveryInfo.confirmed ? 'protected' : 'unprotected';

    return {
        id: user.id,
        username: user.username,
        email,
        emailConfirmed,
        recoverabilityStatus,
        canSelfRecover: Boolean(recoveryInfo.email && recoveryInfo.confirmed),
        recoveryEmail: recoveryInfo.email,
        recoveryEmailConfirmed: recoveryInfo.confirmed,
        recoveryEmailSource: recoveryInfo.source,
        recoveryEmailProvider: recoveryInfo.provider,
        created_at: user.created_at,
        linkedAuthProviders,
        entitlements: getUserEntitlements(user.id),
        family: buildFamilyStatusPayload(resolveFamilyContext(user.id)),
    };
}

function buildAuthResponse(req, user, accessToken, refreshToken = null) {
    const response = {
        token: accessToken,
        accessToken,
        user: buildUserPayload(user),
    };
    if (refreshToken && shouldReturnRefreshTokenInBody(req)) {
        response.refreshToken = refreshToken;
    }
    return response;
}

function issueAuthSession(req, res, user, rememberMe = true) {
    const deviceMeta = extractDeviceMetadata(req);
    const { sessionId, refreshToken } = issueRefreshSession(user.id, rememberMe, deviceMeta);
    const accessToken = createAccessToken(user, sessionId);
    setRefreshTokenCookie(res, refreshToken, rememberMe);
    return buildAuthResponse(req, user, accessToken, refreshToken);
}

function refreshAuthSession(req, res, user, session) {
    const accessToken = createAccessToken(user, session.id);
    const isPersistent = Boolean(session.is_persistent);
    const existingRefreshToken = getRefreshTokenFromRequest(req);

    // Продлеваем текущую сессию устройства без создания дублирующей строки в auth_refresh_sessions
    if (isPersistent) {
        const newExpiresAt = getRefreshSessionExpiryIso();
        db.prepare('UPDATE auth_refresh_sessions SET expires_at = ?, last_used_at = ? WHERE id = ?').run(
            newExpiresAt,
            nowIso(),
            session.id
        );
        if (existingRefreshToken) {
            setRefreshTokenCookie(res, existingRefreshToken, isPersistent);
        }
        return buildAuthResponse(req, user, accessToken, existingRefreshToken);
    }

    return buildAuthResponse(req, user, accessToken, null);
}

function seedUserDefaults(userId, timestamp) {
    const insertCat = db.prepare("INSERT OR IGNORE INTO categories (user_id, author_user_id, visibility, name, sort_order, created_at, updated_at) VALUES (?, ?, 'family', ?, ?, ?, ?)");
    initialCategories.forEach((cat, index) => insertCat.run(userId, userId, cat, index + 1, timestamp, timestamp));

    const insertSource = db.prepare("INSERT OR IGNORE INTO income_sources (user_id, author_user_id, visibility, name, created_at, updated_at) VALUES (?, ?, 'family', ?, ?, ?)");
    initialIncomeSources.forEach(source => insertSource.run(userId, userId, source, timestamp, timestamp));

    const insertGoal = db.prepare("INSERT INTO savings_goals (user_id, author_user_id, visibility, name, created_at, updated_at) VALUES (?, ?, 'family', ?, ?, ?)");
    initialSavings.forEach(goal => insertGoal.run(userId, userId, goal, timestamp, timestamp));
}

function sanitizeUtmTag(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const normalized = value.trim().toLowerCase().slice(0, 64);
    if (!normalized || !/^[a-z0-9._-]+$/.test(normalized)) {
        return null;
    }
    return normalized;
}

function createUserWithDefaults({
    username,
    passwordHash,
    authPasswordEnabled = true,
    email = null,
    emailConfirmedAt = null,
    utmSource = null,
    utmMedium = null,
    utmCampaign = null,
}) {
    const cleanUtmSource = sanitizeUtmTag(utmSource);
    const cleanUtmMedium = sanitizeUtmTag(utmMedium);
    const cleanUtmCampaign = sanitizeUtmTag(utmCampaign);
    const createUserTransaction = db.transaction(() => {
        const timestamp = nowIso();
        const info = db.prepare(`
            INSERT INTO users (username, email, password_hash, auth_password_enabled, email_confirmed_at, utm_source, utm_medium, utm_campaign)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            username,
            email,
            passwordHash,
            authPasswordEnabled ? 1 : 0,
            emailConfirmedAt,
            cleanUtmSource,
            cleanUtmMedium,
            cleanUtmCampaign,
        );
        const userId = info.lastInsertRowid;
        seedUserDefaults(userId, timestamp);
        return db.prepare(`
            SELECT id, username, email, email_confirmed_at, created_at, auth_password_enabled
            FROM users
            WHERE id = ?
        `).get(userId);
    });
    return createUserTransaction();
}

function hashOpaqueToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function generateOpaqueToken() {
    return crypto.randomBytes(32).toString('hex');
}

function getFutureIsoFromHours(hours) {
    return new Date(Date.now() + (hours * 60 * 60 * 1000)).toISOString();
}

function cleanupExpiredEmailVerificationTokens() {
    db.prepare(`
        DELETE FROM auth_email_verification_tokens
        WHERE used_at IS NOT NULL OR expires_at <= ?
    `).run(nowIso());
}

function cleanupExpiredPasswordResetTokens() {
    db.prepare(`
        DELETE FROM auth_password_reset_tokens
        WHERE used_at IS NOT NULL OR expires_at <= ?
    `).run(nowIso());
}

function issueEmailVerificationToken(userId, email) {
    cleanupExpiredEmailVerificationTokens();
    const rawToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawToken);
    const createdAt = nowIso();
    const expiresAt = getFutureIsoFromHours(config.emailVerificationTokenTtlHours);

    db.prepare('DELETE FROM auth_email_verification_tokens WHERE user_id = ?').run(userId);
    db.prepare(`
        INSERT INTO auth_email_verification_tokens (user_id, email, token_hash, expires_at, created_at, used_at)
        VALUES (?, ?, ?, ?, ?, NULL)
    `).run(userId, email, tokenHash, expiresAt, createdAt);

    return { token: rawToken, expiresAt };
}

function getValidEmailVerificationToken(token) {
    if (!token) return null;
    cleanupExpiredEmailVerificationTokens();
    return db.prepare(`
        SELECT id, user_id, email, expires_at, used_at
        FROM auth_email_verification_tokens
        WHERE token_hash = ?
    `).get(hashOpaqueToken(token));
}

function markEmailVerificationTokenUsed(tokenId) {
    db.prepare(`
        UPDATE auth_email_verification_tokens
        SET used_at = COALESCE(used_at, ?)
        WHERE id = ?
    `).run(nowIso(), tokenId);
}

function issuePasswordResetToken(userId, email) {
    cleanupExpiredPasswordResetTokens();
    const rawToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawToken);
    const createdAt = nowIso();
    const expiresAt = getFutureIsoFromHours(config.passwordResetTokenTtlHours);

    db.prepare('DELETE FROM auth_password_reset_tokens WHERE user_id = ?').run(userId);
    db.prepare(`
        INSERT INTO auth_password_reset_tokens (user_id, email, token_hash, expires_at, created_at, used_at)
        VALUES (?, ?, ?, ?, ?, NULL)
    `).run(userId, email, tokenHash, expiresAt, createdAt);

    return { token: rawToken, expiresAt };
}

function getValidPasswordResetToken(token) {
    if (!token) return null;
    cleanupExpiredPasswordResetTokens();
    return db.prepare(`
        SELECT id, user_id, email, expires_at, used_at
        FROM auth_password_reset_tokens
        WHERE token_hash = ?
    `).get(hashOpaqueToken(token));
}

function markPasswordResetTokenUsed(tokenId) {
    db.prepare(`
        UPDATE auth_password_reset_tokens
        SET used_at = COALESCE(used_at, ?)
        WHERE id = ?
    `).run(nowIso(), tokenId);
}

function buildDebugTokenPreview(token, expiresAt) {
    if (!config.authDebugTokenPreviewEnabled || !token) return null;
    return { token, expiresAt };
}

function buildMailDeliveryResult(mailDelivery, defaultCode = 'not_configured') {
    return {
        delivered: Boolean(mailDelivery?.delivered),
        code: mailDelivery?.code || defaultCode,
        messageId: mailDelivery?.messageId || null,
    };
}

function findRecoverableUsersByEmail(email) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail) return [];

    const usersById = new Map();
    const confirmedUserMatches = db.prepare(`
        SELECT id, username
        FROM users
        WHERE email = ? AND email_confirmed_at IS NOT NULL
    `).all(normalizedEmail);

    confirmedUserMatches.forEach((user) => {
        usersById.set(user.id, {
            id: user.id,
            username: user.username,
            email: normalizedEmail,
            source: 'account',
        });
    });

    const verifiedSocialMatches = db.prepare(`
        SELECT u.id, u.username, ai.provider
        FROM auth_identities ai
        JOIN users u ON u.id = ai.user_id
        WHERE ai.provider_email = ? AND ai.provider_email_verified = 1
        ORDER BY ai.last_login_at DESC, ai.provider ASC
    `).all(normalizedEmail);

    verifiedSocialMatches.forEach((user) => {
        if (!usersById.has(user.id)) {
            usersById.set(user.id, {
                id: user.id,
                username: user.username,
                email: normalizedEmail,
                source: user.provider,
            });
        }
    });

    return Array.from(usersById.values());
}

module.exports = {
    hashRefreshToken,
    createAccessToken,
    extractDeviceMetadata,
    issueRefreshSession,
    listActiveRefreshSessions,
    updateRefreshSessionDeviceMetadata,
    revokeUserRefreshSessionById,
    revokeRefreshSessionByToken,
    revokeRefreshSessionById,
    revokeAllRefreshSessionsForUser,
    touchRefreshSession,
    getValidRefreshSession,
    parseCookies,
    getRefreshTokenFromRequest,
    shouldReturnRefreshTokenInBody,
    setRefreshTokenCookie,
    clearRefreshTokenCookie,
    setOAuthStateCookie,
    clearOAuthStateCookie,
    getOAuthStateCookie,
    normalizeInputString,
    normalizeEmail,
    isValidEmail,
    listAuthProvidersForUser,
    getUserRecoveryInfo,
    buildUserPayload,
    buildAuthResponse,
    issueAuthSession,
    refreshAuthSession,
    createUserWithDefaults,
    hashOpaqueToken,
    generateOpaqueToken,
    getFutureIsoFromHours,
    issueEmailVerificationToken,
    getValidEmailVerificationToken,
    markEmailVerificationTokenUsed,
    issuePasswordResetToken,
    getValidPasswordResetToken,
    markPasswordResetTokenUsed,
    validateOptionalEmail,
    validateRequiredEmail,
    validateTokenOnlyPayload,
    validatePasswordResetConfirmPayload,
    validateAuthPayload,
    validateRenamePayload,
    validatePasswordUpdatePayload,
    buildDebugTokenPreview,
    buildMailDeliveryResult,
    findRecoverableUsersByEmail,
};
