const express = require('express');
const router = express.Router();

const { db, nowIso } = require('../db/connection');
const { authenticateToken, sendError } = require('../middleware/authenticate');
const {
    getOrCreateMonth,
    checkMonthAccess,
    executeIdempotent,
    recordDeletedRecord,
    clearDeletedRecord,
    getRowById,
    autoCreateRecurringRecords,
    daysInMonth,
    getFixedTemplate,
    getAutoCreatedRecord,
    materializePlannedRecord,
    getPlannedRecords,
    computePlannedAggregates,
    computeMonthTotals,
    SAVINGS_EXPENSE_CATEGORY,
    createSavingsHiddenExpense,
    deleteSavingsHiddenExpense,
    renameSavingsHiddenExpenses,
} = require('../db/helpers');
const logger = require('../logger');
const { clientSupports, MIN_VERSION_SAVINGS_GOAL_NOT_EMPTY } = require('../middleware/clientVersion');
const { getUserEntitlements } = require('../services/entitlementService');
const { requireEntitlement } = require('../middleware/requireEntitlement');
const { buildXlsxReport, buildCsvReport } = require('../services/exportService');
const {
    resolveFamilyContext,
    canUserSeeEntity,
    canUserMutateEntity,
    enrichRecordWithAuthor,
    normalizeVisibility,
    computeScopedMonthSummary,
} = require('../services/familyService');

// Retrieve broadcast logic dynamically since we mounted it in index.js
const broadcastChange = (req, userId, entity, action) => {
    const broadcast = req.app.get('broadcast');
    if (broadcast) {
        broadcast(userId, entity, action);
    }
};

function permissionDenied(message = 'Недостаточно прав для этого действия в семейном бюджете') {
    return { statusCode: 403, body: { error: message, code: 'FAMILY_PERMISSION_DENIED' } };
}

function filterPlannedForContext(ctx, planned) {
    return {
        expenses: (planned.expenses || []).filter(item => canUserSeeEntity(ctx, 'expense', item)),
        incomes: (planned.incomes || []).filter(item => canUserSeeEntity(ctx, 'income', item)),
    };
}

// Protect data routes
router.use(authenticateToken);

// 404 на PUT: нет самой изменяемой записи (удалена с другого устройства), а не связанной с ней.
// По этому коду клиент удаляет запись и у себя
const RECORD_NOT_FOUND = 'RECORD_NOT_FOUND';

// --- Категории и источники дохода (общие правила) ---
const RESERVED_CATEGORY_NAME_ERROR = `Название «${SAVINGS_EXPENSE_CATEGORY}» зарезервировано`;

function isValidName(name) {
    return typeof name === 'string' && name.trim().length > 0;
}

// Имя скрытой категории пополнений копилок занято: категория с таким именем попала бы в расчёт
// пополнений и исчезла бы из интерфейса, а при реактивации «ожила» бы сама скрытая категория
function isReservedCategoryName(name) {
    return typeof name === 'string' && name.trim() === SAVINGS_EXPENSE_CATEGORY;
}

// Повторное создание удалённой категории/источника с тем же именем восстанавливает прежнюю запись
// (вместе с её расходами/доходами и историей) с параметрами из запроса; активная возвращается как есть
function reactivateOrReturnExisting(req, ctx, table, entityType, existing, fixed, visibility) {
    if (Number(existing.is_active) === 1) {
        return { statusCode: 200, body: enrichRecordWithAuthor(existing, ctx) };
    }
    const timestamp = nowIso();
    const maxOrder = db.prepare(`SELECT MAX(sort_order) as maxOrder FROM ${table} WHERE user_id = ?`).get(ctx.budgetOwnerId);
    db.prepare(`
        UPDATE ${table}
        SET is_active = 1, sort_order = ?, is_fixed = ?, fixed_amount = ?, auto_day = ?, require_confirm = ?, visibility = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
    `).run(
        (maxOrder.maxOrder || 0) + 1,
        fixed.isFixed,
        fixed.isFixed ? fixed.fixedAmount : null,
        fixed.isFixed ? fixed.autoDay : null,
        fixed.requireConfirm,
        visibility || existing.visibility || 'family',
        timestamp,
        existing.id,
        ctx.budgetOwnerId,
    );
    clearDeletedRecord(ctx.budgetOwnerId, entityType, existing.id);
    broadcastChange(req, ctx.budgetOwnerId, entityType, 'updated');
    return { statusCode: 200, body: enrichRecordWithAuthor(getRowById(table, existing.id), ctx) };
}

function findSameNameRow(table, budgetOwnerId, name, excludeId, visibility, authorUserId) {
    if (visibility === 'family') {
        return db.prepare(
            `SELECT id, is_active FROM ${table} WHERE user_id = ? AND name = ? AND COALESCE(visibility, 'family') = 'family' AND id != ?`
        ).get(budgetOwnerId, name, excludeId);
    }
    return db.prepare(
        `SELECT id, is_active FROM ${table} WHERE user_id = ? AND author_user_id = ? AND name = ? AND visibility IN ('personal', 'private') AND id != ?`
    ).get(budgetOwnerId, authorUserId, name, excludeId);
}

function findExistingByNameAndVisibility(table, budgetOwnerId, name, visibility, authorUserId) {
    if (visibility === 'family') {
        return db.prepare(
            `SELECT * FROM ${table} WHERE user_id = ? AND name = ? AND COALESCE(visibility, 'family') = 'family'`
        ).get(budgetOwnerId, name);
    }
    return db.prepare(
        `SELECT * FROM ${table} WHERE user_id = ? AND author_user_id = ? AND name = ? AND visibility IN ('personal', 'private')`
    ).get(budgetOwnerId, authorUserId, name);
}

router.get('/deleted_records', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const { entity_type, since } = req.query;
    const filters = ['user_id = ?'];
    const params = [ctx.budgetOwnerId];

    if (typeof entity_type === 'string' && entity_type.trim() !== '') {
        filters.push('entity_type = ?');
        params.push(entity_type.trim());
    }

    if (typeof since === 'string' && since.trim() !== '') {
        filters.push('deleted_at > ?');
        params.push(since.trim());
    }

    const deletedRecords = db.prepare(`
        SELECT entity_type, entity_id, deleted_at
        FROM deleted_records
        WHERE ${filters.join(' AND ')}
        ORDER BY deleted_at ASC, id ASC
    `).all(...params);

    res.json(deletedRecords);
});

// Categories
router.get('/categories', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const includeInactive = req.query.include_inactive === '1' || req.query.include_inactive === 'true';
    const categories = includeInactive
        ? db.prepare('SELECT * FROM categories WHERE user_id = ? ORDER BY sort_order ASC, name ASC').all(ctx.budgetOwnerId)
        : db.prepare('SELECT * FROM categories WHERE user_id = ? AND is_active = 1 ORDER BY sort_order ASC, name ASC').all(ctx.budgetOwnerId);
    const visible = categories
        .filter(row => canUserSeeEntity(ctx, 'category', row))
        .map(row => enrichRecordWithAuthor(row, ctx));
    res.json(visible);
});

router.post('/categories', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, is_fixed, fixed_amount, auto_day, require_confirm, visibility: rawVisibility } = req.body;
        const visibility = normalizeVisibility(rawVisibility, 'family');

        if (!canUserMutateEntity(ctx, 'category', { visibility }, 'create')) {
            return permissionDenied('У вас нет прав на создание общих категорий. Вы можете создать личную категорию.');
        }

        if (!isValidName(name)) return { statusCode: 400, body: { error: 'name is required' } };
        if (isReservedCategoryName(name)) return { statusCode: 400, body: { error: RESERVED_CATEGORY_NAME_ERROR } };

        const isFixed = Number(is_fixed) === 1 ? 1 : 0;
        if (isFixed && (fixed_amount == null || fixed_amount <= 0)) return { statusCode: 400, body: { error: 'fixed_amount is required and must be > 0 for fixed categories' } };
        if (isFixed && (auto_day == null || auto_day < 1 || auto_day > 31)) return { statusCode: 400, body: { error: 'auto_day must be between 1 and 31 for fixed categories' } };
        const requireConfirm = isFixed && Number(require_confirm) === 1 ? 1 : 0;
        const fixed = { isFixed, fixedAmount: fixed_amount, autoDay: auto_day, requireConfirm };

        const existing = findExistingByNameAndVisibility('categories', ctx.budgetOwnerId, name, visibility, req.user.id);
        if (existing) {
            return reactivateOrReturnExisting(req, ctx, 'categories', 'category', existing, fixed, visibility);
        }

        const result = db.prepare('SELECT MAX(sort_order) as maxOrder FROM categories WHERE user_id = ?').get(ctx.budgetOwnerId);
        const nextOrder = (result.maxOrder || 0) + 1;
        const timestamp = nowIso();

        try {
            const info = db.prepare(
                'INSERT INTO categories (user_id, author_user_id, visibility, name, sort_order, is_fixed, fixed_amount, auto_day, require_confirm, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(
                ctx.budgetOwnerId, req.user.id, visibility, name, nextOrder, isFixed, isFixed ? fixed_amount : null, isFixed ? auto_day : null, requireConfirm, timestamp, timestamp
            );
            const body = enrichRecordWithAuthor(getRowById('categories', info.lastInsertRowid), ctx);
            broadcastChange(req, ctx.budgetOwnerId, 'category', 'created');
            return { statusCode: 200, body };
        } catch (err) {
            if (String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
                const row = findExistingByNameAndVisibility('categories', ctx.budgetOwnerId, name, visibility, req.user.id);
                if (row) return reactivateOrReturnExisting(req, ctx, 'categories', 'category', row, fixed, visibility);
            }
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

router.put('/categories/reorder', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { ids } = req.body;
        if (!Array.isArray(ids)) return { statusCode: 400, body: { error: 'ids array required' } };
        if (!canUserMutateEntity(ctx, 'category', { visibility: 'family' }, 'update')) {
            return permissionDenied('У вас нет прав на изменение порядка общих категорий');
        }

        const timestamp = nowIso();
        const updateStmt = db.prepare('UPDATE categories SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?');

        const transact = db.transaction((idList) => {
            idList.forEach((id, index) => {
                updateStmt.run(index, timestamp, Number(id), ctx.budgetOwnerId);
            });
        });

        try {
            transact(ids);
            broadcastChange(req, ctx.budgetOwnerId, 'category', 'updated');
            return { statusCode: 200, body: { success: true } };
        } catch (err) {
            logger.error('categories_reorder_failed', {
                requestId: req.requestId,
                userId: req.user.id,
                error: err,
            });
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

router.put('/categories/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, is_active, is_fixed, fixed_amount, auto_day, require_confirm, visibility: rawVisibility } = req.body;

        const isFixed = is_fixed != null ? (Number(is_fixed) === 1 ? 1 : 0) : undefined;
        if (isFixed === 1 && (fixed_amount == null || fixed_amount <= 0)) return { statusCode: 400, body: { error: 'fixed_amount is required and must be > 0 for fixed categories' } };
        if (isFixed === 1 && (auto_day == null || auto_day < 1 || auto_day > 31)) return { statusCode: 400, body: { error: 'auto_day must be between 1 and 31 for fixed categories' } };

        const category = db.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').get(req.params.id, ctx.budgetOwnerId);
        if (!category) return { statusCode: 404, body: { error: 'Category not found' } };
        if (!canUserMutateEntity(ctx, 'category', category, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этой категории');
        }

        const nextVisibility = rawVisibility !== undefined
            ? normalizeVisibility(rawVisibility, category.visibility || 'family')
            : normalizeVisibility(category.visibility, 'family');
        if (nextVisibility !== normalizeVisibility(category.visibility, 'family') && nextVisibility === 'family') {
            if (!canUserMutateEntity(ctx, 'category', { visibility: 'family' }, 'create')) {
                return permissionDenied('У вас нет прав делать категорию общей для семьи');
            }
        }

        const nextName = name != null ? name : category.name;
        if (name != null && name !== category.name) {
            if (!isValidName(name)) return { statusCode: 400, body: { error: 'name is required' } };
            if (isReservedCategoryName(name)) return { statusCode: 400, body: { error: RESERVED_CATEGORY_NAME_ERROR } };
        }
        if ((name != null && name !== category.name) || nextVisibility !== normalizeVisibility(category.visibility, 'family')) {
            if (findSameNameRow('categories', ctx.budgetOwnerId, nextName, category.id, nextVisibility, category.author_user_id || req.user.id)) {
                return { statusCode: 409, body: { error: 'Категория с таким названием уже существует' } };
            }
        }

        const sets = ['updated_at = ?'];
        const params = [nowIso()];

        if (name != null) { sets.push('name = ?'); params.push(name); }
        if (is_active != null) { sets.push('is_active = ?'); params.push(is_active); }
        if (rawVisibility !== undefined) { sets.push('visibility = ?'); params.push(nextVisibility); }

        if (isFixed !== undefined) {
            sets.push('is_fixed = ?', 'fixed_amount = ?', 'auto_day = ?', 'require_confirm = ?');
            params.push(isFixed, isFixed ? fixed_amount : null, isFixed ? auto_day : null, isFixed && Number(require_confirm) === 1 ? 1 : 0);
        }

        params.push(req.params.id, ctx.budgetOwnerId);
        const result = db.prepare(`UPDATE categories SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
        if (result.changes === 0) return { statusCode: 404, body: { error: 'Category not found' } };
        if (is_active != null && Number(is_active) !== 0) {
            clearDeletedRecord(ctx.budgetOwnerId, 'category', Number(req.params.id));
        }
        const body = enrichRecordWithAuthor(getRowById('categories', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'category', 'updated');
        return { statusCode: 200, body };
    });
});

router.delete('/categories/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const category = db.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').get(req.params.id, ctx.budgetOwnerId);
        if (!category) return { statusCode: 404, body: { error: 'Category not found' } };
        if (!canUserMutateEntity(ctx, 'category', category, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этой категории');
        }
        const timestamp = nowIso();
        db.prepare('UPDATE categories SET is_active = 0, updated_at = ? WHERE id = ? AND user_id = ?').run(timestamp, req.params.id, ctx.budgetOwnerId);
        recordDeletedRecord(ctx.budgetOwnerId, 'category', Number(req.params.id), timestamp);
        const body = enrichRecordWithAuthor(getRowById('categories', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'category', 'deleted');
        return { statusCode: 200, body };
    });
});

// Income Sources
router.get('/income_sources', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const includeInactive = req.query.include_inactive === '1' || req.query.include_inactive === 'true';
    const sources = includeInactive
        ? db.prepare('SELECT * FROM income_sources WHERE user_id = ? ORDER BY sort_order ASC, id ASC').all(ctx.budgetOwnerId)
        : db.prepare('SELECT * FROM income_sources WHERE user_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC').all(ctx.budgetOwnerId);
    const visible = sources
        .filter(row => canUserSeeEntity(ctx, 'income_source', row))
        .map(row => enrichRecordWithAuthor(row, ctx));
    res.json(visible);
});

router.post('/income_sources', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, is_fixed, fixed_amount, auto_day, require_confirm, visibility: rawVisibility } = req.body;
        const visibility = normalizeVisibility(rawVisibility, 'family');

        if (!canUserMutateEntity(ctx, 'income_source', { visibility }, 'create')) {
            return permissionDenied('У вас нет прав на создание общих источников дохода. Вы можете создать личный источник.');
        }

        if (!isValidName(name)) return { statusCode: 400, body: { error: 'name is required' } };

        const isFixed = Number(is_fixed) === 1 ? 1 : 0;
        if (isFixed && (fixed_amount == null || fixed_amount <= 0)) return { statusCode: 400, body: { error: 'fixed_amount is required and must be > 0 for fixed income sources' } };
        if (isFixed && (auto_day == null || auto_day < 1 || auto_day > 31)) return { statusCode: 400, body: { error: 'auto_day must be between 1 and 31 for fixed income sources' } };
        const requireConfirm = isFixed && Number(require_confirm) === 1 ? 1 : 0;
        const fixed = { isFixed, fixedAmount: fixed_amount, autoDay: auto_day, requireConfirm };

        try {
            const existing = findExistingByNameAndVisibility('income_sources', ctx.budgetOwnerId, name, visibility, req.user.id);
            if (existing) {
                return reactivateOrReturnExisting(req, ctx, 'income_sources', 'income_source', existing, fixed, visibility);
            }

            const result = db.prepare('SELECT MAX(sort_order) as maxOrder FROM income_sources WHERE user_id = ?').get(ctx.budgetOwnerId);
            const nextOrder = (result.maxOrder || 0) + 1;
            const timestamp = nowIso();

            const stmt = db.prepare(
                'INSERT INTO income_sources (user_id, author_user_id, visibility, name, sort_order, is_fixed, fixed_amount, auto_day, require_confirm, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            const insertResult = stmt.run(
                ctx.budgetOwnerId, req.user.id, visibility, name, nextOrder, isFixed, isFixed ? fixed_amount : null, isFixed ? auto_day : null, requireConfirm, timestamp, timestamp
            );
            const body = enrichRecordWithAuthor(getRowById('income_sources', insertResult.lastInsertRowid), ctx);
            broadcastChange(req, ctx.budgetOwnerId, 'income_source', 'created');
            return { statusCode: 200, body };
        } catch (err) {
            if (String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
                const row = findExistingByNameAndVisibility('income_sources', ctx.budgetOwnerId, name, visibility, req.user.id);
                if (row) return reactivateOrReturnExisting(req, ctx, 'income_sources', 'income_source', row, fixed, visibility);
            }
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

router.put('/income_sources/reorder', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { ids } = req.body;
        if (!Array.isArray(ids)) return { statusCode: 400, body: { error: 'ids array required' } };
        if (!canUserMutateEntity(ctx, 'income_source', { visibility: 'family' }, 'update')) {
            return permissionDenied('У вас нет прав на изменение порядка общих источников дохода');
        }

        const timestamp = nowIso();
        const updateStmt = db.prepare('UPDATE income_sources SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?');

        const transact = db.transaction((idList) => {
            idList.forEach((id, index) => {
                updateStmt.run(index, timestamp, Number(id), ctx.budgetOwnerId);
            });
        });

        try {
            transact(ids);
            broadcastChange(req, ctx.budgetOwnerId, 'income_source', 'updated');
            return { statusCode: 200, body: { success: true } };
        } catch (err) {
            logger.error('income_sources_reorder_failed', {
                requestId: req.requestId,
                userId: req.user.id,
                error: err,
            });
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

router.put('/income_sources/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, is_active, is_fixed, fixed_amount, auto_day, require_confirm, visibility: rawVisibility } = req.body;
        const { id } = req.params;

        const isFixed = is_fixed != null ? (Number(is_fixed) === 1 ? 1 : 0) : undefined;
        if (isFixed === 1 && (fixed_amount == null || fixed_amount <= 0)) return { statusCode: 400, body: { error: 'fixed_amount is required and must be > 0 for fixed income sources' } };
        if (isFixed === 1 && (auto_day == null || auto_day < 1 || auto_day > 31)) return { statusCode: 400, body: { error: 'auto_day must be between 1 and 31 for fixed income sources' } };

        const source = db.prepare('SELECT * FROM income_sources WHERE id = ? AND user_id = ?').get(id, ctx.budgetOwnerId);
        if (!source) return { statusCode: 404, body: { error: 'Income source not found' } };
        if (!canUserMutateEntity(ctx, 'income_source', source, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этого источника дохода');
        }

        const currentVisibility = normalizeVisibility(source.visibility, 'family');
        const nextVisibility = rawVisibility !== undefined ? normalizeVisibility(rawVisibility, currentVisibility) : currentVisibility;
        if (nextVisibility !== currentVisibility && nextVisibility === 'family') {
            if (!canUserMutateEntity(ctx, 'income_source', { visibility: 'family' }, 'create')) {
                return permissionDenied('У вас нет прав делать источник дохода общим для семьи');
            }
        }

        const isRename = name != null && name !== source.name;
        const nextName = name != null ? name : source.name;
        if (isRename && !isValidName(name)) {
            return { statusCode: 400, body: { error: 'name is required' } };
        }
        if (isRename || nextVisibility !== currentVisibility) {
            if (findSameNameRow('income_sources', ctx.budgetOwnerId, nextName, source.id, nextVisibility, source.author_user_id || req.user.id)) {
                return { statusCode: 409, body: { error: 'Источник дохода с таким названием уже существует' } };
            }
        }

        try {
            const timestamp = nowIso();
            const sets = ['updated_at = ?'];
            const params = [timestamp];

            if (name != null) { sets.push('name = ?'); params.push(name); }
            if (is_active != null) { sets.push('is_active = ?'); params.push(is_active); }
            if (rawVisibility !== undefined) { sets.push('visibility = ?'); params.push(nextVisibility); }

            if (isFixed !== undefined) {
                sets.push('is_fixed = ?', 'fixed_amount = ?', 'auto_day = ?', 'require_confirm = ?');
                params.push(isFixed, isFixed ? fixed_amount : null, isFixed ? auto_day : null, isFixed && Number(require_confirm) === 1 ? 1 : 0);
            }

            params.push(id, ctx.budgetOwnerId);
            let renamedIncomes = 0;
            const update = db.transaction(() => {
                db.prepare(`UPDATE income_sources SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
                if (isRename) {
                    if (currentVisibility === 'family') {
                        renamedIncomes = db.prepare(`
                            UPDATE incomes SET source = ?, updated_at = ?
                            WHERE source = ? AND COALESCE(visibility, 'family') = 'family' AND month_id IN (SELECT id FROM months WHERE user_id = ?)
                        `).run(name, timestamp, source.name, ctx.budgetOwnerId).changes;
                    } else {
                        renamedIncomes = db.prepare(`
                            UPDATE incomes SET source = ?, updated_at = ?
                            WHERE source = ? AND author_user_id = ? AND visibility IN ('personal', 'private') AND month_id IN (SELECT id FROM months WHERE user_id = ?)
                        `).run(name, timestamp, source.name, source.author_user_id || req.user.id, ctx.budgetOwnerId).changes;
                    }
                }
            });
            update();
            if (renamedIncomes > 0) {
                broadcastChange(req, ctx.budgetOwnerId, 'income', 'updated');
            }
            if (is_active != null && Number(is_active) !== 0) {
                clearDeletedRecord(ctx.budgetOwnerId, 'income_source', Number(id));
            }
            const body = enrichRecordWithAuthor(getRowById('income_sources', id), ctx);
            broadcastChange(req, ctx.budgetOwnerId, 'income_source', 'updated');
            return { statusCode: 200, body };
        } catch (err) {
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

router.delete('/income_sources/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { id } = req.params;
        const source = db.prepare('SELECT * FROM income_sources WHERE id = ? AND user_id = ?').get(id, ctx.budgetOwnerId);
        if (!source) return { statusCode: 404, body: { error: 'Income source not found' } };
        if (!canUserMutateEntity(ctx, 'income_source', source, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этого источника дохода');
        }
        try {
            const timestamp = nowIso();
            db.prepare('UPDATE income_sources SET is_active = 0, updated_at = ? WHERE id = ? AND user_id = ?').run(timestamp, id, ctx.budgetOwnerId);
            recordDeletedRecord(ctx.budgetOwnerId, 'income_source', Number(id), timestamp);
            const body = enrichRecordWithAuthor(getRowById('income_sources', id), ctx);
            broadcastChange(req, ctx.budgetOwnerId, 'income_source', 'deleted');
            return { statusCode: 200, body };
        } catch (err) {
            return { statusCode: 500, body: { error: err.message } };
        }
    });
});

// Months
router.get('/months', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const months = db.prepare('SELECT * FROM months WHERE user_id = ? ORDER BY year DESC, month DESC').all(ctx.budgetOwnerId);
    res.json(months);
});

router.post('/months/ensure', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { year, month } = req.body;
        const id = getOrCreateMonth(ctx.budgetOwnerId, year, month);
        autoCreateRecurringRecords(ctx.budgetOwnerId, id, (userId, entity, action) => {
            broadcastChange(req, userId, entity, action);
        });
        return { statusCode: 200, body: getRowById('months', id) };
    });
});

// Incomes
router.get('/months/:monthId/incomes', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    if (!checkMonthAccess(ctx.budgetOwnerId, req.params.monthId)) return res.status(403).json({ error: 'Access denied' });

    const incomes = db.prepare('SELECT * FROM incomes WHERE month_id = ?').all(req.params.monthId);
    const visible = incomes
        .filter(row => canUserSeeEntity(ctx, 'income', row))
        .map(row => enrichRecordWithAuthor(row, ctx));
    res.json(visible);
});

router.post('/incomes', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { month_id, source, amount, date, visibility: rawVisibility } = req.body;

        if (!checkMonthAccess(ctx.budgetOwnerId, month_id)) return { statusCode: 403, body: { error: 'Access denied' } };

        let defaultVisibility = 'family';
        const personalSource = db.prepare(
            "SELECT visibility FROM income_sources WHERE user_id = ? AND author_user_id = ? AND name = ? AND visibility IN ('personal', 'private') AND is_active = 1 LIMIT 1"
        ).get(ctx.budgetOwnerId, req.user.id, source);
        if (personalSource) {
            defaultVisibility = normalizeVisibility(personalSource.visibility, 'personal');
        }
        const visibility = rawVisibility !== undefined
            ? normalizeVisibility(rawVisibility, defaultVisibility)
            : defaultVisibility;

        if (!canUserMutateEntity(ctx, 'income', { visibility }, 'create')) {
            return permissionDenied('У вас нет прав на добавление общих доходов. Вы можете добавить личный доход.');
        }

        const timestamp = nowIso();
        const info = db.prepare(
            'INSERT INTO incomes (month_id, author_user_id, visibility, source, amount, date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(month_id, req.user.id, visibility, source, amount, date, timestamp, timestamp);
        const body = enrichRecordWithAuthor(getRowById('incomes', info.lastInsertRowid), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'income', 'created');
        return { statusCode: 200, body };
    });
});

router.put('/incomes/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { amount, visibility: rawVisibility } = req.body;
        const income = db.prepare('SELECT * FROM incomes WHERE id = ?').get(req.params.id);
        if (!income) return { statusCode: 404, body: { error: 'Income not found', code: RECORD_NOT_FOUND } };
        if (!checkMonthAccess(ctx.budgetOwnerId, income.month_id)) return { statusCode: 403, body: { error: 'Access denied' } };
        if (!canUserMutateEntity(ctx, 'income', income, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этого дохода');
        }

        const currentVis = normalizeVisibility(income.visibility, 'family');
        const nextVis = rawVisibility !== undefined ? normalizeVisibility(rawVisibility, currentVis) : currentVis;
        if (nextVis !== currentVis && nextVis === 'family' && !canUserMutateEntity(ctx, 'income', { visibility: 'family' }, 'create')) {
            return permissionDenied('У вас нет прав переводить доход в общий бюджет');
        }

        db.prepare('UPDATE incomes SET amount = ?, visibility = ?, updated_at = ? WHERE id = ?').run(amount, nextVis, nowIso(), req.params.id);
        const body = enrichRecordWithAuthor(getRowById('incomes', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'income', 'updated');
        return { statusCode: 200, body };
    });
});

router.delete('/incomes/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const income = db.prepare('SELECT * FROM incomes WHERE id = ?').get(req.params.id);
        if (!income) return { statusCode: 404, body: { error: 'Income not found' } };
        if (!checkMonthAccess(ctx.budgetOwnerId, income.month_id)) return { statusCode: 403, body: { error: 'Access denied' } };
        if (!canUserMutateEntity(ctx, 'income', income, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этого дохода');
        }

        recordDeletedRecord(ctx.budgetOwnerId, 'income', income.id);
        db.prepare('DELETE FROM incomes WHERE id = ?').run(req.params.id);
        broadcastChange(req, ctx.budgetOwnerId, 'income', 'deleted');
        return { statusCode: 200, body: { success: true, id: income.id } };
    });
});

// Expenses
router.get('/months/:monthId/expenses', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    if (!checkMonthAccess(ctx.budgetOwnerId, req.params.monthId)) return res.status(403).json({ error: 'Access denied' });

    const expenses = db.prepare(`
        SELECT e.*, c.name as category_name
        FROM expenses e
        JOIN categories c ON e.category_id = c.id
        WHERE e.month_id = ?
    `).all(req.params.monthId);
    const visible = expenses
        .filter(row => {
            if (row.category_name === SAVINGS_EXPENSE_CATEGORY) {
                return canUserSeeEntity(ctx, 'savings_transaction', row);
            }
            return canUserSeeEntity(ctx, 'expense', row);
        })
        .map(row => enrichRecordWithAuthor(row, ctx));
    res.json(visible);
});

router.post('/expenses', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { month_id, category_id, amount, date, comment, visibility: rawVisibility } = req.body;

        if (!checkMonthAccess(ctx.budgetOwnerId, month_id)) return { statusCode: 403, body: { error: 'Access denied' } };

        const category = db.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').get(category_id, ctx.budgetOwnerId);
        if (!category || !canUserSeeEntity(ctx, 'category', category)) {
            return { statusCode: 400, body: { error: 'Invalid category' } };
        }

        const catVisibility = normalizeVisibility(category.visibility, 'family');
        const defaultVisibility = catVisibility !== 'family' ? catVisibility : 'family';
        const visibility = rawVisibility !== undefined
            ? normalizeVisibility(rawVisibility, defaultVisibility)
            : defaultVisibility;

        if (!canUserMutateEntity(ctx, 'expense', { visibility }, 'create')) {
            return permissionDenied('У вас нет прав на добавление общих расходов. Вы можете добавить личный расход.');
        }

        const timestamp = nowIso();
        const info = db.prepare(
            'INSERT INTO expenses (month_id, author_user_id, visibility, category_id, amount, date, comment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(month_id, req.user.id, visibility, category_id, amount, date, comment || '', timestamp, timestamp);
        const body = enrichRecordWithAuthor(getRowById('expenses', info.lastInsertRowid), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'expense', 'created');
        return { statusCode: 200, body };
    });
});

router.put('/expenses/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { amount, comment, visibility: rawVisibility } = req.body;

        const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id);
        if (!expense) return { statusCode: 404, body: { error: 'Expense not found', code: RECORD_NOT_FOUND } };
        if (!checkMonthAccess(ctx.budgetOwnerId, expense.month_id)) return { statusCode: 403, body: { error: 'Access denied' } };
        if (!canUserMutateEntity(ctx, 'expense', expense, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этого расхода');
        }

        const currentVis = normalizeVisibility(expense.visibility, 'family');
        const nextVis = rawVisibility !== undefined ? normalizeVisibility(rawVisibility, currentVis) : currentVis;
        if (nextVis !== currentVis && nextVis === 'family' && !canUserMutateEntity(ctx, 'expense', { visibility: 'family' }, 'create')) {
            return permissionDenied('У вас нет прав переводить расход в общий бюджет');
        }

        if (comment !== undefined) {
            db.prepare('UPDATE expenses SET amount = ?, comment = ?, visibility = ?, updated_at = ? WHERE id = ?').run(amount, comment ?? null, nextVis, nowIso(), req.params.id);
        } else {
            db.prepare('UPDATE expenses SET amount = ?, visibility = ?, updated_at = ? WHERE id = ?').run(amount, nextVis, nowIso(), req.params.id);
        }
        const body = enrichRecordWithAuthor(getRowById('expenses', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'expense', 'updated');
        return { statusCode: 200, body };
    });
});

router.delete('/expenses/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id);
        if (!expense) return { statusCode: 404, body: { error: 'Expense not found' } };
        if (!checkMonthAccess(ctx.budgetOwnerId, expense.month_id)) return { statusCode: 403, body: { error: 'Access denied' } };
        if (!canUserMutateEntity(ctx, 'expense', expense, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этого расхода');
        }

        recordDeletedRecord(ctx.budgetOwnerId, 'expense', expense.id);
        db.prepare('DELETE FROM expenses WHERE id = ?').run(req.params.id);
        broadcastChange(req, ctx.budgetOwnerId, 'expense', 'deleted');
        return { statusCode: 200, body: { success: true, id: expense.id } };
    });
});

// Budgets (Limits)
router.get('/months/:monthId/budgets', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    if (!checkMonthAccess(ctx.budgetOwnerId, req.params.monthId)) return res.status(403).json({ error: 'Access denied' });

    const budgets = db.prepare(`
        SELECT b.*, c.name as category_name, c.author_user_id as category_author_user_id, c.visibility as category_visibility
        FROM budgets b
        JOIN categories c ON b.category_id = c.id
        WHERE b.month_id = ?
    `).all(req.params.monthId);

    const visible = budgets
        .filter(b => {
            const catRec = { author_user_id: b.category_author_user_id, visibility: b.category_visibility };
            return canUserSeeEntity(ctx, 'budget', catRec) && canUserSeeEntity(ctx, 'category', catRec);
        })
        .map(({ category_author_user_id, category_visibility, ...rest }) => rest);
    res.json(visible);
});

router.post('/budgets', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { month_id, category_id, limit_amount } = req.body;

        if (!checkMonthAccess(ctx.budgetOwnerId, month_id)) return { statusCode: 403, body: { error: 'Access denied' } };

        const category = db.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').get(category_id, ctx.budgetOwnerId);
        if (!category) return { statusCode: 400, body: { error: 'Invalid category' } };
        if (!canUserMutateEntity(ctx, 'budget', category, 'update')) {
            return permissionDenied('У вас нет прав на изменение лимитов для этой категории');
        }

        const existing = db.prepare('SELECT id FROM budgets WHERE month_id = ? AND category_id = ?').get(month_id, category_id);
        let body;

        if (existing) {
            db.prepare('UPDATE budgets SET limit_amount = ?, updated_at = ? WHERE id = ?').run(limit_amount, nowIso(), existing.id);
            body = getRowById('budgets', existing.id);
        } else {
            const timestamp = nowIso();
            const info = db.prepare('INSERT INTO budgets (month_id, category_id, limit_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(month_id, category_id, limit_amount, timestamp, timestamp);
            body = getRowById('budgets', info.lastInsertRowid);
        }

        broadcastChange(req, ctx.budgetOwnerId, 'budget', 'updated');
        return { statusCode: 200, body };
    });
});

// Savings
router.get('/savings_goals', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const goals = db.prepare('SELECT * FROM savings_goals WHERE user_id = ?').all(ctx.budgetOwnerId);
    const visible = goals
        .filter(g => canUserSeeEntity(ctx, 'savings_goal', g))
        .map(g => enrichRecordWithAuthor(g, ctx));
    res.json(visible);
});

router.post('/savings_goals', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, target_amount, visibility: rawVisibility } = req.body;
        const visibility = normalizeVisibility(rawVisibility, 'family');
        if (!canUserMutateEntity(ctx, 'savings_goal', { visibility }, 'create')) {
            return permissionDenied('У вас нет прав на создание общих копилок. Вы можете создать личную копилку.');
        }
        const timestamp = nowIso();
        const info = db.prepare(
            'INSERT INTO savings_goals (user_id, author_user_id, visibility, name, target_amount, current_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
        ).run(ctx.budgetOwnerId, req.user.id, visibility, name, target_amount || 0, timestamp, timestamp);
        const body = enrichRecordWithAuthor(getRowById('savings_goals', info.lastInsertRowid), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'savings_goal', 'created');
        return { statusCode: 200, body };
    });
});

router.put('/savings_goals/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { name, target_amount, current_amount, visibility: rawVisibility } = req.body;

        const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(req.params.id, ctx.budgetOwnerId);
        if (!goal) return { statusCode: 404, body: { error: 'Goal not found', code: RECORD_NOT_FOUND } };
        if (!canUserMutateEntity(ctx, 'savings_goal', goal, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этой копилки');
        }
        if (name !== undefined && !isValidName(name)) return { statusCode: 400, body: { error: 'name is required' } };

        const currentVis = normalizeVisibility(goal.visibility, 'family');
        const nextVis = rawVisibility !== undefined ? normalizeVisibility(rawVisibility, currentVis) : currentVis;
        if (nextVis !== currentVis && nextVis === 'family' && !canUserMutateEntity(ctx, 'savings_goal', { visibility: 'family' }, 'create')) {
            return permissionDenied('У вас нет прав делать копилку общей для семьи');
        }

        const updates = [];
        const values = [];

        if (name !== undefined) {
            updates.push('name = ?');
            values.push(name);
        }
        if (target_amount !== undefined && target_amount !== null) {
            updates.push('target_amount = ?');
            values.push(target_amount);
        }
        if (current_amount !== undefined && current_amount !== null) {
            updates.push('current_amount = ?');
            values.push(current_amount);
        }
        if (rawVisibility !== undefined) {
            updates.push('visibility = ?');
            values.push(nextVis);
        }

        if (updates.length === 0) {
            return { statusCode: 200, body: enrichRecordWithAuthor(getRowById('savings_goals', req.params.id), ctx) };
        }

        const timestamp = nowIso();
        updates.push('updated_at = ?');
        values.push(timestamp);
        const sql = `UPDATE savings_goals SET ${updates.join(', ')} WHERE id = ?`;
        let renamedExpenses = 0;
        const update = db.transaction(() => {
            db.prepare(sql).run(...values, req.params.id);
            if (rawVisibility !== undefined && nextVis !== currentVis) {
                db.prepare('UPDATE savings_transactions SET visibility = ?, updated_at = ? WHERE goal_id = ?').run(nextVis, timestamp, goal.id);
            }
            if (name !== undefined && name !== goal.name) {
                renamedExpenses = renameSavingsHiddenExpenses(ctx.budgetOwnerId, goal.id, goal.name, name, timestamp);
            }
        });
        update();
        const body = enrichRecordWithAuthor(getRowById('savings_goals', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'savings_goal', 'updated');
        if (renamedExpenses > 0) {
            broadcastChange(req, ctx.budgetOwnerId, 'expense', 'updated');
        }
        return { statusCode: 200, body };
    });
});

router.delete('/savings_goals/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(req.params.id, ctx.budgetOwnerId);
        if (!goal) return { statusCode: 404, body: { error: 'Goal not found' } };
        if (!canUserMutateEntity(ctx, 'savings_goal', goal, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этой копилки');
        }
        const isNotEmpty = Math.abs(Number(goal.current_amount) || 0) >= 0.005;
        if (isNotEmpty) {
            if (clientSupports(req, MIN_VERSION_SAVINGS_GOAL_NOT_EMPTY)) {
                return { statusCode: 409, body: { error: 'Нельзя удалить копилку с ненулевым балансом: сначала выведите или переведите средства', code: 'SAVINGS_GOAL_NOT_EMPTY' } };
            }
            logger.info('savings_goal_deleted_by_legacy_client', { userId: req.user.id, goalId: goal.id, appVersion: req.get('x-app-version') ?? null });
        }

        const remove = db.transaction(() => {
            const deletedAt = nowIso();
            const transactions = db.prepare('SELECT id FROM savings_transactions WHERE goal_id = ?').all(req.params.id);
            transactions.forEach((transaction) => {
                recordDeletedRecord(ctx.budgetOwnerId, 'savings_transaction', transaction.id, deletedAt);
            });
            recordDeletedRecord(ctx.budgetOwnerId, 'savings_goal', goal.id, deletedAt);
            db.prepare('DELETE FROM savings_transactions WHERE goal_id = ?').run(req.params.id);
            db.prepare('DELETE FROM savings_goals WHERE id = ?').run(req.params.id);
        });
        remove();
        broadcastChange(req, ctx.budgetOwnerId, 'savings_goal', 'deleted');
        return { statusCode: 200, body: { success: true, id: goal.id } };
    });
});

router.post('/savings_transactions', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { goal_id, amount, date, month_id } = req.body;

        const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(goal_id, ctx.budgetOwnerId);
        if (!goal) return { statusCode: 404, body: { error: 'Goal not found' } };

        const goalVis = normalizeVisibility(goal.visibility, 'family');
        if (goalVis !== 'family' && Number(goal.author_user_id || ctx.budgetOwnerId) !== req.user.id) {
            return permissionDenied('У вас нет прав на операции с чужой личной копилкой');
        }
        if (!canUserMutateEntity(ctx, 'savings_transaction', goal, 'create')) {
            return permissionDenied('У вас нет прав на операции с общими копилками');
        }

        if (month_id && !checkMonthAccess(ctx.budgetOwnerId, month_id)) {
            return { statusCode: 403, body: { error: 'Access denied to month' } };
        }

        const transact = db.transaction(() => {
            const timestamp = nowIso();
            const info = db.prepare(
                'INSERT INTO savings_transactions (goal_id, author_user_id, visibility, amount, date, month_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(goal_id, req.user.id, goalVis, amount, date, month_id, timestamp, timestamp);

            db.prepare('UPDATE savings_goals SET current_amount = current_amount + ?, updated_at = ? WHERE id = ?').run(amount, timestamp, goal_id);

            if (amount > 0 && month_id) {
                createSavingsHiddenExpense(
                    ctx.budgetOwnerId,
                    { monthId: month_id, amount, date, goalName: goal.name, authorUserId: req.user.id, visibility: goalVis },
                    timestamp
                );
            }

            return info;
        });

        const info = transact();
        const body = enrichRecordWithAuthor(getRowById('savings_transactions', info.lastInsertRowid), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'savings_transaction', 'created');
        return { statusCode: 200, body };
    });
});

router.delete('/savings_transactions/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const transaction = db.prepare(`
            SELECT st.*, sg.user_id, sg.name as goal_name, sg.author_user_id as goal_author_user_id, sg.visibility as goal_visibility
            FROM savings_transactions st
            JOIN savings_goals sg ON st.goal_id = sg.id
            WHERE st.id = ? AND sg.user_id = ?
        `).get(req.params.id, ctx.budgetOwnerId);

        if (!transaction) return { statusCode: 404, body: { error: 'Savings transaction not found' } };
        const effectiveTx = {
            author_user_id: transaction.author_user_id || transaction.goal_author_user_id,
            visibility: transaction.visibility || transaction.goal_visibility,
        };
        if (!canUserMutateEntity(ctx, 'savings_transaction', effectiveTx, 'delete')) {
            return permissionDenied('У вас нет прав на удаление этой операции по копилке');
        }

        const transact = db.transaction(() => {
            const timestamp = nowIso();

            db.prepare('UPDATE savings_goals SET current_amount = current_amount - ?, updated_at = ? WHERE id = ?').run(transaction.amount, timestamp, transaction.goal_id);
            deleteSavingsHiddenExpense(ctx.budgetOwnerId, transaction, transaction.goal_name, timestamp);

            recordDeletedRecord(ctx.budgetOwnerId, 'savings_transaction', transaction.id, timestamp);
            db.prepare('DELETE FROM savings_transactions WHERE id = ?').run(req.params.id);
        });

        transact();
        broadcastChange(req, ctx.budgetOwnerId, 'savings_transaction', 'deleted');
        return { statusCode: 200, body: { success: true, id: transaction.id } };
    });
});

router.put('/savings_transactions/:id', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolveFamilyContext(req.user.id);
        const { goal_id, amount, date, month_id } = req.body;

        const existingTransaction = db.prepare(`
            SELECT st.*, sg.user_id, sg.name as goal_name, sg.author_user_id as goal_author_user_id, sg.visibility as goal_visibility
            FROM savings_transactions st
            JOIN savings_goals sg ON st.goal_id = sg.id
            WHERE st.id = ? AND sg.user_id = ?
        `).get(req.params.id, ctx.budgetOwnerId);

        if (!existingTransaction) {
            return { statusCode: 404, body: { error: 'Savings transaction not found', code: RECORD_NOT_FOUND } };
        }
        const effectiveTx = {
            author_user_id: existingTransaction.author_user_id || existingTransaction.goal_author_user_id,
            visibility: existingTransaction.visibility || existingTransaction.goal_visibility,
        };
        if (!canUserMutateEntity(ctx, 'savings_transaction', effectiveTx, 'update')) {
            return permissionDenied('У вас нет прав на редактирование этой операции по копилке');
        }

        const nextGoalId = goal_id ?? existingTransaction.goal_id;
        const nextAmount = amount ?? existingTransaction.amount;
        const nextDate = date ?? existingTransaction.date;
        const nextMonthId = month_id != null ? month_id : existingTransaction.month_id;

        const nextGoal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(nextGoalId, ctx.budgetOwnerId);
        if (!nextGoal) {
            return { statusCode: 404, body: { error: 'Goal not found' } };
        }
        const nextGoalVis = normalizeVisibility(nextGoal.visibility, 'family');
        if (nextGoalVis !== 'family' && Number(nextGoal.author_user_id || ctx.budgetOwnerId) !== req.user.id) {
            return permissionDenied('У вас нет прав на перевод средств в чужую личную копилку');
        }

        if (nextMonthId && !checkMonthAccess(ctx.budgetOwnerId, nextMonthId)) {
            return { statusCode: 403, body: { error: 'Access denied to month' } };
        }

        const transact = db.transaction(() => {
            const timestamp = nowIso();

            db.prepare('UPDATE savings_goals SET current_amount = current_amount - ?, updated_at = ? WHERE id = ?').run(
                existingTransaction.amount,
                timestamp,
                existingTransaction.goal_id
            );

            deleteSavingsHiddenExpense(ctx.budgetOwnerId, existingTransaction, existingTransaction.goal_name, timestamp);

            db.prepare(`
                UPDATE savings_transactions
                SET goal_id = ?, amount = ?, date = ?, month_id = ?, visibility = ?, updated_at = ?
                WHERE id = ?
            `).run(nextGoalId, nextAmount, nextDate, nextMonthId, nextGoalVis, timestamp, req.params.id);

            db.prepare('UPDATE savings_goals SET current_amount = current_amount + ?, updated_at = ? WHERE id = ?').run(
                nextAmount,
                timestamp,
                nextGoalId
            );

            if (nextAmount > 0 && nextMonthId) {
                createSavingsHiddenExpense(
                    ctx.budgetOwnerId,
                    {
                        monthId: nextMonthId,
                        amount: nextAmount,
                        date: nextDate,
                        goalName: nextGoal.name,
                        authorUserId: existingTransaction.author_user_id || req.user.id,
                        visibility: nextGoalVis,
                    },
                    timestamp
                );
            }
        });

        transact();
        const body = enrichRecordWithAuthor(getRowById('savings_transactions', req.params.id), ctx);
        broadcastChange(req, ctx.budgetOwnerId, 'savings_transaction', 'updated');
        return { statusCode: 200, body };
    });
});

router.get('/savings_transactions/:goalId', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(req.params.goalId, ctx.budgetOwnerId);
    if (!goal || !canUserSeeEntity(ctx, 'savings_goal', goal)) return res.status(404).json({ error: 'Goal not found' });

    const transactions = db.prepare('SELECT * FROM savings_transactions WHERE goal_id = ? ORDER BY date DESC')
        .all(req.params.goalId)
        .map(tx => enrichRecordWithAuthor(tx, ctx));
    res.json(transactions);
});

// Planned: виртуальный план-слой регулярных платежей (ещё не материализованные
// фиксированные категории/источники месяца). Ничего не хранится, кроме исключений
// в planned_overrides (пропуск / override суммы или дня на конкретный месяц).
const PLANNED_TEMPLATE_TYPES = ['category', 'income_source'];

// Общие проверки planned-роутов; возвращает { error } ИЛИ контекст
function resolvePlannedContext(req) {
    const familyCtx = resolveFamilyContext(req.user.id);
    const { monthId, templateType } = req.params;
    const templateId = Number(req.params.templateId);

    if (!PLANNED_TEMPLATE_TYPES.includes(templateType)) {
        return { error: { statusCode: 400, body: { error: 'Invalid template type' } } };
    }
    if (!Number.isInteger(templateId) || templateId <= 0) {
        return { error: { statusCode: 400, body: { error: 'Invalid template id' } } };
    }
    if (!checkMonthAccess(familyCtx.budgetOwnerId, monthId)) {
        return { error: { statusCode: 403, body: { error: 'Access denied' } } };
    }
    const template = getFixedTemplate(familyCtx.budgetOwnerId, templateType, templateId);
    if (!template) {
        return { error: { statusCode: 404, body: { error: 'Fixed template not found' } } };
    }
    if (!canUserMutateEntity(familyCtx, 'planned', template, 'update')) {
        return { error: permissionDenied('У вас нет прав на управление плановыми платежами этого шаблона') };
    }
    return { familyCtx, monthId, templateType, templateId, template };
}

function findPlannedItem(familyCtx, monthId, templateType, templateId) {
    const planned = filterPlannedForContext(familyCtx, getPlannedRecords(familyCtx.budgetOwnerId, monthId));
    const list = templateType === 'category' ? planned.expenses : planned.incomes;
    return list.find(item => item.template_id === templateId) ?? null;
}

router.get('/months/:monthId/planned', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const monthId = req.params.monthId;
    if (!checkMonthAccess(ctx.budgetOwnerId, monthId)) return res.status(403).json({ error: 'Access denied' });

    const planned = filterPlannedForContext(ctx, getPlannedRecords(ctx.budgetOwnerId, monthId));
    res.json({ ...planned, totals: computePlannedAggregates(planned) });
});

// Сырое состояние план-слоя месяца — для sync-pull KMP-клиентов,
// которые вычисляют план локально (оффлайн) той же формулой, что сервер
router.get('/months/:monthId/planned-state', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const monthId = req.params.monthId;
    if (!checkMonthAccess(ctx.budgetOwnerId, monthId)) return res.status(403).json({ error: 'Access denied' });

    const auto_created = db.prepare(
        'SELECT template_type, template_id, created_record_type, created_at FROM auto_created_records WHERE user_id = ? AND month_id = ?'
    ).all(ctx.budgetOwnerId, monthId);
    const overrides = db.prepare(
        'SELECT template_type, template_id, override_amount, override_day, is_skipped, updated_at FROM planned_overrides WHERE user_id = ? AND month_id = ?'
    ).all(ctx.budgetOwnerId, monthId);

    res.json({ auto_created, overrides });
});

// Пропуск/override планового платежа на месяц (upsert; отсутствующее поле = не менять, null = сброс)
router.put('/months/:monthId/planned/:templateType/:templateId', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolvePlannedContext(req);
        if (ctx.error) return ctx.error;
        const { familyCtx, monthId, templateType, templateId } = ctx;

        if (getAutoCreatedRecord(familyCtx.budgetOwnerId, templateType, templateId, monthId)) {
            return { statusCode: 409, body: { error: 'Payment already created for this month; edit the record itself' } };
        }

        const { is_skipped, override_amount, override_day } = req.body ?? {};
        if (override_amount !== undefined && override_amount !== null && !(Number(override_amount) > 0)) {
            return { statusCode: 400, body: { error: 'override_amount must be > 0' } };
        }
        if (override_day !== undefined && override_day !== null && (!Number.isInteger(override_day) || override_day < 1 || override_day > 31)) {
            return { statusCode: 400, body: { error: 'override_day must be between 1 and 31' } };
        }

        const existing = db.prepare(
            'SELECT * FROM planned_overrides WHERE user_id = ? AND template_type = ? AND template_id = ? AND month_id = ?'
        ).get(familyCtx.budgetOwnerId, templateType, templateId, monthId);

        const merged = {
            is_skipped: is_skipped !== undefined ? (Number(is_skipped) === 1 ? 1 : 0) : (existing?.is_skipped ?? 0),
            override_amount: override_amount !== undefined ? override_amount : (existing?.override_amount ?? null),
            override_day: override_day !== undefined ? override_day : (existing?.override_day ?? null),
        };

        const timestamp = nowIso();
        if (!merged.is_skipped && merged.override_amount == null && merged.override_day == null) {
            db.prepare('DELETE FROM planned_overrides WHERE user_id = ? AND template_type = ? AND template_id = ? AND month_id = ?')
                .run(familyCtx.budgetOwnerId, templateType, templateId, monthId);
        } else {
            db.prepare(`
                INSERT INTO planned_overrides (user_id, template_type, template_id, month_id, override_amount, override_day, is_skipped, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, template_type, template_id, month_id)
                DO UPDATE SET override_amount = excluded.override_amount, override_day = excluded.override_day, is_skipped = excluded.is_skipped, updated_at = excluded.updated_at
            `).run(familyCtx.budgetOwnerId, templateType, templateId, monthId, merged.override_amount, merged.override_day, merged.is_skipped, timestamp, timestamp);
        }

        broadcastChange(req, familyCtx.budgetOwnerId, 'planned', 'updated');
        return { statusCode: 200, body: { success: true, item: findPlannedItem(familyCtx, monthId, templateType, templateId) } };
    });
});

// Полный сброс исключения к шаблону (идемпотентен и при отсутствии строки)
router.delete('/months/:monthId/planned/:templateType/:templateId/override', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolvePlannedContext(req);
        if (ctx.error) return ctx.error;
        const { familyCtx, monthId, templateType, templateId } = ctx;

        db.prepare('DELETE FROM planned_overrides WHERE user_id = ? AND template_type = ? AND template_id = ? AND month_id = ?')
            .run(familyCtx.budgetOwnerId, templateType, templateId, monthId);

        broadcastChange(req, familyCtx.budgetOwnerId, 'planned', 'updated');
        return { statusCode: 200, body: { success: true, item: findPlannedItem(familyCtx, monthId, templateType, templateId) } };
    });
});

// «Оплачено» (require_confirm) / досрочная оплата: материализует плановый платёж в реальную запись
router.post('/months/:monthId/planned/:templateType/:templateId/confirm', (req, res) => {
    return executeIdempotent(req, res, () => {
        const ctx = resolvePlannedContext(req);
        if (ctx.error) return ctx.error;
        const { familyCtx, monthId, templateType, templateId, template } = ctx;

        const override = db.prepare(
            'SELECT * FROM planned_overrides WHERE user_id = ? AND template_type = ? AND template_id = ? AND month_id = ?'
        ).get(familyCtx.budgetOwnerId, templateType, templateId, monthId);
        if (override?.is_skipped) {
            return { statusCode: 409, body: { error: 'Payment is skipped for this month; unskip it first' } };
        }
        if (getAutoCreatedRecord(familyCtx.budgetOwnerId, templateType, templateId, monthId)) {
            return { statusCode: 409, body: { error: 'Payment already created for this month' } };
        }

        const month = getRowById('months', monthId);
        const { amount, date } = req.body ?? {};
        if (amount !== undefined && amount !== null && !(Number(amount) > 0)) {
            return { statusCode: 400, body: { error: 'amount must be > 0' } };
        }

        let day;
        if (date != null) {
            const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
            if (!match) return { statusCode: 400, body: { error: 'date must be YYYY-MM-DD' } };
            if (Number(match[1]) !== month.year || Number(match[2]) !== month.month) {
                return { statusCode: 400, body: { error: 'date must belong to the month' } };
            }
            day = Number(match[3]);
            if (day < 1 || day > daysInMonth(month.year, month.month)) {
                return { statusCode: 400, body: { error: 'date is out of range for the month' } };
            }
        } else {
            const now = new Date();
            const isCurrentMonth = month.year === now.getFullYear() && month.month === now.getMonth() + 1;
            day = isCurrentMonth ? now.getDate() : (override?.override_day ?? template.auto_day);
        }

        const effectiveAmount = amount ?? override?.override_amount ?? template.fixed_amount;

        try {
            const { recordType, record } = materializePlannedRecord(familyCtx.budgetOwnerId, month, templateType, template, {
                amount: effectiveAmount,
                day,
                authorUserId: req.user.id,
                visibility: template.visibility || 'family',
            });
            broadcastChange(req, familyCtx.budgetOwnerId, recordType, 'created');
            broadcastChange(req, familyCtx.budgetOwnerId, 'planned', 'updated');
            return { statusCode: 200, body: enrichRecordWithAuthor(record, familyCtx) };
        } catch (e) {
            if (String(e?.code).startsWith('SQLITE_CONSTRAINT')) {
                return { statusCode: 409, body: { error: 'Payment already created for this month' } };
            }
            throw e;
        }
    });
});

// Summary / Dashboard Data
router.get('/months/:monthId/summary', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const monthId = req.params.monthId;
    if (!checkMonthAccess(ctx.budgetOwnerId, monthId)) return res.status(403).json({ error: 'Access denied' });

    const scoped = computeScopedMonthSummary(ctx, monthId, SAVINGS_EXPENSE_CATEGORY);
    const filteredPlanned = filterPlannedForContext(ctx, getPlannedRecords(ctx.budgetOwnerId, monthId));
    const { plannedExpenses, plannedIncomes } = computePlannedAggregates(filteredPlanned);

    res.json({
        income: scoped.income,
        expenses: scoped.expenses,
        visibleExpenses: scoped.visibleExpenses,
        savings: scoped.savings,
        balance: scoped.balance,
        plannedExpenses,
        plannedIncomes,
        forecastExpenses: scoped.expenses + plannedExpenses,
        forecastBalance: scoped.balance + plannedIncomes - plannedExpenses,
        hiddenTotalsMode: scoped.hiddenTotalsMode,
        hiddenExpensesTotal: scoped.hiddenExpensesTotal,
        hiddenIncomesTotal: scoped.hiddenIncomesTotal,
        maskedExpenses: scoped.maskedExpenses,
        maskedIncomes: scoped.maskedIncomes,
    });
});

// Cumulative balance up to and including the specified month
router.get('/analytics/cumulative-balance', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const { year, month } = req.query;

    let months;
    if (year && month) {
        months = db.prepare(
            'SELECT id FROM months WHERE user_id = ? AND (year < ? OR (year = ? AND month <= ?))'
        ).all(ctx.budgetOwnerId, parseInt(year), parseInt(year), parseInt(month));
    } else {
        months = db.prepare('SELECT id FROM months WHERE user_id = ?').all(ctx.budgetOwnerId);
    }

    let cumulativeBalance = 0;
    for (const m of months) {
        const scoped = computeScopedMonthSummary(ctx, m.id, SAVINGS_EXPENSE_CATEGORY);
        cumulativeBalance += scoped.balance;
    }

    res.json({
        cumulativeBalance
    });
});

router.get('/analytics/trend', (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const rawMonths = req.query.months !== undefined ? Number(req.query.months) : 6;
    const requestedMonths = Number.isInteger(rawMonths) && rawMonths >= 1 && rawMonths <= 36 ? rawMonths : 6;

    if (requestedMonths > 6) {
        const entitlements = getUserEntitlements(req.user.id);
        if (!entitlements.features.extendedAnalytics) {
            return res.status(403).json({
                error: 'Горизонт аналитики более 6 месяцев доступен в тарифе Семейный PRO',
                code: 'PRO_REQUIRED',
                feature: 'extendedAnalytics',
                entitlements,
            });
        }
    }

    const rawYear = req.query.year !== undefined ? Number(req.query.year) : null;
    const rawMonth = req.query.month !== undefined ? Number(req.query.month) : null;
    const hasAnchor =
        rawYear !== null &&
        rawMonth !== null &&
        Number.isInteger(rawYear) &&
        Number.isInteger(rawMonth) &&
        rawYear >= 1970 &&
        rawYear <= 2100 &&
        rawMonth >= 1 &&
        rawMonth <= 12;

    const months = hasAnchor
        ? db.prepare(
            `SELECT * FROM months
             WHERE user_id = ? AND (year < ? OR (year = ? AND month <= ?))
             ORDER BY year DESC, month DESC
             LIMIT ?`
        ).all(ctx.budgetOwnerId, rawYear, rawYear, rawMonth, requestedMonths).reverse()
        : db.prepare(
            'SELECT * FROM months WHERE user_id = ? ORDER BY year DESC, month DESC LIMIT ?'
        ).all(ctx.budgetOwnerId, requestedMonths).reverse();

    const data = months.map(m => {
        const { income, visibleExpenses, savings, balance } = computeScopedMonthSummary(ctx, m.id, SAVINGS_EXPENSE_CATEGORY);
        return {
            month: `${m.month}/${m.year}`,
            year: m.year,
            monthNumber: m.month,
            income,
            expense: visibleExpenses,
            savings,
            balance,
        };
    });

    return res.json(data);
});

router.get('/analytics/insights', requireEntitlement('extendedAnalytics'), (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const budgetOwnerId = ctx.budgetOwnerId;
    const now = new Date();
    let targetMonth = null;

    if (req.query.monthId) {
        targetMonth = db.prepare('SELECT * FROM months WHERE id = ? AND user_id = ?').get(Number(req.query.monthId), budgetOwnerId);
    } else if (req.query.year && req.query.month) {
        const y = Number(req.query.year);
        const m = Number(req.query.month);
        targetMonth = db.prepare('SELECT * FROM months WHERE user_id = ? AND year = ? AND month = ?').get(budgetOwnerId, y, m);
        if (!targetMonth && Number.isInteger(y) && Number.isInteger(m) && m >= 1 && m <= 12) {
            targetMonth = { id: null, year: y, month: m };
        }
    } else {
        targetMonth = db.prepare('SELECT * FROM months WHERE user_id = ? ORDER BY year DESC, month DESC LIMIT 1').get(budgetOwnerId);
    }

    if (!targetMonth) {
        targetMonth = { id: null, year: now.getFullYear(), month: now.getMonth() + 1 };
    }

    const totalDaysInMonth = daysInMonth(targetMonth.year, targetMonth.month);
    const isCurrentMonth = targetMonth.year === now.getFullYear() && targetMonth.month === (now.getMonth() + 1);
    const isPastMonth = targetMonth.year < now.getFullYear() ||
        (targetMonth.year === now.getFullYear() && targetMonth.month < (now.getMonth() + 1));
    const elapsedDays = isPastMonth ? totalDaysInMonth : (isCurrentMonth ? Math.max(1, Math.min(now.getDate(), totalDaysInMonth)) : 0);

    const currentTotals = targetMonth.id
        ? computeScopedMonthSummary(ctx, targetMonth.id, SAVINGS_EXPENSE_CATEGORY)
        : { income: 0, expenses: 0, visibleExpenses: 0, savings: 0, balance: 0 };
    const plannedAggregates = targetMonth.id
        ? computePlannedAggregates(filterPlannedForContext(ctx, getPlannedRecords(budgetOwnerId, targetMonth.id, now)))
        : { plannedExpenses: 0, plannedIncomes: 0 };

    const totalExpenses = currentTotals.visibleExpenses;
    const dailyBurnRate = elapsedDays > 0 ? Math.round(totalExpenses / elapsedDays) : 0;
    const projectedLinearExpenses = isCurrentMonth
        ? Math.round(dailyBurnRate * totalDaysInMonth)
        : Math.round(totalExpenses + plannedAggregates.plannedExpenses);
    const projectedWithPlannedExpenses = Math.round(totalExpenses + plannedAggregates.plannedExpenses);

    const prevYear = targetMonth.month === 1 ? targetMonth.year - 1 : targetMonth.year;
    const prevMonthNum = targetMonth.month === 1 ? 12 : targetMonth.month - 1;
    const prevMonthRow = db.prepare(
        'SELECT * FROM months WHERE user_id = ? AND year = ? AND month = ?'
    ).get(budgetOwnerId, prevYear, prevMonthNum);
    const prevTotals = prevMonthRow
        ? computeScopedMonthSummary(ctx, prevMonthRow.id, SAVINGS_EXPENSE_CATEGORY)
        : { income: 0, expenses: 0, visibleExpenses: 0, savings: 0, balance: 0 };

    const previousMonthExpenses = prevTotals.visibleExpenses;
    const expenseDeltaAmount = totalExpenses - previousMonthExpenses;
    const expenseDeltaPercent = previousMonthExpenses > 0
        ? Math.round(((totalExpenses - previousMonthExpenses) / previousMonthExpenses) * 1000) / 10
        : null;

    const groupVisibleByCategory = (mId) => {
        if (!mId) return [];
        const rows = db.prepare(`
            SELECT e.*, c.name AS categoryName
            FROM expenses e
            JOIN categories c ON c.id = e.category_id
            WHERE e.month_id = ? AND c.name != ?
        `).all(mId, SAVINGS_EXPENSE_CATEGORY);
        const byCat = new Map();
        for (const row of rows) {
            if (!canUserSeeEntity(ctx, 'expense', row)) continue;
            const prev = byCat.get(row.category_id);
            const amt = Number(row.amount) || 0;
            if (prev) {
                prev.total += amt;
            } else {
                byCat.set(row.category_id, { categoryId: row.category_id, categoryName: row.categoryName, total: amt });
            }
        }
        return Array.from(byCat.values());
    };

    const currentByCat = groupVisibleByCategory(targetMonth.id);
    const prevByCat = groupVisibleByCategory(prevMonthRow?.id);

    const catMap = new Map();
    for (const row of currentByCat) {
        catMap.set(row.categoryId, {
            categoryId: row.categoryId,
            categoryName: row.categoryName,
            currentAmount: Number(row.total) || 0,
            previousAmount: 0,
        });
    }
    for (const row of prevByCat) {
        const existing = catMap.get(row.categoryId);
        if (existing) {
            existing.previousAmount = Number(row.total) || 0;
        } else {
            catMap.set(row.categoryId, {
                categoryId: row.categoryId,
                categoryName: row.categoryName,
                currentAmount: 0,
                previousAmount: Number(row.total) || 0,
            });
        }
    }

    const categoriesComparison = Array.from(catMap.values())
        .map((item) => {
            const deltaAmount = item.currentAmount - item.previousAmount;
            const deltaPercent = item.previousAmount > 0
                ? Math.round(((item.currentAmount - item.previousAmount) / item.previousAmount) * 1000) / 10
                : null;
            return {
                ...item,
                deltaAmount,
                deltaPercent,
            };
        })
        .sort((a, b) => Math.max(b.currentAmount, b.previousAmount) - Math.max(a.currentAmount, a.previousAmount));

    return res.json({
        year: targetMonth.year,
        month: targetMonth.month,
        burnRate: {
            totalExpenses,
            plannedExpenses: plannedAggregates.plannedExpenses,
            daysInMonth: totalDaysInMonth,
            elapsedDays,
            dailyBurnRate,
            projectedLinearExpenses,
            projectedWithPlannedExpenses,
        },
        comparison: {
            previousYear: prevYear,
            previousMonth: prevMonthNum,
            previousMonthIncome: prevTotals.income,
            previousMonthExpenses,
            expenseDeltaAmount,
            expenseDeltaPercent,
            categories: categoriesComparison,
        },
    });
});

router.get('/export/report', requireEntitlement('exportReports'), (req, res) => {
    const ctx = resolveFamilyContext(req.user.id);
    const budgetOwnerId = ctx.budgetOwnerId;
    const format = String(req.query.format || 'xlsx').trim().toLowerCase() === 'csv' ? 'csv' : 'xlsx';
    const period = String(req.query.period || 'month').trim().toLowerCase();
    const now = new Date();
    const anchorYear = req.query.year ? Number(req.query.year) : now.getFullYear();
    const anchorMonth = req.query.month ? Number(req.query.month) : (now.getMonth() + 1);

    let limitMonths = 1;
    if (period === 'quarter') limitMonths = 3;
    else if (period === 'half_year' || period === '6m') limitMonths = 6;
    else if (period === 'year' || period === '12m') limitMonths = 12;
    else if (period === 'all') limitMonths = 120;

    const months = db.prepare(`
        SELECT * FROM months
        WHERE user_id = ? AND (year < ? OR (year = ? AND month <= ?))
        ORDER BY year DESC, month DESC
        LIMIT ?
    `).all(budgetOwnerId, anchorYear, anchorYear, anchorMonth, limitMonths).reverse();

    const monthTotalsMap = new Map();
    const monthIds = months.map(m => m.id);
    for (const m of months) {
        monthTotalsMap.set(m.id, computeScopedMonthSummary(ctx, m.id, SAVINGS_EXPENSE_CATEGORY));
    }

    let expenses = [];
    let incomes = [];
    if (monthIds.length > 0) {
        const placeholders = monthIds.map(() => '?').join(',');
        expenses = db.prepare(`
            SELECT e.*, c.name AS category_name, m.year, m.month
            FROM expenses e
            JOIN categories c ON c.id = e.category_id
            JOIN months m ON m.id = e.month_id
            WHERE e.month_id IN (${placeholders}) AND c.name != ?
            ORDER BY e.date DESC, e.id DESC
        `).all(...monthIds, SAVINGS_EXPENSE_CATEGORY).filter(row => canUserSeeEntity(ctx, 'expense', row));

        incomes = db.prepare(`
            SELECT i.*, m.year, m.month
            FROM incomes i
            JOIN months m ON m.id = i.month_id
            WHERE i.month_id IN (${placeholders})
            ORDER BY i.date DESC, i.id DESC
        `).all(...monthIds).filter(row => canUserSeeEntity(ctx, 'income', row));
    }

    const savingsGoals = db.prepare(
        'SELECT * FROM savings_goals WHERE user_id = ? ORDER BY id ASC'
    ).all(budgetOwnerId).filter(g => canUserSeeEntity(ctx, 'savings_goal', g));

    const reportPayload = {
        months,
        monthTotalsMap,
        expenses,
        incomes,
        savingsGoals,
    };

    const fileSuffix = `${anchorYear}-${String(anchorMonth).padStart(2, '0')}-${period}`;
    if (format === 'csv') {
        const buffer = buildCsvReport(reportPayload);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="finkeeper24-report-${fileSuffix}.csv"`);
        return res.send(buffer);
    }

    const buffer = buildXlsxReport(reportPayload);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="finkeeper24-report-${fileSuffix}.xlsx"`);
    return res.send(buffer);
});

module.exports = router;
