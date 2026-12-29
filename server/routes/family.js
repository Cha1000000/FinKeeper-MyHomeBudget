const express = require('express');
const router = express.Router();

const { authenticateToken } = require('../middleware/authenticate');
const { familyJoinRateLimiter } = require('../middleware/rateLimit');
const {
    resolveFamilyContext,
    buildFamilyStatusPayload,
    createFamilyGroup,
    updateFamilySettings,
    updateRolePermissions,
    updateMemberRoleOrPermissions,
    updatePersonalSharing,
    createInvite,
    revokeInvite,
    joinFamilyByCode,
    removeMember,
    leaveFamilyGroup,
    deleteFamilyGroup,
} = require('../services/familyService');
const { getUserEntitlements } = require('../services/entitlementService');
const logger = require('../logger');

router.use(authenticateToken);

function notifyFamilyUpdated(req, userId, action, targetUserIds = null, includeEntitlements = false) {
    const broadcast = req.app.get('broadcast');
    if (broadcast) {
        broadcast(userId, 'family', action, targetUserIds);
    }
    if (includeEntitlements) {
        const broadcastEntitlements = req.app.get('broadcastEntitlements');
        if (broadcastEntitlements) {
            broadcastEntitlements(userId, getUserEntitlements(userId), targetUserIds);
        }
    }
}

function handleFamilyError(res, req, eventName, error) {
    const statusCode = error?.statusCode || 500;
    if (statusCode >= 500) {
        logger.error(eventName, {
            requestId: req.requestId,
            userId: req.user?.id ?? null,
            error,
        });
    }
    return res.status(statusCode).json({
        error: error?.message || 'Ошибка операции с семейной группой',
        code: error?.code || 'FAMILY_ERROR',
    });
}

router.get('/status', (req, res) => {
    try {
        const ctx = resolveFamilyContext(req.user.id);
        return res.json(buildFamilyStatusPayload(ctx));
    } catch (error) {
        return handleFamilyError(res, req, 'family_status_failed', error);
    }
});

router.post('/create', (req, res) => {
    try {
        const ctx = createFamilyGroup(req.user.id, req.body?.name);
        notifyFamilyUpdated(req, req.user.id, 'created', [req.user.id], false);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_create_failed', error);
    }
});

router.put('/settings', (req, res) => {
    try {
        const ctx = updateFamilySettings(req.user.id, {
            name: req.body?.name,
            hiddenTotalsMode: req.body?.hiddenTotalsMode,
        });
        notifyFamilyUpdated(req, req.user.id, 'updated', null, false);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_settings_failed', error);
    }
});

router.put('/role-permissions', (req, res) => {
    try {
        const ctx = updateRolePermissions(req.user.id, req.body || {});
        notifyFamilyUpdated(req, req.user.id, 'updated', null, false);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_role_permissions_failed', error);
    }
});

router.put('/members/:userId', (req, res) => {
    try {
        const ctx = updateMemberRoleOrPermissions(req.user.id, req.params.userId, {
            role: req.body?.role,
            permissionsOverride: req.body?.permissionsOverride,
        });
        notifyFamilyUpdated(req, req.user.id, 'updated', null, false);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_member_update_failed', error);
    }
});

router.delete('/members/:userId', (req, res) => {
    try {
        const { ctx, affectedUserIds } = removeMember(req.user.id, req.params.userId);
        notifyFamilyUpdated(req, req.user.id, 'member_removed', affectedUserIds, true);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_member_remove_failed', error);
    }
});

router.put('/personal-sharing', (req, res) => {
    try {
        const ctx = updatePersonalSharing(req.user.id, req.body || {});
        notifyFamilyUpdated(req, req.user.id, 'updated', null, false);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_personal_sharing_failed', error);
    }
});

router.post('/invites', (req, res) => {
    try {
        const { invite, ctx } = createInvite(req.user.id, req.body?.role);
        return res.json({
            success: true,
            invite,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_invite_create_failed', error);
    }
});

router.delete('/invites/:id', (req, res) => {
    try {
        const ctx = revokeInvite(req.user.id, req.params.id);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_invite_revoke_failed', error);
    }
});

router.post('/join', familyJoinRateLimiter, (req, res) => {
    try {
        const ctx = joinFamilyByCode(req.user.id, req.body?.code);
        const memberIds = ctx.members.map(m => m.userId);
        notifyFamilyUpdated(req, req.user.id, 'member_joined', memberIds, true);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
            entitlements: getUserEntitlements(req.user.id),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_join_failed', error);
    }
});

router.post('/leave', (req, res) => {
    try {
        const { ctx, affectedUserIds } = leaveFamilyGroup(req.user.id);
        notifyFamilyUpdated(req, req.user.id, 'member_left', affectedUserIds, true);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
            entitlements: getUserEntitlements(req.user.id),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_leave_failed', error);
    }
});

router.delete('/group', (req, res) => {
    try {
        const { ctx, affectedUserIds } = deleteFamilyGroup(req.user.id);
        notifyFamilyUpdated(req, req.user.id, 'deleted', affectedUserIds, true);
        return res.json({
            success: true,
            family: buildFamilyStatusPayload(ctx),
            entitlements: getUserEntitlements(req.user.id),
        });
    } catch (error) {
        return handleFamilyError(res, req, 'family_delete_failed', error);
    }
});

module.exports = router;
