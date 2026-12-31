import React, { useEffect, useState } from 'react';
import { CheckCircle2, CreditCard, Loader2, Sparkles, X } from 'lucide-react';
import {
    createBillingPayment,
    getBillingPlans,
    redeemPromoCode,
    startFreeTrial,
} from '../api';
import type { BillingPlan } from '../api';
import { useAuth } from '../context/AuthContext';
import { markPendingPayment, trackMetrikaGoal } from '../utils/metrika';
import {
    ProBackupVaultIcon,
    ProBurnFlameIcon,
    ProCrownIcon,
    ProDevicesIcon,
    ProExportSheetIcon,
    ProFamilyIcon,
} from './ProIcons';

const FEATURE_TITLES: Record<string, string> = {
    exportReports: 'Экспорт отчётов в Excel (.xlsx) и CSV',
    extendedAnalytics: 'Глубокая аналитика за 12 месяцев и скорость трат',
    extendedBackups: 'Архив до 30 копий, закрепление и сохранение в файл',
    unlimitedDevices: 'Неограниченное число активных устройств',
    familyAccess: 'Совместный семейный доступ до 5 участников',
};

const FALLBACK_PLANS: BillingPlan[] = [
    { id: 'month_1', title: '1 месяц', shortTitle: '1 мес', amountRub: 199, durationDays: 30, months: 1, pricePerMonthRub: 199, discountPercent: 0, badge: null },
    { id: 'month_3', title: '3 месяца', shortTitle: '3 мес', amountRub: 588, durationDays: 90, months: 3, pricePerMonthRub: 196, discountPercent: 2, badge: null },
    { id: 'month_6', title: 'Полгода', shortTitle: '6 мес', amountRub: 999, durationDays: 180, months: 6, pricePerMonthRub: 167, discountPercent: 16, badge: 'Выгодно' },
    { id: 'year_1', title: '1 год', shortTitle: '12 мес', amountRub: 1989, durationDays: 365, months: 12, pricePerMonthRub: 166, discountPercent: 17, badge: 'Максимум выгоды' },
];

const formatRub = (amount: number) => `${amount.toLocaleString('ru-RU')} ₽`;

const ProPaywallModal: React.FC = () => {
    const { isPaywallOpen, paywallFeature, paywallInitialPlanId, closePaywall, entitlements, updateUser } = useAuth();
    const [plans, setPlans] = useState<BillingPlan[]>(FALLBACK_PLANS);
    const [selectedPlanId, setSelectedPlanId] = useState<BillingPlan['id']>('year_1');
    const [paymentsEnabled, setPaymentsEnabled] = useState(true);
    const [isSandbox, setIsSandbox] = useState(false);
    const [isCreatingPayment, setIsCreatingPayment] = useState(false);

    const [isActivatingTrial, setIsActivatingTrial] = useState(false);
    const [showPromoInput, setShowPromoInput] = useState(false);
    const [promoCode, setPromoCode] = useState('');
    const [isRedeemingPromo, setIsRedeemingPromo] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [successMessage, setSuccessMessage] = useState<string | null>(null);

    useEffect(() => {
        if (!isPaywallOpen) return;
        if (paywallInitialPlanId) {
            setSelectedPlanId(paywallInitialPlanId);
        }
        let cancelled = false;
        getBillingPlans()
            .then(({ data }) => {
                if (cancelled) return;
                if (Array.isArray(data.plans) && data.plans.length > 0) {
                    setPlans(data.plans);
                }
                setPaymentsEnabled(Boolean(data.paymentsEnabled));
                setIsSandbox(Boolean(data.isSandbox));
            })
            .catch(() => {
                // Оставляем локальный фолбэк планов
            });
        return () => {
            cancelled = true;
        };
    }, [isPaywallOpen, paywallInitialPlanId]);

    if (!isPaywallOpen) return null;

    const highlightedTitle = paywallFeature ? FEATURE_TITLES[paywallFeature] : null;
    const isLifetimePro = Boolean(entitlements.isLifetime || (entitlements.isPro && entitlements.expiresAt == null));
    const isInheritedPro = Boolean(entitlements.inheritedFromFamily);
    const canPurchase = !isLifetimePro && !isInheritedPro;
    const selectedPlan = plans.find((p) => p.id === selectedPlanId) || plans[plans.length - 1] || FALLBACK_PLANS[0];

    const handleStartTrial = async () => {
        setIsActivatingTrial(true);
        setErrorMessage(null);
        setSuccessMessage(null);
        try {
            const { data } = await startFreeTrial();
            updateUser({ entitlements: data.entitlements });
            trackMetrikaGoal('pro_trial_started');
            setSuccessMessage('Пробный период Семейный PRO на 14 дней активирован!');
            setTimeout(() => {
                setSuccessMessage(null);
                closePaywall();
            }, 900);
        } catch (err: unknown) {
            const e = err as { response?: { data?: { error?: string } } };
            setErrorMessage(e.response?.data?.error || 'Не удалось активировать пробный период.');
        } finally {
            setIsActivatingTrial(false);
        }
    };

    const handleCreatePayment = async () => {
        if (!selectedPlan || !canPurchase) return;
        setIsCreatingPayment(true);
        setErrorMessage(null);
        setSuccessMessage(null);
        try {
            const returnUrl = `${window.location.origin}/settings`;
            const { data } = await createBillingPayment({
                planId: selectedPlan.id,
                clientPlatform: 'web',
                returnUrl,
            });
            if (data.confirmationUrl) {
                if (data.paymentId) {
                    markPendingPayment(data.paymentId);
                }
                window.location.assign(data.confirmationUrl);
            } else {
                setErrorMessage('Платёжный шлюз не вернул ссылку для оплаты.');
            }
        } catch (err: unknown) {
            const e = err as { response?: { data?: { error?: string } } };
            setErrorMessage(e.response?.data?.error || 'Не удалось создать платёж. Попробуйте позже.');
        } finally {
            setIsCreatingPayment(false);
        }
    };

    const handleClosePromoDialog = () => {
        if (isRedeemingPromo) return;
        setShowPromoInput(false);
        setErrorMessage(null);
    };

    const handleRedeemPromo = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!promoCode.trim()) return;
        setIsRedeemingPromo(true);
        setErrorMessage(null);
        setSuccessMessage(null);
        try {
            const { data } = await redeemPromoCode(promoCode.trim());
            updateUser({ entitlements: data.entitlements });
            setPromoCode('');
            setSuccessMessage('Промокод успешно активирован!');
            setTimeout(() => {
                setSuccessMessage(null);
                setShowPromoInput(false);
                closePaywall();
            }, 900);
        } catch (err: unknown) {
            const errorObj = err as { response?: { data?: { error?: string } } };
            setErrorMessage(errorObj.response?.data?.error || 'Не удалось применить промокод.');
        } finally {
            setIsRedeemingPromo(false);
        }
    };

    const features = [
        {
            key: 'familyAccess',
            icon: ProFamilyIcon,
            title: 'Семейный доступ до 5 участников по 1 подписке',
            desc: 'Общий бюджет с гибкими ролями, личными категориями, копилками и приватностью.',
        },
        {
            key: 'extendedAnalytics',
            icon: ProBurnFlameIcon,
            title: 'Глубокая аналитика за 12 мес и скорость трат',
            desc: 'Динамика за год, средняя скорость трат в день и сравнение с прошлым месяцем.',
        },
        {
            key: 'exportReports',
            icon: ProExportSheetIcon,
            title: 'Экспорт отчётов в Excel (.xlsx) и CSV',
            desc: 'Выгрузка сводки, доходов, расходов и копилок за месяц, квартал или год.',
        },
        {
            key: 'extendedBackups',
            icon: ProBackupVaultIcon,
            title: 'До 30 резервных копий и сохранение в файл',
            desc: 'Закрепление важных точек восстановления и экспорт/импорт копий на устройство.',
        },
        {
            key: 'unlimitedDevices',
            icon: ProDevicesIcon,
            title: 'Неограниченно устройств и контроль сессий',
            desc: 'Все телефоны, компьютеры и браузеры семьи без лимита в 2 устройства.',
        },
    ];

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-md p-4 overflow-y-auto"
            onClick={closePaywall}
        >
            <div
                className="relative my-auto w-full max-w-2xl rounded-3xl border border-emerald-500/30 bg-[var(--color-surface)] p-6 md:p-7 shadow-[0_24px_80px_rgba(0,0,0,0.45)] overflow-hidden transition-colors"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="pointer-events-none absolute -top-24 -right-24 h-56 w-56 rounded-full bg-emerald-500/15 blur-3xl" />
                <div className="pointer-events-none absolute -bottom-24 -left-24 h-56 w-56 rounded-full bg-amber-500/10 blur-3xl" />

                <div className="relative z-10 flex items-start justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-500 shadow-inner">
                            <ProCrownIcon className="h-6 w-6" />
                        </div>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
                                    Семейный PRO
                                </span>
                                {entitlements.canStartTrial && (
                                    <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                        14 дней бесплатно
                                    </span>
                                )}
                                {isSandbox && paymentsEnabled && canPurchase && (
                                    <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                        Sandbox
                                    </span>
                                )}
                            </div>
                            <h3 className="mt-1 text-xl font-extrabold tracking-tight text-slate-900 dark:text-[var(--color-text-main)]">
                                Больше аналитики, контроля и надёжности
                            </h3>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={closePaywall}
                        aria-label="Закрыть"
                        className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] p-2 text-slate-500 hover:text-slate-800 dark:text-[var(--color-text-muted)] dark:hover:text-white transition-colors"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                {highlightedTitle && !entitlements.isPro && (
                    <div className="relative z-10 mt-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                        Вы открыли функцию PRO: <strong className="font-bold">{highlightedTitle}</strong>
                    </div>
                )}

                {entitlements.isPro && (
                    <div className="relative z-10 mt-4 flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                        <span className="flex items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            {isInheritedPro
                                ? `Семейный PRO активен от владельца семьи${entitlements.familyOwnerName ? ` (${entitlements.familyOwnerName})` : ''}`
                                : entitlements.isTrial
                                    ? `Триал Семейный PRO активен (осталось ${entitlements.daysRemaining ?? 0} дн.) — при оплате дни суммируются`
                                    : isLifetimePro
                                        ? 'Подписка Семейный PRO активна навсегда'
                                        : `Подписка Семейный PRO активна (осталось ${entitlements.daysRemaining ?? 0} дн.) — можно продлить заранее`}
                        </span>
                    </div>
                )}

                {/* Сетка 4 тарифов (разовая оплата без автосписаний) */}
                {canPurchase && (
                    <div className="relative z-10 mt-4 space-y-2.5">
                        <div className="flex items-center justify-between">
                            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[var(--color-text-muted)]">
                                Выберите период (разовая оплата, без автосписаний)
                            </p>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                            {plans.map((plan) => {
                                const isSelected = plan.id === selectedPlan.id;
                                return (
                                    <button
                                        key={plan.id}
                                        type="button"
                                        onClick={() => {
                                            setSelectedPlanId(plan.id);
                                            setErrorMessage(null);
                                        }}
                                        className={`relative flex flex-col items-start justify-between rounded-2xl border p-3.5 text-left transition-all ${
                                            isSelected
                                                ? 'border-emerald-500 bg-emerald-500/12 ring-2 ring-emerald-500/25 shadow-sm'
                                                : 'border-[var(--color-border-default)] bg-[var(--color-surface-soft)]/60 hover:border-emerald-500/40'
                                        }`}
                                    >
                                        {plan.badge && (
                                            <span className="mb-1.5 inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300">
                                                <Sparkles className="h-2.5 w-2.5" />
                                                {plan.discountPercent > 0 ? `−${plan.discountPercent}%` : plan.badge}
                                            </span>
                                        )}
                                        <span className="text-xs font-bold text-slate-600 dark:text-[var(--color-text-muted)]">
                                            {plan.title}
                                        </span>
                                        <span className="mt-1 text-lg font-extrabold tabular-nums text-slate-900 dark:text-[var(--color-text-main)]">
                                            {formatRub(plan.amountRub)}
                                        </span>
                                        <span className="mt-0.5 text-[11px] font-medium tabular-nums text-slate-500 dark:text-[var(--color-text-muted)]">
                                            {plan.pricePerMonthRub} ₽ / мес
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Компактный список преимуществ */}
                <div className="relative z-10 mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {features.map((item) => {
                        const IconComponent = item.icon;
                        const isHighlighted = paywallFeature === item.key;
                        return (
                            <div
                                key={item.key}
                                className={`flex items-start gap-3 rounded-2xl border p-3 transition-colors ${
                                    isHighlighted
                                        ? 'border-emerald-500/50 bg-emerald-500/10'
                                        : 'border-[var(--color-border-default)] bg-[var(--color-surface-soft)]/50'
                                }`}
                            >
                                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300">
                                    <IconComponent className="h-4 w-4" />
                                </div>
                                <div className="min-w-0 flex-1">
                                    <p className="text-xs font-bold text-slate-800 dark:text-[var(--color-text-main)]">
                                        {item.title}
                                    </p>
                                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-[var(--color-text-muted)]">
                                        {item.desc}
                                    </p>
                                </div>
                            </div>
                        );
                    })}
                </div>

                {errorMessage && (
                    <div className="relative z-10 mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-300">
                        {errorMessage}
                    </div>
                )}

                {successMessage && (
                    <div className="relative z-10 mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>{successMessage}</span>
                    </div>
                )}

                {/* Кнопки действий */}
                <div className="relative z-10 mt-5 space-y-2.5">
                    {canPurchase && paymentsEnabled && (
                        <button
                            type="button"
                            onClick={handleCreatePayment}
                            disabled={isCreatingPayment || isActivatingTrial}
                            className="flex w-full items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-5 py-3.5 text-sm font-bold text-white shadow-[0_10px_28px_rgba(16,185,129,0.35)] transition-all hover:opacity-95 disabled:opacity-60"
                        >
                            {isCreatingPayment ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <CreditCard className="h-4 w-4" />
                            )}
                            <span>
                                {isCreatingPayment
                                    ? 'Переход к оплате...'
                                    : entitlements.isPro
                                        ? `Продлить на ${selectedPlan.title} — ${formatRub(selectedPlan.amountRub)} (СБП / Карта)`
                                        : `Оплатить ${formatRub(selectedPlan.amountRub)} за ${selectedPlan.title} (СБП / Карта)`}
                            </span>
                        </button>
                    )}

                    {canPurchase && !paymentsEnabled && (
                        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                            Онлайн-оплата временно отключена на сервере. Вы можете использовать 14-дневный триал или промокод ниже.
                        </div>
                    )}

                    {entitlements.canStartTrial && (
                        <button
                            type="button"
                            onClick={handleStartTrial}
                            disabled={isActivatingTrial || isCreatingPayment}
                            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-5 py-3 text-sm font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/18 transition-colors disabled:opacity-60"
                        >
                            {isActivatingTrial ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <ProCrownIcon className="h-4 w-4" />
                            )}
                            <span>
                                {isActivatingTrial
                                    ? 'Активируем пробный период...'
                                    : 'Включить 14 дней PRO бесплатно (без карты)'}
                            </span>
                        </button>
                    )}

                    {!isLifetimePro && !isInheritedPro && (
                        <div className="pt-1 text-center">
                            <button
                                type="button"
                                onClick={() => {
                                    setErrorMessage(null);
                                    setSuccessMessage(null);
                                    setShowPromoInput(true);
                                }}
                                className="mx-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400 transition-colors"
                            >
                                <span>У меня есть промокод</span>
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {showPromoInput && !isLifetimePro && (
                <div
                    className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
                    onClick={handleClosePromoDialog}
                >
                    <div
                        className="w-full max-w-md rounded-3xl border border-emerald-500/35 bg-[var(--color-surface)] p-6 shadow-[0_24px_80px_rgba(0,0,0,0.5)]"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3">
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-500">
                                    <ProCrownIcon className="h-5 w-5" />
                                </div>
                                <div>
                                    <h4 className="text-base font-extrabold text-slate-900 dark:text-[var(--color-text-main)]">
                                        Активация промокода
                                    </h4>
                                    <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                        Введите промокод для активации тарифа Семейный PRO
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleClosePromoDialog}
                                disabled={isRedeemingPromo}
                                aria-label="Закрыть"
                                className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] p-1.5 text-slate-500 hover:text-slate-800 dark:text-[var(--color-text-muted)] dark:hover:text-white"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        <form onSubmit={handleRedeemPromo} className="mt-4 space-y-3">
                            <input
                                type="text"
                                autoFocus
                                value={promoCode}
                                onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                                placeholder="Промокод"
                                disabled={isRedeemingPromo || Boolean(successMessage)}
                                className="w-full rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] px-4 py-3 text-sm font-semibold uppercase tracking-wider text-slate-900 dark:text-[var(--color-text-main)] outline-none focus:border-emerald-500"
                            />

                            {errorMessage && (
                                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-600 dark:text-rose-300">
                                    {errorMessage}
                                </div>
                            )}

                            {successMessage && (
                                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                                    <span>{successMessage}</span>
                                </div>
                            )}

                            <div className="flex gap-2.5 pt-1">
                                <button
                                    type="button"
                                    onClick={handleClosePromoDialog}
                                    disabled={isRedeemingPromo}
                                    className="flex-1 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] py-2.5 text-xs font-semibold text-slate-600 dark:text-[var(--color-text-muted)]"
                                >
                                    Отмена
                                </button>
                                <button
                                    type="submit"
                                    disabled={isRedeemingPromo || !promoCode.trim() || Boolean(successMessage)}
                                    className="flex-[1.3] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 py-2.5 text-xs font-bold text-white transition-opacity hover:opacity-95 disabled:opacity-50"
                                >
                                    {isRedeemingPromo ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                    <span>{isRedeemingPromo ? 'Проверка...' : 'Применить'}</span>
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProPaywallModal;
