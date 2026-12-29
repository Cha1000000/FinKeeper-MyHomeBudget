import React, { useEffect, useState } from 'react';
import { Copy, Check, Plus, Trash2, LogOut, UserPlus, Save } from 'lucide-react';
import {
    createFamilyGroup,
    createFamilyInvite,
    deleteFamilyGroup,
    joinFamilyByCode,
    leaveFamilyGroup,
    removeFamilyMember,
    revokeFamilyInvite,
    updateFamilyMember,
    updateFamilyPersonalSharing,
    updateFamilyRolePermissions,
    updateFamilySettings,
} from '../api';
import type {
    FamilyRole,
    HiddenTotalsMode,
    PersonalSharingMode,
    PersonalSharingSettings,
    RolePermissionSet,
    RolePermissions,
} from '../api';
import { useAuth, useEntitlements, useFamily } from '../context/AuthContext';
import Modal from './Modal';
import { ProFamilyIcon, ProLockIcon, ProPrivacyEyeIcon, ProRoleShieldIcon } from './ProIcons';

interface FamilySettingsSectionProps {
    onNotify: (msg: { type: 'success' | 'error'; text: string }) => void;
}

const ROLE_LABELS: Record<FamilyRole, string> = {
    owner: 'Владелец',
    partner: 'Партнёр',
    member: 'Участник',
};

const PERSONAL_ITEMS: Array<{ key: keyof PersonalSharingSettings; title: string; subtitle: string }> = [
    {
        key: 'categories',
        title: 'Мои личные категории и источники',
        subtitle: 'Статьи расходов и источники доходов, созданные вами как личные',
    },
    {
        key: 'incomes',
        title: 'Мои личные доходы',
        subtitle: 'Подработки, премии и другие поступления с пометкой «Личная»',
    },
    {
        key: 'expenses',
        title: 'Мои личные расходы',
        subtitle: 'Личные покупки и траты с пометкой «Личная»',
    },
    {
        key: 'savings',
        title: 'Мои личные копилки',
        subtitle: 'Отдельные цели накоплений, заведённые для себя',
    },
];

const SHARING_MODES: Array<{ value: PersonalSharingMode; label: string }> = [
    { value: 'none', label: 'Только я' },
    { value: 'selected', label: 'Выбранные участники' },
    { value: 'all', label: 'Вся семья' },
];

const FamilySettingsSection: React.FC<FamilySettingsSectionProps> = ({ onNotify }) => {
    const { updateUser } = useAuth();
    const { entitlements, openPaywall } = useEntitlements();
    const { family, refreshFamily } = useFamily();

    const [newGroupName, setNewGroupName] = useState('Семейный бюджет');
    const [joinCode, setJoinCode] = useState('');
    const [groupNameDraft, setGroupNameDraft] = useState(family.group?.name || 'Семейный бюджет');
    const [hiddenTotalsMode, setHiddenTotalsMode] = useState<HiddenTotalsMode>(family.group?.hiddenTotalsMode || 'exclude');
    const [inviteRole, setInviteRole] = useState<'partner' | 'member'>('partner');
    const [copiedCode, setCopiedCode] = useState<string | null>(null);
    const [activeRoleTab, setActiveRoleTab] = useState<'partner' | 'member'>('partner');
    const [rolePermissionsDraft, setRolePermissionsDraft] = useState<RolePermissions>(
        family.group?.rolePermissions ?? {
            partner: {
                expensesView: 'all',
                incomesView: 'all',
                savingsView: true,
                canAddExpenses: true,
                canAddIncomes: true,
                editDeleteScope: 'all',
                canManageCategoriesAndBudgets: true,
                canManageSavingsAndPlanned: true,
            },
            member: {
                expensesView: 'all',
                incomesView: 'none',
                savingsView: false,
                canAddExpenses: true,
                canAddIncomes: false,
                editDeleteScope: 'own',
                canManageCategoriesAndBudgets: false,
                canManageSavingsAndPlanned: false,
            },
        }
    );
    const [personalSharingDraft, setPersonalSharingDraft] = useState<PersonalSharingSettings>(family.personalSharing);
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [confirmModal, setConfirmModal] = useState<'leave' | 'dissolve' | null>(null);

    useEffect(() => {
        if (family.group) {
            setGroupNameDraft(family.group.name);
            setHiddenTotalsMode(family.group.hiddenTotalsMode);
            setRolePermissionsDraft(family.group.rolePermissions);
        }
        setPersonalSharingDraft(family.personalSharing);
    }, [family]);

    const getErrorMsg = (error: unknown, fallback: string) => {
        const e = error as { response?: { data?: { error?: string } } };
        return e.response?.data?.error || fallback;
    };

    const handleCreateFamily = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!entitlements.features.familyAccess) {
            openPaywall('familyAccess');
            return;
        }
        setBusyAction('create');
        try {
            const { data } = await createFamilyGroup(newGroupName.trim() || 'Семейный бюджет');
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Семейная группа создана. Теперь можно пригласить близких по коду.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось создать семейную группу.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleJoinFamily = async (e: React.FormEvent) => {
        e.preventDefault();
        const code = joinCode.trim().toUpperCase();
        if (!code) return;
        setBusyAction('join');
        try {
            const { data } = await joinFamilyByCode(code);
            updateUser({ family: data.family, entitlements: data.entitlements });
            setJoinCode('');
            onNotify({ type: 'success', text: 'Вы успешно присоединились к семейному бюджету!' });
            window.dispatchEvent(new CustomEvent('ws:data_changed', { detail: { entity: 'family', action: 'member_joined' } }));
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось присоединиться к семье.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleSaveSettings = async () => {
        setBusyAction('settings');
        try {
            const { data } = await updateFamilySettings({
                name: groupNameDraft.trim(),
                hiddenTotalsMode,
            });
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Настройки семейной группы сохранены.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось сохранить настройки семьи.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleSaveRolePermissions = async () => {
        setBusyAction('role_permissions');
        try {
            const { data } = await updateFamilyRolePermissions(rolePermissionsDraft);
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Права ролей обновлены для всех участников.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось обновить права ролей.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleSavePersonalSharing = async () => {
        setBusyAction('personal_sharing');
        try {
            const { data } = await updateFamilyPersonalSharing(personalSharingDraft);
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Настройки видимости ваших личных финансов сохранены.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось сохранить настройки видимости.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleCreateInvite = async () => {
        setBusyAction('invite_create');
        try {
            const { data } = await createFamilyInvite(inviteRole);
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: `Код приглашения ${data.invite.code} создан (действует 7 дней).` });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось создать код приглашения.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleRevokeInvite = async (inviteId: number) => {
        setBusyAction(`invite_revoke_${inviteId}`);
        try {
            const { data } = await revokeFamilyInvite(inviteId);
            updateUser({ family: data.family });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось отозвать приглашение.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleCopyCode = async (code: string) => {
        try {
            await navigator.clipboard.writeText(code);
            setCopiedCode(code);
            setTimeout(() => setCopiedCode(null), 2000);
        } catch {
            // fallback ignored
        }
    };

    const handleChangeMemberRole = async (userId: number, role: 'partner' | 'member') => {
        setBusyAction(`member_role_${userId}`);
        try {
            const { data } = await updateFamilyMember(userId, { role });
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Роль участника изменена.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось изменить роль участника.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleRemoveMember = async (userId: number) => {
        setBusyAction(`member_remove_${userId}`);
        try {
            const { data } = await removeFamilyMember(userId);
            updateUser({ family: data.family });
            onNotify({ type: 'success', text: 'Участник удалён из семейной группы.' });
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось удалить участника.') });
        } finally {
            setBusyAction(null);
        }
    };

    const handleLeaveOrDissolve = async () => {
        const action = confirmModal;
        if (!action) return;
        setBusyAction(action);
        try {
            if (action === 'leave') {
                const { data } = await leaveFamilyGroup();
                updateUser({ family: data.family, entitlements: data.entitlements });
                onNotify({ type: 'success', text: 'Вы вышли из семейной группы. Ваши личные данные восстановлены.' });
            } else {
                const { data } = await deleteFamilyGroup();
                updateUser({ family: data.family, entitlements: data.entitlements });
                onNotify({ type: 'success', text: 'Семейная группа распущена.' });
            }
            setConfirmModal(null);
            await refreshFamily();
            window.dispatchEvent(new CustomEvent('ws:data_changed', { detail: { entity: 'family', action } }));
        } catch (error) {
            onNotify({ type: 'error', text: getErrorMsg(error, 'Не удалось выполнить действие.') });
        } finally {
            setBusyAction(null);
        }
    };

    const updateRolePerm = <K extends keyof RolePermissionSet>(
        roleKey: 'partner' | 'member',
        field: K,
        value: RolePermissionSet[K]
    ) => {
        setRolePermissionsDraft(prev => ({
            ...prev,
            [roleKey]: {
                ...prev[roleKey],
                [field]: value,
            },
        }));
    };

    const toggleAllowedUser = (itemKey: keyof PersonalSharingSettings, targetUserId: number) => {
        setPersonalSharingDraft(prev => {
            const current = prev[itemKey];
            const exists = current.allowedUserIds.includes(targetUserId);
            const nextIds = exists
                ? current.allowedUserIds.filter(id => id !== targetUserId)
                : [...current.allowedUserIds, targetUserId];
            return {
                ...prev,
                [itemKey]: {
                    ...current,
                    mode: 'selected',
                    allowedUserIds: nextIds,
                },
            };
        });
    };

    const setSharingMode = (itemKey: keyof PersonalSharingSettings, mode: PersonalSharingMode) => {
        setPersonalSharingDraft(prev => ({
            ...prev,
            [itemKey]: {
                mode,
                allowedUserIds: mode === 'selected' ? prev[itemKey].allowedUserIds : [],
            },
        }));
    };

    const otherMembers = family.members.filter(m => !m.isCurrentUser);
    const activeRolePerm = rolePermissionsDraft[activeRoleTab];

    return (
        <div className="bg-[var(--color-surface)]/90 dark:bg-[var(--color-surface)]/90 backdrop-blur-md rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] dark:shadow-[0_8px_30px_rgba(0,0,0,0.2)] border border-[var(--color-border-default)] overflow-hidden transition-colors">
            <div className="p-6 border-b border-[var(--color-border-default)]/60 bg-slate-50/40 dark:bg-[var(--color-surface-soft)]/40 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-slate-800 dark:text-[var(--color-text-main)] flex items-center gap-3">
                    <div className="p-2 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 rounded-xl">
                        <ProFamilyIcon className="w-5 h-5" />
                    </div>
                    Семейный доступ
                </h2>
                {family.inFamily && family.role ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border border-emerald-500/35 bg-emerald-500/12 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                            {ROLE_LABELS[family.role]}
                        </span>
                        <span className="rounded-full border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3 py-1 text-xs font-bold tabular-nums text-slate-600 dark:text-[var(--color-text-muted)]">
                            Участников: {family.members.length} / {family.maxMembers}
                        </span>
                    </div>
                ) : (
                    <span className="rounded-full border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3 py-1 text-xs font-semibold text-slate-500 dark:text-[var(--color-text-muted)]">
                        До 5 участников • 1 подписка PRO
                    </span>
                )}
            </div>

            <div className="p-6 md:p-8 space-y-6">
                {!family.inFamily ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                        <form
                            onSubmit={handleCreateFamily}
                            className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-5 flex flex-col justify-between gap-4"
                        >
                            <div className="space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                    <h3 className="font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                        Создать семейную группу
                                    </h3>
                                    {!entitlements.features.familyAccess && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                                            <ProLockIcon className="w-3 h-3" />
                                            PRO
                                        </span>
                                    )}
                                </div>
                                <p className="text-sm text-slate-600 dark:text-[var(--color-text-muted)]">
                                    Ведите общий бюджет вместе с близкими (до 5 человек), гибко настраивайте роли и сохраняйте личное пространство для каждого. Все участники автоматически получают PRO.
                                </p>
                                <input
                                    type="text"
                                    value={newGroupName}
                                    onChange={(e) => setNewGroupName(e.target.value)}
                                    placeholder="Название семьи (например, Семья Ивановых)"
                                    maxLength={60}
                                    className="mt-2 w-full rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3.5 py-2.5 text-sm text-slate-900 dark:text-[var(--color-text-main)] outline-none focus:border-emerald-500"
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={busyAction === 'create'}
                                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                            >
                                <Plus className="w-4 h-4" />
                                {busyAction === 'create' ? 'Создание...' : 'Создать семью'}
                            </button>
                        </form>

                        <form
                            onSubmit={handleJoinFamily}
                            className="rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)]/60 p-5 flex flex-col justify-between gap-4"
                        >
                            <div className="space-y-2">
                                <h3 className="font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                    Присоединиться по коду
                                </h3>
                                <p className="text-sm text-slate-600 dark:text-[var(--color-text-muted)]">
                                    Введите код приглашения от владельца семьи (например, FAM-4K9M-2P). Ваши личные записи до вступления останутся в сохранности.
                                </p>
                                <input
                                    type="text"
                                    value={joinCode}
                                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                                    placeholder="FAM-XXXX-XX"
                                    maxLength={20}
                                    className="mt-2 w-full rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3.5 py-2.5 text-sm font-mono uppercase tracking-wider text-slate-900 dark:text-[var(--color-text-main)] outline-none focus:border-emerald-500"
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={busyAction === 'join' || !joinCode.trim()}
                                className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-5 py-2.5 text-sm font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                            >
                                <UserPlus className="w-4 h-4" />
                                {busyAction === 'join' ? 'Подключение...' : 'Присоединиться'}
                            </button>
                        </form>
                    </div>
                ) : (
                    <>
                        {/* Информация о наследовании PRO */}
                        {entitlements.inheritedFromFamily && (
                            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
                                Ваш доступ <strong>Семейный PRO</strong> активен благодаря подписке владельца семьи
                                {entitlements.familyOwnerName ? ` (${entitlements.familyOwnerName})` : ''}.
                            </div>
                        )}

                        {/* Список участников */}
                        <div className="space-y-3">
                            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-[var(--color-text-muted)]">
                                Участники «{family.group?.name}»
                            </h3>
                            <div className="space-y-2.5">
                                {family.members.map(member => (
                                    <div
                                        key={member.userId}
                                        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)]/60 px-4 py-3"
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/25 to-sky-500/25 border border-emerald-500/30 text-sm font-extrabold text-emerald-700 dark:text-emerald-300">
                                                {member.username.slice(0, 1).toUpperCase()}
                                            </div>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-bold text-slate-900 dark:text-[var(--color-text-main)] truncate">
                                                        {member.username}
                                                    </span>
                                                    {member.isCurrentUser && (
                                                        <span className="rounded-full bg-slate-200/80 dark:bg-slate-700/80 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                                            Вы
                                                        </span>
                                                    )}
                                                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                                                        {ROLE_LABELS[member.role]}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        {family.role === 'owner' && member.role !== 'owner' && (
                                            <div className="flex items-center gap-2 shrink-0">
                                                <select
                                                    value={member.role}
                                                    disabled={busyAction === `member_role_${member.userId}`}
                                                    onChange={(e) => handleChangeMemberRole(member.userId, e.target.value as 'partner' | 'member')}
                                                    className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-[var(--color-text-main)] outline-none focus:border-emerald-500"
                                                >
                                                    <option value="partner">Партнёр</option>
                                                    <option value="member">Участник</option>
                                                </select>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveMember(member.userId)}
                                                    disabled={busyAction === `member_remove_${member.userId}`}
                                                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                    Исключить
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Приглашения (только для владельца) */}
                        {family.role === 'owner' && (
                            <div className="rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)]/50 p-5 space-y-4">
                                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                                    <div>
                                        <h3 className="font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                            Пригласить участника
                                        </h3>
                                        <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                            Одноразовый код действует 7 дней. Выберите роль, с которой участник войдёт в семью.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <select
                                            value={inviteRole}
                                            onChange={(e) => setInviteRole(e.target.value as 'partner' | 'member')}
                                            className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3 py-2 text-xs font-semibold text-slate-800 dark:text-[var(--color-text-main)]"
                                        >
                                            <option value="partner">Роль: Партнёр</option>
                                            <option value="member">Роль: Участник</option>
                                        </select>
                                        <button
                                            type="button"
                                            onClick={handleCreateInvite}
                                            disabled={busyAction === 'invite_create' || family.members.length >= family.maxMembers}
                                            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
                                        >
                                            <Plus className="w-4 h-4" />
                                            Создать код
                                        </button>
                                    </div>
                                </div>

                                {family.invites.length > 0 && (
                                    <div className="space-y-2">
                                        {family.invites.map(inv => (
                                            <div
                                                key={inv.id}
                                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3.5 py-2.5"
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <span className="font-mono text-sm font-extrabold tracking-wider text-emerald-600 dark:text-emerald-400">
                                                        {inv.code}
                                                    </span>
                                                    <span className="rounded-full bg-[var(--color-surface-soft)] px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:text-[var(--color-text-muted)]">
                                                        {ROLE_LABELS[inv.role]}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCopyCode(inv.code)}
                                                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border-default)] px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-[var(--color-text-main)] hover:bg-[var(--color-surface-soft)]"
                                                    >
                                                        {copiedCode === inv.code ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                                                        {copiedCode === inv.code ? 'Скопировано' : 'Копировать'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRevokeInvite(inv.id)}
                                                        disabled={busyAction === `invite_revoke_${inv.id}`}
                                                        className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                                                    >
                                                        Отозвать
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Настройки семейной группы и прав ролей (только для владельца) */}
                        {family.role === 'owner' && (
                            <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-5 space-y-5">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                                        <ProRoleShieldIcon className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <h3 className="font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                            Настройки семейной группы и прав ролей
                                        </h3>
                                        <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                            Доступно только владельцу семьи
                                        </p>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="space-y-1.5">
                                        <label className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                            Название группы
                                        </label>
                                        <input
                                            type="text"
                                            value={groupNameDraft}
                                            onChange={(e) => setGroupNameDraft(e.target.value)}
                                            maxLength={60}
                                            className="w-full rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] px-3.5 py-2 text-sm text-slate-900 dark:text-[var(--color-text-main)] outline-none focus:border-indigo-500"
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                            Как считать итоги при скрытых записях
                                        </label>
                                        <div className="grid grid-cols-2 gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setHiddenTotalsMode('exclude')}
                                                className={`rounded-xl border px-3 py-2 text-xs font-bold text-left transition-all ${
                                                    hiddenTotalsMode === 'exclude'
                                                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                        : 'border-[var(--color-border-default)] bg-[var(--color-surface)] text-slate-600 dark:text-[var(--color-text-muted)]'
                                                }`}
                                            >
                                                Только видимые
                                                <span className="block text-[10px] font-normal opacity-80">Полная приватность</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setHiddenTotalsMode('masked_row')}
                                                className={`rounded-xl border px-3 py-2 text-xs font-bold text-left transition-all ${
                                                    hiddenTotalsMode === 'masked_row'
                                                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                        : 'border-[var(--color-border-default)] bg-[var(--color-surface)] text-slate-600 dark:text-[var(--color-text-muted)]'
                                                }`}
                                            >
                                                Сводной строкой
                                                <span className="block text-[10px] font-normal opacity-80">«Скрытые операции»</span>
                                            </button>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex justify-end">
                                    <button
                                        type="button"
                                        onClick={handleSaveSettings}
                                        disabled={busyAction === 'settings'}
                                        className="inline-flex items-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
                                    >
                                        <Save className="w-3.5 h-3.5" />
                                        {busyAction === 'settings' ? 'Сохранение...' : 'Сохранить настройки группы'}
                                    </button>
                                </div>

                                {/* Вкладки ролей Партнёр / Участник */}
                                <div className="border-t border-[var(--color-border-default)] pt-4 space-y-4">
                                    <div className="flex items-center gap-2">
                                        {(['partner', 'member'] as const).map(tab => (
                                            <button
                                                key={tab}
                                                type="button"
                                                onClick={() => setActiveRoleTab(tab)}
                                                className={`rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                                                    activeRoleTab === tab
                                                        ? 'bg-indigo-600 text-white shadow-sm'
                                                        : 'border border-[var(--color-border-default)] bg-[var(--color-surface)] text-slate-600 dark:text-[var(--color-text-muted)]'
                                                }`}
                                            >
                                                Роль: {ROLE_LABELS[tab]}
                                            </button>
                                        ))}
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 space-y-2">
                                            <p className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">Видимость общих расходов</p>
                                            <select
                                                value={activeRolePerm.expensesView}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'expensesView', e.target.value as 'all' | 'own' | 'none')}
                                                className="w-full rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-[var(--color-text-main)]"
                                            >
                                                <option value="all">Все общие расходы</option>
                                                <option value="own">Только свои расходы</option>
                                                <option value="none">Скрыть расходы</option>
                                            </select>
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 space-y-2">
                                            <p className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">Видимость общих доходов</p>
                                            <select
                                                value={activeRolePerm.incomesView}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'incomesView', e.target.value as 'all' | 'own' | 'none')}
                                                className="w-full rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-[var(--color-text-main)]"
                                            >
                                                <option value="all">Все общие доходы</option>
                                                <option value="own">Только свои доходы</option>
                                                <option value="none">Скрыть доходы</option>
                                            </select>
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 space-y-2">
                                            <p className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">Редактирование и удаление</p>
                                            <select
                                                value={activeRolePerm.editDeleteScope}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'editDeleteScope', e.target.value as 'all' | 'own' | 'none')}
                                                className="w-full rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-[var(--color-text-main)]"
                                            >
                                                <option value="all">Все общие записи</option>
                                                <option value="own">Только свои записи</option>
                                                <option value="none">Запрещено</option>
                                            </select>
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 flex items-center justify-between gap-3">
                                            <span className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                                Видеть общие копилки и «Всего активов»
                                            </span>
                                            <input
                                                type="checkbox"
                                                checked={activeRolePerm.savingsView}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'savingsView', e.target.checked)}
                                                className="h-4 w-4 accent-emerald-600"
                                            />
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 flex items-center justify-between gap-3">
                                            <span className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                                Добавлять общие расходы
                                            </span>
                                            <input
                                                type="checkbox"
                                                checked={activeRolePerm.canAddExpenses}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'canAddExpenses', e.target.checked)}
                                                className="h-4 w-4 accent-emerald-600"
                                            />
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 flex items-center justify-between gap-3">
                                            <span className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                                Добавлять общие доходы
                                            </span>
                                            <input
                                                type="checkbox"
                                                checked={activeRolePerm.canAddIncomes}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'canAddIncomes', e.target.checked)}
                                                className="h-4 w-4 accent-emerald-600"
                                            />
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 flex items-center justify-between gap-3">
                                            <span className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                                Управлять общими категориями и лимитами
                                            </span>
                                            <input
                                                type="checkbox"
                                                checked={activeRolePerm.canManageCategoriesAndBudgets}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'canManageCategoriesAndBudgets', e.target.checked)}
                                                className="h-4 w-4 accent-emerald-600"
                                            />
                                        </div>

                                        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-3.5 flex items-center justify-between gap-3">
                                            <span className="text-xs font-bold text-slate-700 dark:text-[var(--color-text-main)]">
                                                Управлять общими копилками и плановыми
                                            </span>
                                            <input
                                                type="checkbox"
                                                checked={activeRolePerm.canManageSavingsAndPlanned}
                                                onChange={(e) => updateRolePerm(activeRoleTab, 'canManageSavingsAndPlanned', e.target.checked)}
                                                className="h-4 w-4 accent-emerald-600"
                                            />
                                        </div>
                                    </div>

                                    <div className="flex justify-end">
                                        <button
                                            type="button"
                                            onClick={handleSaveRolePermissions}
                                            disabled={busyAction === 'role_permissions'}
                                            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                                        >
                                            <Save className="w-3.5 h-3.5" />
                                            {busyAction === 'role_permissions' ? 'Сохранение...' : 'Сохранить права ролей'}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Мои личные финансы и видимость для семьи (доступно КАЖДОМУ участнику) */}
                        <div className="rounded-2xl border border-violet-500/25 bg-violet-500/5 p-5 space-y-4">
                            <div className="flex items-center gap-3">
                                <div className="p-2 rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400">
                                    <ProPrivacyEyeIcon className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                        Мои личные финансы и видимость для семьи
                                    </h3>
                                    <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                        Управляйте, кто из семьи видит ваши личные категории, доходы, расходы и копилки. Записи с пометкой «Только я» всегда видны только вам.
                                    </p>
                                </div>
                            </div>

                            <div className="space-y-3">
                                {PERSONAL_ITEMS.map(item => {
                                    const entry = personalSharingDraft[item.key];
                                    return (
                                        <div
                                            key={item.key}
                                            className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-4 space-y-3"
                                        >
                                            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                                                <div>
                                                    <p className="text-sm font-bold text-slate-900 dark:text-[var(--color-text-main)]">
                                                        {item.title}
                                                    </p>
                                                    <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                                        {item.subtitle}
                                                    </p>
                                                </div>
                                                <div className="flex flex-wrap gap-1.5 shrink-0">
                                                    {SHARING_MODES.map(m => (
                                                        <button
                                                            key={m.value}
                                                            type="button"
                                                            onClick={() => setSharingMode(item.key, m.value)}
                                                            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                                                                entry.mode === m.value
                                                                    ? 'bg-violet-600 text-white shadow-sm'
                                                                    : 'border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] text-slate-600 dark:text-[var(--color-text-muted)]'
                                                            }`}
                                                        >
                                                            {m.label}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>

                                            {entry.mode === 'selected' && (
                                                <div className="pt-2 border-t border-[var(--color-border-default)]/70">
                                                    {otherMembers.length === 0 ? (
                                                        <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                                            В семье пока нет других участников — пригласите близких, чтобы выбрать, кому открыть доступ.
                                                        </p>
                                                    ) : (
                                                        <div className="flex flex-wrap gap-2">
                                                            {otherMembers.map(member => {
                                                                const checked = entry.allowedUserIds.includes(member.userId);
                                                                return (
                                                                    <label
                                                                        key={member.userId}
                                                                        className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                                                                            checked
                                                                                ? 'border-violet-500 bg-violet-500/15 text-violet-700 dark:text-violet-300'
                                                                                : 'border-[var(--color-border-default)] bg-[var(--color-surface-soft)] text-slate-600 dark:text-[var(--color-text-muted)]'
                                                                        }`}
                                                                    >
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={checked}
                                                                            onChange={() => toggleAllowedUser(item.key, member.userId)}
                                                                            className="accent-violet-600"
                                                                        />
                                                                        <span>{member.username}</span>
                                                                    </label>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="flex justify-end">
                                <button
                                    type="button"
                                    onClick={handleSavePersonalSharing}
                                    disabled={busyAction === 'personal_sharing'}
                                    className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                                >
                                    <Save className="w-3.5 h-3.5" />
                                    {busyAction === 'personal_sharing' ? 'Сохранение...' : 'Сохранить настройки видимости'}
                                </button>
                            </div>
                        </div>

                        {/* Выход / Роспуск семьи */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--color-border-default)]">
                            <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                {family.role === 'owner'
                                    ? 'При роспуске семьи все участники вернутся к своим личным бюджетам без потери данных.'
                                    : 'При выходе из семьи вы вернётесь к своему личному бюджету в том виде, в каком он был до вступления.'}
                            </p>
                            <button
                                type="button"
                                onClick={() => setConfirmModal(family.role === 'owner' ? 'dissolve' : 'leave')}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
                            >
                                <LogOut className="w-3.5 h-3.5" />
                                {family.role === 'owner' ? 'Распустить семью' : 'Выйти из семьи'}
                            </button>
                        </div>
                    </>
                )}
            </div>

            <Modal
                isOpen={confirmModal !== null}
                onClose={() => setConfirmModal(null)}
                title={confirmModal === 'dissolve' ? 'Распустить семейную группу?' : 'Выйти из семейной группы?'}
            >
                <div className="space-y-4">
                    <p className="text-sm text-slate-600 dark:text-[var(--color-text-muted)]">
                        {confirmModal === 'dissolve'
                            ? 'Все приглашённые участники будут отключены от общего бюджета и вернутся к своим личным аккаунтам. История общего бюджета останется у вас.'
                            : 'Вы отключитесь от общего бюджета семьи и вернётесь к своему личному бюджету. Доступ Семейный PRO, унаследованный от владельца, будет отключён.'}
                    </p>
                    <div className="flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => setConfirmModal(null)}
                            className="rounded-xl border border-[var(--color-border-default)] px-4 py-2 text-sm font-semibold text-slate-700 dark:text-[var(--color-text-main)]"
                        >
                            Отмена
                        </button>
                        <button
                            type="button"
                            onClick={handleLeaveOrDissolve}
                            disabled={busyAction !== null}
                            className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                            {busyAction ? 'Выполнение...' : confirmModal === 'dissolve' ? 'Распустить' : 'Выйти'}
                        </button>
                    </div>
                </div>
            </Modal>
        </div>
    );
};

export default FamilySettingsSection;
