const BILLING_PLANS = Object.freeze([
    Object.freeze({
        id: 'month_1',
        title: '1 месяц',
        shortTitle: '1 мес',
        amountRub: 199,
        durationDays: 30,
        months: 1,
        pricePerMonthRub: 199,
        discountPercent: 0,
        badge: null,
    }),
    Object.freeze({
        id: 'month_3',
        title: '3 месяца',
        shortTitle: '3 мес',
        amountRub: 588,
        durationDays: 90,
        months: 3,
        pricePerMonthRub: 196,
        discountPercent: 2,
        badge: null,
    }),
    Object.freeze({
        id: 'month_6',
        title: 'Полгода',
        shortTitle: '6 мес',
        amountRub: 999,
        durationDays: 180,
        months: 6,
        pricePerMonthRub: 167,
        discountPercent: 16,
        badge: 'Выгодно',
    }),
    Object.freeze({
        id: 'year_1',
        title: '1 год',
        shortTitle: '12 мес',
        amountRub: 1989,
        durationDays: 365,
        months: 12,
        pricePerMonthRub: 166,
        discountPercent: 17,
        badge: 'Максимум выгоды',
    }),
]);

const PLAN_BY_ID = new Map(BILLING_PLANS.map(plan => [plan.id, plan]));

function getBillingPlans() {
    return BILLING_PLANS;
}

function getBillingPlanById(planId) {
    if (typeof planId !== 'string') return null;
    return PLAN_BY_ID.get(planId.trim()) || null;
}

module.exports = {
    BILLING_PLANS,
    getBillingPlans,
    getBillingPlanById,
};
