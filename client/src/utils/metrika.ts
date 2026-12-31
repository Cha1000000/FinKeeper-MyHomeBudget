import type { BillingPaymentEntry } from '../api';

const METRIKA_ID = 114875687;
const PENDING_PAYMENTS_KEY = 'fk_pending_payment_ids_v1';
const REPORTED_PAYMENTS_KEY = 'fk_reported_payment_ids_v1';
const VALID_PLAN_IDS = new Set(['month_1', 'month_3', 'month_6', 'year_1']);

declare global {
    interface Window {
        ym?: {
            (counterId: number, action: string, ...args: unknown[]): void;
            a?: unknown[][];
            l?: number;
        };
        dataLayer?: Array<Record<string, unknown>>;
    }
}

let metrikaInitialized = false;

function isProductionTrackingHost(): boolean {
    if (typeof window === 'undefined') return false;
    const host = window.location.hostname.toLowerCase();
    return host === 'app.finkeeper24.ru' || host === 'finkeeper24.ru' || host === 'www.finkeeper24.ru';
}

export function initMetrikaForConversions(): void {
    if (metrikaInitialized || !isProductionTrackingHost()) {
        return;
    }
    metrikaInitialized = true;

    try {
        window.dataLayer = window.dataLayer || [];
        if (!window.ym) {
            const queueFn = function (...args: unknown[]) {
                (queueFn.a = queueFn.a || []).push(args);
            } as NonNullable<Window['ym']>;
            queueFn.l = Date.now();
            window.ym = queueFn;
        }

        const scriptSrc = `https://mc.yandex.ru/metrika/tag.js?id=${METRIKA_ID}`;
        const alreadyLoaded = Array.from(document.scripts).some((s) => s.src === scriptSrc);
        if (!alreadyLoaded) {
            const script = document.createElement('script');
            script.async = true;
            script.src = scriptSrc;
            document.head.appendChild(script);
        }

        // Strictly no Webvisor/Clickmap inside personal financial cabinet: attribution + purchase goals only.
        window.ym(METRIKA_ID, 'init', {
            webvisor: false,
            clickmap: false,
            trackLinks: false,
            accurateTrackBounce: true,
            ecommerce: 'dataLayer',
            referrer: document.referrer,
            url: window.location.href,
        });
    } catch {
        // Ignore analytics initialization errors in restricted browsers / ad blockers
    }
}

export function trackMetrikaGoal(goal: string, params?: Record<string, unknown>): void {
    if (!isProductionTrackingHost()) {
        return;
    }
    try {
        initMetrikaForConversions();
        if (params) {
            window.ym?.(METRIKA_ID, 'reachGoal', goal, params);
        } else {
            window.ym?.(METRIKA_ID, 'reachGoal', goal);
        }
    } catch {
        // Ignore analytics errors
    }
}

function readIdList(key: string): number[] {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((n): n is number => Number.isInteger(n) && n > 0);
    } catch {
        return [];
    }
}

function writeIdList(key: string, ids: number[]): void {
    try {
        const deduped = Array.from(new Set(ids)).slice(-50);
        localStorage.setItem(key, JSON.stringify(deduped));
    } catch {
        // Ignore storage errors
    }
}

export function markPendingPayment(paymentId: number): void {
    if (!Number.isInteger(paymentId) || paymentId <= 0) return;
    const current = readIdList(PENDING_PAYMENTS_KEY);
    if (!current.includes(paymentId)) {
        writeIdList(PENDING_PAYMENTS_KEY, [...current, paymentId]);
    }
}

export function reportPaidConversionOnce(payment: {
    id: number;
    planId: string;
    planTitle?: string;
    amountRub: number;
    status: string;
}): boolean {
    if (payment.status !== 'succeeded' || !Number.isInteger(payment.id) || payment.id <= 0) {
        return false;
    }
    const reported = readIdList(REPORTED_PAYMENTS_KEY);
    if (reported.includes(payment.id)) {
        return false;
    }

    writeIdList(REPORTED_PAYMENTS_KEY, [...reported, payment.id]);
    const pending = readIdList(PENDING_PAYMENTS_KEY).filter((id) => id !== payment.id);
    writeIdList(PENDING_PAYMENTS_KEY, pending);

    const amount = Number(payment.amountRub) || 0;
    trackMetrikaGoal('pro_payment_succeeded', {
        order_price: amount,
        currency: 'RUB',
        plan_id: payment.planId,
    });
    if (VALID_PLAN_IDS.has(payment.planId)) {
        trackMetrikaGoal(`pro_paid_${payment.planId}`, {
            order_price: amount,
            currency: 'RUB',
        });
    }

    try {
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({
            ecommerce: {
                currencyCode: 'RUB',
                purchase: {
                    actionField: {
                        id: String(payment.id),
                        revenue: amount,
                    },
                    products: [
                        {
                            id: payment.planId,
                            name: payment.planTitle || `Семейный PRO (${payment.planId})`,
                            price: amount,
                            category: 'Семейный PRO',
                            quantity: 1,
                        },
                    ],
                },
            },
        });
    } catch {
        // Ignore dataLayer errors
    }

    return true;
}

export function reconcilePendingPayments(payments: BillingPaymentEntry[]): void {
    const pendingIds = readIdList(PENDING_PAYMENTS_KEY);
    if (pendingIds.length === 0 || !Array.isArray(payments) || payments.length === 0) {
        return;
    }
    for (const payment of payments) {
        if (!pendingIds.includes(payment.id)) continue;
        if (payment.status === 'succeeded') {
            reportPaidConversionOnce(payment);
        } else if (payment.status === 'canceled' || payment.status === 'failed') {
            const nextPending = readIdList(PENDING_PAYMENTS_KEY).filter((id) => id !== payment.id);
            writeIdList(PENDING_PAYMENTS_KEY, nextPending);
        }
    }
}
