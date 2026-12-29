const crypto = require('crypto');
const { db, nowIso, hasTable } = require('../db/connection');
const { getUserEntitlements } = require('./entitlementService');

const MAX_FAMILY_MEMBERS = 5;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const VALID_ROLES = new Set(['owner', 'partner', 'member']);
const ASSIGNABLE_ROLES = new Set(['partner', 'member']);
const VALID_VISIBILITY = new Set(['family', 'personal', 'private']);
const VALID_HIDDEN_TOTALS_MODES = new Set(['exclude', 'masked_row']);
const VALID_VIEW_SCOPES = new Set(['all', 'own', 'none']);
const VALID_EDIT_SCOPES = new Set(['all', 'own', 'none']);
const VALID_SHARING_MODES = new Set(['none', 'selected', 'all']);
const PERSONAL_SHARING_KEYS = ['categories', 'incomes', 'expenses', 'savings'];

const OWNER_PERMISSIONS = Object.freeze({
    expensesView: 'all',
    incomesView: 'all',
    savingsView: true,
    canAddExpenses: true,
    canAddIncomes: true,
    editDeleteScope: 'all',
    canManageCategoriesAndBudgets: true,
    canManageSavingsAndPlanned: true,
});

const DEFAULT_ROLE_PERMISSIONS = Object.freeze({
    partner: Object.freeze({
        expensesView: 'all',
        incomesView: 'all',
        savingsView: true,
        canAddExpenses: true,
        canAddIncomes: true,
        editDeleteScope: 'all',
        canManageCategoriesAndBudgets: true,
        canManageSavingsAndPlanned: true,
    }),
    member: Object.freeze({
        expensesView: 'all',
        incomesView: 'none',
        savingsView: false,
        canAddExpenses: true,
        canAddIncomes: false,
        editDeleteScope: 'own',
        canManageCategoriesAndBudgets: false,
        canManageSavingsAndPlanned: false,
    }),
});

const DEFAULT_PERSONAL_SHARING = Object.freeze({
    categories: Object.freeze({ mode: 'none', allowedUserIds: [] }),
    incomes: Object.freeze({ mode: 'none', allowedUserIds: [] }),
    expenses: Object.freeze({ mode: 'none', allowedUserIds: [] }),
    savings: Object.freeze({ mode: 'none', allowedUserIds: [] }),
});

function createFamilyError(message, code, statusCode = 400) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

function safeJsonParse(raw, fallback = null) {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return fallback;
    }
}

function normalizeVisibility(raw, fallback = 'family') {
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (VALID_VISIBILITY.has(normalized)) return normalized;
    }
    return fallback;
}

function normalizePermissionSet(raw, fallback) {
    const base = fallback || DEFAULT_ROLE_PERMISSIONS.member;
    if (!raw || typeof raw !== 'object') {
        return { ...base };
    }
    return {
        expensesView: VALID_VIEW_SCOPES.has(raw.expensesView) ? raw.expensesView : base.expensesView,
        incomesView: VALID_VIEW_SCOPES.has(raw.incomesView) ? raw.incomesView : base.incomesView,
        savingsView: typeof raw.savingsView === 'boolean' ? raw.savingsView : base.savingsView,
        canAddExpenses: typeof raw.canAddExpenses === 'boolean' ? raw.canAddExpenses : base.canAddExpenses,
        canAddIncomes: typeof raw.canAddIncomes === 'boolean' ? raw.canAddIncomes : base.canAddIncomes,
        editDeleteScope: VALID_EDIT_SCOPES.has(raw.editDeleteScope) ? raw.editDeleteScope : base.editDeleteScope,
        canManageCategoriesAndBudgets: typeof raw.canManageCategoriesAndBudgets === 'boolean'
            ? raw.canManageCategoriesAndBudgets
            : base.canManageCategoriesAndBudgets,
        canManageSavingsAndPlanned: typeof raw.canManageSavingsAndPlanned === 'boolean'
            ? raw.canManageSavingsAndPlanned
            : base.canManageSavingsAndPlanned,
    };
}

function normalizeRolePermissions(raw) {
    const parsed = typeof raw === 'string' ? safeJsonParse(raw, {}) : (raw || {});
    return {
        partner: normalizePermissionSet(parsed.partner, DEFAULT_ROLE_PERMISSIONS.partner),
        member: normalizePermissionSet(parsed.member, DEFAULT_ROLE_PERMISSIONS.member),
    };
}

function normalizePermissionsOverride(raw) {
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? safeJsonParse(raw, null) : raw;
    if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) return null;
    const result = {};
    if (VALID_VIEW_SCOPES.has(parsed.expensesView)) result.expensesView = parsed.expensesView;
    if (VALID_VIEW_SCOPES.has(parsed.incomesView)) result.incomesView = parsed.incomesView;
    if (typeof parsed.savingsView === 'boolean') result.savingsView = parsed.savingsView;
    if (typeof parsed.canAddExpenses === 'boolean') result.canAddExpenses = parsed.canAddExpenses;
    if (typeof parsed.canAddIncomes === 'boolean') result.canAddIncomes = parsed.canAddIncomes;
    if (VALID_EDIT_SCOPES.has(parsed.editDeleteScope)) result.editDeleteScope = parsed.editDeleteScope;
    if (typeof parsed.canManageCategoriesAndBudgets === 'boolean') result.canManageCategoriesAndBudgets = parsed.canManageCategoriesAndBudgets;
    if (typeof parsed.canManageSavingsAndPlanned === 'boolean') result.canManageSavingsAndPlanned = parsed.canManageSavingsAndPlanned;
    return Object.keys(result).length > 0 ? result : null;
}

function normalizePersonalSharingEntry(raw, validMemberIdsSet = null) {
    if (!raw || typeof raw !== 'object') {
        return { mode: 'none', allowedUserIds: [] };
    }
    const mode = VALID_SHARING_MODES.has(raw.mode) ? raw.mode : 'none';
    const ids = Array.isArray(raw.allowedUserIds)
        ? Array.from(new Set(
            raw.allowedUserIds
                .map(id => Number(id))
                .filter(id => Number.isInteger(id) && id > 0 && (!validMemberIdsSet || validMemberIdsSet.has(id)))
        ))
        : [];
    return {
        mode,
        allowedUserIds: mode === 'selected' ? ids : [],
    };
}

function normalizePersonalSharing(raw, validMemberIdsSet = null) {
    const parsed = typeof raw === 'string' ? safeJsonParse(raw, {}) : (raw || {});
    const result = {};
    for (const key of PERSONAL_SHARING_KEYS) {
        result[key] = normalizePersonalSharingEntry(parsed[key], validMemberIdsSet);
    }
    return result;
}

function computeEffectivePermissions(role, rolePermissions, override) {
    if (role === 'owner') {
        return { ...OWNER_PERMISSIONS };
    }
    const template = role === 'partner' ? rolePermissions.partner : rolePermissions.member;
    if (!override) {
        return { ...template };
    }
    return {
        ...template,
        ...override,
    };
}

function generateInviteCode() {
    const pick = (len) => {
        const bytes = crypto.randomBytes(len);
        let out = '';
        for (let i = 0; i < len; i++) {
            out += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
        }
        return out;
    };
    return `FAM-${pick(4)}-${pick(2)}`;
}

function getFamilyMemberIds(userId) {
    if (!userId || !hasTable('family_members')) return userId ? [Number(userId)] : [];
    const membership = db.prepare('SELECT family_group_id FROM family_members WHERE user_id = ?').get(userId);
    if (!membership) return [Number(userId)];
    const rows = db.prepare('SELECT user_id FROM family_members WHERE family_group_id = ?').all(membership.family_group_id);
    return rows.map(row => Number(row.user_id));
}

function resolveFamilyContext(userId) {
    const numericUserId = Number(userId);
    if (!numericUserId || !hasTable('family_groups') || !hasTable('family_members')) {
        return {
            inFamily: false,
            userId: numericUserId,
            groupId: null,
            groupName: null,
            ownerUserId: numericUserId,
            budgetOwnerId: numericUserId,
            role: 'owner',
            hiddenTotalsMode: 'exclude',
            effectivePermissions: { ...OWNER_PERMISSIONS },
            rolePermissions: normalizeRolePermissions(null),
            personalSharing: normalizePersonalSharing(null),
            members: [],
            memberMap: new Map(),
            invites: [],
        };
    }

    const membership = db.prepare(`
        SELECT fm.id AS member_id, fm.family_group_id, fm.user_id, fm.role,
               fm.permissions_override_json, fm.personal_sharing_json, fm.joined_at,
               fg.name AS group_name, fg.owner_user_id, fg.role_permissions_json,
               fg.hidden_totals_mode, fg.created_at AS group_created_at
        FROM family_members fm
        JOIN family_groups fg ON fg.id = fm.family_group_id
        WHERE fm.user_id = ?
        LIMIT 1
    `).get(numericUserId);

    if (!membership) {
        return {
            inFamily: false,
            userId: numericUserId,
            groupId: null,
            groupName: null,
            ownerUserId: numericUserId,
            budgetOwnerId: numericUserId,
            role: 'owner',
            hiddenTotalsMode: 'exclude',
            effectivePermissions: { ...OWNER_PERMISSIONS },
            rolePermissions: normalizeRolePermissions(null),
            personalSharing: normalizePersonalSharing(null),
            members: [],
            memberMap: new Map(),
            invites: [],
        };
    }

    const rolePermissions = normalizeRolePermissions(membership.role_permissions_json);
    const hiddenTotalsMode = VALID_HIDDEN_TOTALS_MODES.has(membership.hidden_totals_mode)
        ? membership.hidden_totals_mode
        : 'exclude';

    const rawMembers = db.prepare(`
        SELECT fm.id, fm.user_id, fm.role, fm.permissions_override_json, fm.personal_sharing_json, fm.joined_at,
               u.username, u.email
        FROM family_members fm
        JOIN users u ON u.id = fm.user_id
        WHERE fm.family_group_id = ?
        ORDER BY CASE fm.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, fm.joined_at ASC, fm.id ASC
    `).all(membership.family_group_id);

    const validMemberIds = new Set(rawMembers.map(m => Number(m.user_id)));
    const memberMap = new Map();
    const members = rawMembers.map(row => {
        const override = normalizePermissionsOverride(row.permissions_override_json);
        const personalSharing = normalizePersonalSharing(row.personal_sharing_json, validMemberIds);
        const effectivePermissions = computeEffectivePermissions(row.role, rolePermissions, override);
        const memberObj = {
            id: Number(row.id),
            userId: Number(row.user_id),
            username: row.username,
            role: row.role,
            joinedAt: row.joined_at,
            permissionsOverride: override,
            effectivePermissions,
            personalSharing,
        };
        memberMap.set(memberObj.userId, memberObj);
        return memberObj;
    });

    const currentMember = memberMap.get(numericUserId);
    const effectivePermissions = currentMember
        ? currentMember.effectivePermissions
        : computeEffectivePermissions(membership.role, rolePermissions, null);

    let invites = [];
    if (membership.role === 'owner' && hasTable('family_invites')) {
        const nowStr = nowIso();
        invites = db.prepare(`
            SELECT id, code, role, expires_at, created_at
            FROM family_invites
            WHERE family_group_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
            ORDER BY created_at DESC, id DESC
        `).all(membership.family_group_id, nowStr).map(inv => ({
            id: Number(inv.id),
            code: inv.code,
            role: inv.role,
            expiresAt: inv.expires_at,
            createdAt: inv.created_at,
        }));
    }

    return {
        inFamily: true,
        userId: numericUserId,
        groupId: Number(membership.family_group_id),
        groupName: membership.group_name,
        ownerUserId: Number(membership.owner_user_id),
        budgetOwnerId: Number(membership.owner_user_id),
        role: membership.role,
        hiddenTotalsMode,
        effectivePermissions,
        rolePermissions,
        personalSharing: currentMember ? currentMember.personalSharing : normalizePersonalSharing(null),
        members,
        memberMap,
        invites,
    };
}

function buildFamilyStatusPayload(ctx) {
    if (!ctx.inFamily) {
        return {
            inFamily: false,
            group: null,
            role: null,
            effectivePermissions: { ...OWNER_PERMISSIONS },
            personalSharing: normalizePersonalSharing(null),
            members: [],
            invites: [],
            maxMembers: MAX_FAMILY_MEMBERS,
        };
    }

    return {
        inFamily: true,
        group: {
            id: ctx.groupId,
            name: ctx.groupName,
            ownerUserId: ctx.ownerUserId,
            hiddenTotalsMode: ctx.hiddenTotalsMode,
            rolePermissions: ctx.rolePermissions,
        },
        role: ctx.role,
        effectivePermissions: ctx.effectivePermissions,
        personalSharing: ctx.personalSharing,
        members: ctx.members.map(m => ({
            id: m.id,
            userId: m.userId,
            username: m.username,
            role: m.role,
            joinedAt: m.joinedAt,
            isCurrentUser: m.userId === ctx.userId,
            permissionsOverride: ctx.role === 'owner' ? m.permissionsOverride : null,
            effectivePermissions: ctx.role === 'owner' || m.userId === ctx.userId ? m.effectivePermissions : null,
        })),
        invites: ctx.role === 'owner' ? ctx.invites : [],
        maxMembers: MAX_FAMILY_MEMBERS,
    };
}

function mapEntityToSharingKey(entityType) {
    switch (entityType) {
        case 'category':
        case 'income_source':
        case 'budget':
            return 'categories';
        case 'income':
            return 'incomes';
        case 'expense':
            return 'expenses';
        case 'savings_goal':
        case 'savings_transaction':
            return 'savings';
        default:
            return 'expenses';
    }
}

function canViewerSeeEntityTypeByRole(ctx, entityType) {
    const perms = ctx.effectivePermissions;
    switch (entityType) {
        case 'expense':
            return perms.expensesView !== 'none';
        case 'income':
            return perms.incomesView !== 'none';
        case 'savings_goal':
        case 'savings_transaction':
            return Boolean(perms.savingsView);
        case 'category':
            return perms.expensesView !== 'none' || perms.canAddExpenses || perms.canManageCategoriesAndBudgets;
        case 'income_source':
            return perms.incomesView !== 'none' || perms.canAddIncomes || perms.canManageCategoriesAndBudgets;
        case 'budget':
            return perms.expensesView !== 'none' || perms.canManageCategoriesAndBudgets;
        default:
            return true;
    }
}

function canUserSeeEntity(ctx, entityType, record) {
    if (!record) return false;
    if (!ctx.inFamily) return true;

    const viewerId = ctx.userId;
    const authorId = Number(record.author_user_id || ctx.budgetOwnerId);
    const visibility = normalizeVisibility(record.visibility, 'family');
    const isAuthor = authorId === viewerId;

    if (visibility === 'private') {
        return isAuthor;
    }

    if (visibility === 'personal') {
        if (isAuthor) return true;
        const authorMember = ctx.memberMap.get(authorId);
        if (!authorMember) return false;
        const sharingKey = mapEntityToSharingKey(entityType);
        const setting = authorMember.personalSharing?.[sharingKey];
        if (!setting || setting.mode === 'none') return false;
        if (setting.mode === 'selected') {
            return Array.isArray(setting.allowedUserIds) && setting.allowedUserIds.includes(viewerId);
        }
        if (setting.mode === 'all') {
            // При режиме «Вся семья» для личных записей уважаем ролевые ограничения
            // (например, если ребёнку в роли запрещены доходы — он не увидит и личный доход родителя)
            return canViewerSeeEntityTypeByRole(ctx, entityType);
        }
        return false;
    }

    // visibility === 'family'
    const perms = ctx.effectivePermissions;
    switch (entityType) {
        case 'expense':
            if (perms.expensesView === 'all') return true;
            if (perms.expensesView === 'own') return isAuthor;
            return false;
        case 'income':
            if (perms.incomesView === 'all') return true;
            if (perms.incomesView === 'own') return isAuthor;
            return false;
        case 'savings_goal':
        case 'savings_transaction':
            return Boolean(perms.savingsView);
        case 'category':
            return perms.expensesView !== 'none' || perms.canAddExpenses || perms.canManageCategoriesAndBudgets;
        case 'income_source':
            return perms.incomesView !== 'none' || perms.canAddIncomes || perms.canManageCategoriesAndBudgets;
        case 'budget':
            return perms.expensesView !== 'none' || perms.canManageCategoriesAndBudgets;
        default:
            return true;
    }
}

function canUserMutateEntity(ctx, entityType, record, action) {
    if (!ctx.inFamily) return true;

    const viewerId = ctx.userId;
    const perms = ctx.effectivePermissions;
    const visibility = normalizeVisibility(record?.visibility, 'family');

    if (action === 'create') {
        // Любой участник семьи всегда может вести свои личные/приватные категории, расходы, доходы и копилки
        if (visibility === 'personal' || visibility === 'private') {
            return true;
        }
        switch (entityType) {
            case 'expense':
                return Boolean(perms.canAddExpenses);
            case 'income':
                return Boolean(perms.canAddIncomes);
            case 'category':
            case 'income_source':
            case 'budget':
                return Boolean(perms.canManageCategoriesAndBudgets);
            case 'savings_goal':
            case 'savings_transaction':
            case 'planned':
                return Boolean(perms.canManageSavingsAndPlanned);
            default:
                return ctx.role === 'owner';
        }
    }

    // action === 'update' || action === 'delete'
    const authorId = Number(record?.author_user_id || ctx.budgetOwnerId);
    const isAuthor = authorId === viewerId;

    // Личные и приватные записи может менять/удалять ТОЛЬКО их автор (даже владелец семьи не может трогать чужие личные записи)
    if (visibility === 'personal' || visibility === 'private') {
        return isAuthor;
    }

    // Общие ('family') записи подчиняются ролевым правам
    switch (entityType) {
        case 'category':
        case 'income_source':
        case 'budget':
            return Boolean(perms.canManageCategoriesAndBudgets);
        case 'savings_goal':
        case 'savings_transaction':
        case 'planned':
            return Boolean(perms.canManageSavingsAndPlanned);
        case 'expense':
        case 'income':
            if (perms.editDeleteScope === 'all') return true;
            if (perms.editDeleteScope === 'own') return isAuthor;
            return false;
        default:
            return ctx.role === 'owner';
    }
}

function enrichRecordWithAuthor(record, ctx) {
    if (!record) return record;
    const authorId = Number(record.author_user_id || ctx.budgetOwnerId || record.user_id || 0) || null;
    let authorName = record.author_name || null;
    if (!authorName && authorId) {
        const member = ctx.memberMap?.get(authorId);
        if (member) {
            authorName = member.username;
        } else {
            const user = db.prepare('SELECT username FROM users WHERE id = ?').get(authorId);
            authorName = user?.username || null;
        }
    }
    return {
        ...record,
        author_user_id: authorId,
        author_name: authorName,
        visibility: normalizeVisibility(record.visibility, 'family'),
    };
}

function createFamilyGroup(userId, rawName) {
    const entitlements = getUserEntitlements(userId);
    if (!entitlements.features.familyAccess) {
        throw createFamilyError(
            'Создание семейной группы доступно в тарифе Семейный PRO',
            'PRO_REQUIRED',
            403
        );
    }

    const existingMembership = db.prepare('SELECT family_group_id FROM family_members WHERE user_id = ?').get(userId);
    if (existingMembership) {
        throw createFamilyError('Вы уже состоите в семейной группе', 'ALREADY_IN_FAMILY', 409);
    }

    const name = typeof rawName === 'string' && rawName.trim().length > 0
        ? rawName.trim().slice(0, 60)
        : 'Семейный бюджет';

    const createTx = db.transaction(() => {
        const timestamp = nowIso();
        const rolePermissionsJson = JSON.stringify(DEFAULT_ROLE_PERMISSIONS);
        const personalSharingJson = JSON.stringify(DEFAULT_PERSONAL_SHARING);

        const groupInfo = db.prepare(`
            INSERT INTO family_groups (name, owner_user_id, role_permissions_json, hidden_totals_mode, created_at, updated_at)
            VALUES (?, ?, ?, 'exclude', ?, ?)
        `).run(name, userId, rolePermissionsJson, timestamp, timestamp);

        const groupId = Number(groupInfo.lastInsertRowid);
        db.prepare(`
            INSERT INTO family_members (family_group_id, user_id, role, permissions_override_json, personal_sharing_json, joined_at, updated_at)
            VALUES (?, ?, 'owner', NULL, ?, ?, ?)
        `).run(groupId, userId, personalSharingJson, timestamp, timestamp);

        return groupId;
    });

    createTx();
    return resolveFamilyContext(userId);
}

function assertOwnerContext(userId) {
    const ctx = resolveFamilyContext(userId);
    if (!ctx.inFamily) {
        throw createFamilyError('Вы не состоите в семейной группе', 'NOT_IN_FAMILY', 404);
    }
    if (ctx.role !== 'owner') {
        throw createFamilyError('Эта настройка доступна только владельцу семейной группы', 'FAMILY_OWNER_ONLY', 403);
    }
    return ctx;
}

function updateFamilySettings(userId, { name, hiddenTotalsMode }) {
    const ctx = assertOwnerContext(userId);
    const sets = ['updated_at = ?'];
    const params = [nowIso()];

    if (name !== undefined) {
        if (typeof name !== 'string' || name.trim().length === 0) {
            throw createFamilyError('Название семейной группы не может быть пустым', 'INVALID_GROUP_NAME', 400);
        }
        sets.push('name = ?');
        params.push(name.trim().slice(0, 60));
    }

    if (hiddenTotalsMode !== undefined) {
        if (!VALID_HIDDEN_TOTALS_MODES.has(hiddenTotalsMode)) {
            throw createFamilyError('Некорректный режим подсчёта скрытых записей', 'INVALID_HIDDEN_TOTALS_MODE', 400);
        }
        sets.push('hidden_totals_mode = ?');
        params.push(hiddenTotalsMode);
    }

    params.push(ctx.groupId);
    db.prepare(`UPDATE family_groups SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return resolveFamilyContext(userId);
}

function updateRolePermissions(userId, payload) {
    const ctx = assertOwnerContext(userId);
    const merged = {
        partner: payload?.partner
            ? normalizePermissionSet(payload.partner, ctx.rolePermissions.partner)
            : ctx.rolePermissions.partner,
        member: payload?.member
            ? normalizePermissionSet(payload.member, ctx.rolePermissions.member)
            : ctx.rolePermissions.member,
    };

    db.prepare('UPDATE family_groups SET role_permissions_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(merged),
        nowIso(),
        ctx.groupId
    );
    return resolveFamilyContext(userId);
}

function updateMemberRoleOrPermissions(ownerUserId, targetUserId, { role, permissionsOverride }) {
    const ctx = assertOwnerContext(ownerUserId);
    const targetId = Number(targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        throw createFamilyError('Некорректный ID участника', 'INVALID_MEMBER_ID', 400);
    }
    if (targetId === ctx.ownerUserId) {
        throw createFamilyError('Нельзя изменить роль владельца группы', 'CANNOT_MODIFY_OWNER', 400);
    }

    const member = ctx.memberMap.get(targetId);
    if (!member) {
        throw createFamilyError('Участник не найден в вашей семье', 'MEMBER_NOT_FOUND', 404);
    }

    const sets = ['updated_at = ?'];
    const params = [nowIso()];

    if (role !== undefined) {
        if (!ASSIGNABLE_ROLES.has(role)) {
            throw createFamilyError('Некорректная роль участника (доступны partner или member)', 'INVALID_ROLE', 400);
        }
        sets.push('role = ?');
        params.push(role);
    }

    if (permissionsOverride !== undefined) {
        const normalized = normalizePermissionsOverride(permissionsOverride);
        sets.push('permissions_override_json = ?');
        params.push(normalized ? JSON.stringify(normalized) : null);
    }

    params.push(ctx.groupId, targetId);
    db.prepare(`UPDATE family_members SET ${sets.join(', ')} WHERE family_group_id = ? AND user_id = ?`).run(...params);
    return resolveFamilyContext(ownerUserId);
}

function updatePersonalSharing(userId, payload) {
    const ctx = resolveFamilyContext(userId);
    if (!ctx.inFamily) {
        throw createFamilyError('Вы не состоите в семейной группе', 'NOT_IN_FAMILY', 404);
    }

    const validMemberIds = new Set(ctx.members.map(m => m.userId).filter(id => id !== ctx.userId));
    const current = ctx.personalSharing;
    const next = {};
    for (const key of PERSONAL_SHARING_KEYS) {
        next[key] = payload && payload[key] !== undefined
            ? normalizePersonalSharingEntry(payload[key], validMemberIds)
            : current[key];
    }

    db.prepare(`
        UPDATE family_members
        SET personal_sharing_json = ?, updated_at = ?
        WHERE family_group_id = ? AND user_id = ?
    `).run(JSON.stringify(next), nowIso(), ctx.groupId, ctx.userId);

    return resolveFamilyContext(userId);
}

function createInvite(ownerUserId, rawRole = 'partner') {
    const ctx = assertOwnerContext(ownerUserId);
    const ownerEnt = getUserEntitlements(ownerUserId, new Date(), { skipFamilyInheritance: true });
    if (!ownerEnt.features.familyAccess) {
        throw createFamilyError(
            'Приглашение участников доступно при активной подписке Семейный PRO',
            'PRO_REQUIRED',
            403
        );
    }

    if (ctx.members.length >= MAX_FAMILY_MEMBERS) {
        throw createFamilyError(
            `В семейной группе может быть не более ${MAX_FAMILY_MEMBERS} участников`,
            'FAMILY_LIMIT_REACHED',
            409
        );
    }

    const role = ASSIGNABLE_ROLES.has(rawRole) ? rawRole : 'partner';
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

    let code = generateInviteCode();
    for (let attempt = 0; attempt < 5; attempt++) {
        const exists = db.prepare('SELECT id FROM family_invites WHERE code = ?').get(code);
        if (!exists) break;
        code = generateInviteCode();
    }

    const info = db.prepare(`
        INSERT INTO family_invites (family_group_id, code, role, created_by_user_id, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(ctx.groupId, code, role, ownerUserId, expiresAt, createdAt);

    return {
        invite: {
            id: Number(info.lastInsertRowid),
            code,
            role,
            expiresAt,
            createdAt,
        },
        ctx: resolveFamilyContext(ownerUserId),
    };
}

function revokeInvite(ownerUserId, inviteId) {
    const ctx = assertOwnerContext(ownerUserId);
    const id = Number(inviteId);
    if (!Number.isInteger(id) || id <= 0) {
        throw createFamilyError('Некорректный ID приглашения', 'INVALID_INVITE_ID', 400);
    }

    const result = db.prepare(`
        UPDATE family_invites
        SET revoked_at = ?
        WHERE id = ? AND family_group_id = ? AND used_at IS NULL AND revoked_at IS NULL
    `).run(nowIso(), id, ctx.groupId);

    if (result.changes === 0) {
        throw createFamilyError('Приглашение не найдено или уже неактивно', 'INVITE_NOT_FOUND', 404);
    }
    return resolveFamilyContext(ownerUserId);
}

function joinFamilyByCode(userId, rawCode) {
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    if (!code) {
        throw createFamilyError('Введите код приглашения', 'INVITE_CODE_REQUIRED', 400);
    }

    const joinTx = db.transaction(() => {
        const existingMembership = db.prepare('SELECT family_group_id FROM family_members WHERE user_id = ?').get(userId);
        if (existingMembership) {
            throw createFamilyError('Вы уже состоите в семейной группе. Сначала выйдите из текущей семьи.', 'ALREADY_IN_FAMILY', 409);
        }

        const invite = db.prepare(`
            SELECT fi.*, fg.owner_user_id, fg.name AS group_name
            FROM family_invites fi
            JOIN family_groups fg ON fg.id = fi.family_group_id
            WHERE fi.code = ?
            LIMIT 1
        `).get(code);

        if (!invite || invite.revoked_at || invite.used_at) {
            throw createFamilyError('Код приглашения не найден или уже использован', 'INVITE_INVALID', 404);
        }

        if (new Date(invite.expires_at).getTime() <= Date.now()) {
            throw createFamilyError('Срок действия приглашения истёк', 'INVITE_EXPIRED', 410);
        }

        const ownerEnt = getUserEntitlements(invite.owner_user_id, new Date(), { skipFamilyInheritance: true });
        if (!ownerEnt.features.familyAccess) {
            throw createFamilyError('У владельца этой семьи не активна подписка Семейный PRO', 'OWNER_PRO_REQUIRED', 403);
        }

        const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM family_members WHERE family_group_id = ?').get(invite.family_group_id);
        if (countRow.cnt >= MAX_FAMILY_MEMBERS) {
            throw createFamilyError(`В этой семье уже достигнут лимит (${MAX_FAMILY_MEMBERS} участников)`, 'FAMILY_LIMIT_REACHED', 409);
        }

        const timestamp = nowIso();
        const role = ASSIGNABLE_ROLES.has(invite.role) ? invite.role : 'member';
        db.prepare(`
            INSERT INTO family_members (family_group_id, user_id, role, permissions_override_json, personal_sharing_json, joined_at, updated_at)
            VALUES (?, ?, ?, NULL, ?, ?, ?)
        `).run(invite.family_group_id, userId, role, JSON.stringify(DEFAULT_PERSONAL_SHARING), timestamp, timestamp);

        db.prepare('UPDATE family_invites SET used_by_user_id = ?, used_at = ? WHERE id = ?').run(userId, timestamp, invite.id);
    });

    joinTx();
    return resolveFamilyContext(userId);
}

function removeMember(ownerUserId, targetUserId) {
    const ctx = assertOwnerContext(ownerUserId);
    const targetId = Number(targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        throw createFamilyError('Некорректный ID участника', 'INVALID_MEMBER_ID', 400);
    }
    if (targetId === ctx.ownerUserId) {
        throw createFamilyError('Владелец не может удалить сам себя — используйте роспуск семьи', 'CANNOT_REMOVE_OWNER', 400);
    }

    const memberIdsBefore = ctx.members.map(m => m.userId);
    const result = db.prepare('DELETE FROM family_members WHERE family_group_id = ? AND user_id = ?').run(ctx.groupId, targetId);
    if (result.changes === 0) {
        throw createFamilyError('Участник не найден в вашей семье', 'MEMBER_NOT_FOUND', 404);
    }
    return {
        ctx: resolveFamilyContext(ownerUserId),
        affectedUserIds: memberIdsBefore,
        removedUserId: targetId,
    };
}

function leaveFamilyGroup(userId) {
    const ctx = resolveFamilyContext(userId);
    if (!ctx.inFamily) {
        throw createFamilyError('Вы не состоите в семейной группе', 'NOT_IN_FAMILY', 404);
    }
    if (ctx.role === 'owner') {
        throw createFamilyError('Владелец не может покинуть семью — вы можете распустить семейную группу', 'OWNER_CANNOT_LEAVE', 400);
    }

    const memberIdsBefore = ctx.members.map(m => m.userId);
    db.prepare('DELETE FROM family_members WHERE family_group_id = ? AND user_id = ?').run(ctx.groupId, userId);
    return {
        ctx: resolveFamilyContext(userId),
        affectedUserIds: memberIdsBefore,
    };
}

function deleteFamilyGroup(ownerUserId) {
    const ctx = assertOwnerContext(ownerUserId);
    const memberIdsBefore = ctx.members.map(m => m.userId);

    const deleteTx = db.transaction(() => {
        db.prepare('DELETE FROM family_invites WHERE family_group_id = ?').run(ctx.groupId);
        db.prepare('DELETE FROM family_members WHERE family_group_id = ?').run(ctx.groupId);
        db.prepare('DELETE FROM family_groups WHERE id = ?').run(ctx.groupId);
    });
    deleteTx();

    return {
        ctx: resolveFamilyContext(ownerUserId),
        affectedUserIds: memberIdsBefore,
    };
}

// Итоги месяца с учётом ролей, личных записей и режима hidden_totals_mode ('exclude' | 'masked_row').
function computeScopedMonthSummary(ctx, monthId, savingsExpenseCategoryName) {
    const allIncomes = db.prepare('SELECT * FROM incomes WHERE month_id = ?').all(monthId);
    const allExpenses = db.prepare(`
        SELECT e.*, c.name AS category_name
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        WHERE e.month_id = ?
    `).all(monthId);
    const allSavingsTx = db.prepare(`
        SELECT st.*, sg.author_user_id AS goal_author_user_id, sg.visibility AS goal_visibility
        FROM savings_transactions st
        JOIN savings_goals sg ON sg.id = st.goal_id
        WHERE st.month_id = ? AND st.amount > 0 AND (st.is_adjustment = 0 OR st.is_adjustment IS NULL)
    `).all(monthId);

    const visibleIncomes = [];
    const hiddenIncomes = [];
    for (const inc of allIncomes) {
        if (canUserSeeEntity(ctx, 'income', inc)) {
            visibleIncomes.push(inc);
        } else {
            hiddenIncomes.push(inc);
        }
    }

    const visibleRegularExpenses = [];
    const hiddenRegularExpenses = [];
    let visibleSavingsExpensesSum = 0;
    let hiddenSavingsExpensesSum = 0;

    for (const exp of allExpenses) {
        const isSavingsHidden = exp.category_name === savingsExpenseCategoryName;
        if (isSavingsHidden) {
            if (canUserSeeEntity(ctx, 'savings_transaction', exp)) {
                visibleSavingsExpensesSum += Number(exp.amount) || 0;
            } else {
                hiddenSavingsExpensesSum += Number(exp.amount) || 0;
            }
        } else if (canUserSeeEntity(ctx, 'expense', exp)) {
            visibleRegularExpenses.push(exp);
        } else {
            hiddenRegularExpenses.push(exp);
        }
    }

    let visibleSavingsSum = 0;
    let hiddenSavingsSum = 0;
    for (const st of allSavingsTx) {
        const effectiveRecord = {
            author_user_id: st.author_user_id || st.goal_author_user_id,
            visibility: st.visibility || st.goal_visibility,
        };
        if (canUserSeeEntity(ctx, 'savings_transaction', effectiveRecord)) {
            visibleSavingsSum += Number(st.amount) || 0;
        } else {
            hiddenSavingsSum += Number(st.amount) || 0;
        }
    }

    const visibleIncomeSum = visibleIncomes.reduce((acc, row) => acc + (Number(row.amount) || 0), 0);
    const visibleRegularExpensesSum = visibleRegularExpenses.reduce((acc, row) => acc + (Number(row.amount) || 0), 0);

    const groupMaskedByAuthor = (rows) => {
        const byAuthor = new Map();
        for (const row of rows) {
            const authorId = Number(row.author_user_id || ctx.budgetOwnerId);
            const existing = byAuthor.get(authorId);
            const amount = Number(row.amount) || 0;
            if (existing) {
                existing.count += 1;
                existing.total_amount += amount;
            } else {
                const member = ctx.memberMap?.get(authorId);
                let authorName = member?.username || null;
                if (!authorName) {
                    const user = db.prepare('SELECT username FROM users WHERE id = ?').get(authorId);
                    authorName = user?.username || 'Участник';
                }
                byAuthor.set(authorId, {
                    author_user_id: authorId,
                    author_name: authorName,
                    count: 1,
                    total_amount: amount,
                });
            }
        }
        return Array.from(byAuthor.values());
    };

    const useMasked = ctx.inFamily && ctx.hiddenTotalsMode === 'masked_row';
    const allowMaskedExpenses = useMasked && ctx.effectivePermissions.expensesView !== 'none';
    const allowMaskedIncomes = useMasked && ctx.effectivePermissions.incomesView !== 'none';
    const allowMaskedSavings = useMasked && Boolean(ctx.effectivePermissions.savingsView);

    const maskedExpenses = allowMaskedExpenses ? groupMaskedByAuthor(hiddenRegularExpenses) : [];
    const maskedIncomes = allowMaskedIncomes ? groupMaskedByAuthor(hiddenIncomes) : [];
    const hiddenExpensesTotal = maskedExpenses.reduce((acc, item) => acc + item.total_amount, 0);
    const hiddenIncomesTotal = maskedIncomes.reduce((acc, item) => acc + item.total_amount, 0);

    const income = visibleIncomeSum + hiddenIncomesTotal;
    const visibleExpenses = visibleRegularExpensesSum + hiddenExpensesTotal;
    const savingsExpenses = visibleSavingsExpensesSum + (allowMaskedSavings ? hiddenSavingsExpensesSum : 0);
    const savings = visibleSavingsSum + (allowMaskedSavings ? hiddenSavingsSum : 0);
    const expenses = visibleExpenses + savingsExpenses;
    const balance = income - expenses;

    return {
        income,
        expenses,
        visibleExpenses,
        savings,
        balance,
        hiddenTotalsMode: ctx.hiddenTotalsMode,
        hiddenExpensesTotal,
        hiddenIncomesTotal,
        maskedExpenses,
        maskedIncomes,
    };
}

module.exports = {
    MAX_FAMILY_MEMBERS,
    OWNER_PERMISSIONS,
    DEFAULT_ROLE_PERMISSIONS,
    DEFAULT_PERSONAL_SHARING,
    VALID_ROLES,
    ASSIGNABLE_ROLES,
    VALID_VISIBILITY,
    VALID_HIDDEN_TOTALS_MODES,
    createFamilyError,
    normalizeVisibility,
    normalizeRolePermissions,
    normalizePermissionsOverride,
    normalizePersonalSharing,
    getFamilyMemberIds,
    resolveFamilyContext,
    buildFamilyStatusPayload,
    canUserSeeEntity,
    canUserMutateEntity,
    enrichRecordWithAuthor,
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
    computeScopedMonthSummary,
};
