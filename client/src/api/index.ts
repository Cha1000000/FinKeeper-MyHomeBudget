import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { AUTH_LOGOUT_REQUIRED_EVENT, clearToken, getToken, setAuthNotice } from '../auth/tokenStorage';
import { refreshRememberedSession } from '../auth/sessionRecovery';

const api = axios.create({
    baseURL: '/api',
});

// Add a request interceptor
api.interceptors.request.use(
  (config) => {
    // Веб всегда актуален (деплоится вместе с сервером): сервер не включает для него режим старых клиентов
    config.headers['X-App-Platform'] = 'web';
    const token = getToken();
    if (token) {
      config.headers['Authorization'] = 'Bearer ' + token;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

let isRefreshing = false;
let failedQueue: Array<{
    resolve: (token: string) => void;
    reject: (error: unknown) => void;
}> = [];

function processQueue(error: unknown, token: string | null) {
    failedQueue.forEach(pending => {
        if (error || !token) {
            pending.reject(error);
        } else {
            pending.resolve(token);
        }
    });
    failedQueue = [];
}

function isAuthEndpoint(url: string): boolean {
    return (
        url.includes('/auth/login') ||
        url.includes('/auth/register') ||
        url.includes('/auth/refresh') ||
        url.includes('/auth/oauth/exchange') ||
        url.includes('/auth/password-recovery/') ||
        url.includes('/auth/email-verification/') ||
        url.includes('/auth/logout')
    );
}

function shouldAttemptRefresh(error: AxiosError, requestUrl: string, alreadyRetried: boolean): boolean {
    if (isAuthEndpoint(requestUrl) || alreadyRetried) {
        return false;
    }

    const status = error.response?.status;
    const errorCode = (error.response?.data as { code?: string } | undefined)?.code;

    return status === 401 || (status === 403 && errorCode === 'invalid_access_token');
}

api.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
        const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };
        const requestUrl = originalRequest?.url ?? '';

        if (shouldAttemptRefresh(error, requestUrl, Boolean(originalRequest._retry))) {
            if (isRefreshing) {
                return new Promise<string>((resolve, reject) => {
                    failedQueue.push({ resolve, reject });
                }).then(token => {
                    originalRequest.headers['Authorization'] = 'Bearer ' + token;
                    return api(originalRequest);
                });
            }

            isRefreshing = true;
            originalRequest._retry = true;

            try {
                const data = await refreshRememberedSession();
                const newToken = data?.accessToken || data?.token;
                if (!newToken) {
                    throw new Error('No token in refresh response');
                }

                processQueue(null, newToken);

                originalRequest.headers['Authorization'] = 'Bearer ' + newToken;
                return api(originalRequest);
            } catch (refreshError: unknown) {
                const axiosError = refreshError as AxiosError;
                const status = axiosError.response?.status;
                
                // Only force logout if the refresh token is invalid (401) or forbidden (403)
                // Network errors or 5xx server errors should NOT log the user out
                if (status === 401 || status === 403) {
                    processQueue(refreshError, null);
                    setAuthNotice('session-expired');
                    clearToken();
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new Event(AUTH_LOGOUT_REQUIRED_EVENT));
                    }
                } else {
                    // For other errors (network, 500), just fail the request but keep the session
                    processQueue(refreshError, null);
                }
                
                return Promise.reject(refreshError);
            } finally {
                isRefreshing = false;
            }
        }

        const status = error.response?.status;
        const errorCode = (error.response?.data as { code?: string } | undefined)?.code;
        const shouldForceLogout = !isAuthEndpoint(requestUrl) && (
            status === 401 ||
            (status === 403 && errorCode === 'invalid_access_token')
        );

        if (shouldForceLogout) {
            setAuthNotice('session-expired');
            clearToken();
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new Event(AUTH_LOGOUT_REQUIRED_EVENT));
            }
        }

        return Promise.reject(error);
    }
);

// Auth Endpoints
export interface AuthData {
    username: string;
    password?: string;
    rememberMe?: boolean;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
}

export interface DebugTokenPreview {
    token: string;
    expiresAt: string;
}

export interface EntitlementFeatures {
    exportReports: boolean;
    extendedAnalytics: boolean;
    extendedBackups: boolean;
    unlimitedDevices: boolean;
    familyAccess: boolean;
    prioritySupport: boolean;
}

export interface EntitlementLimits {
    maxBackups: number;
    maxDevices: number;
    analyticsMonths: number;
    maxFamilyMembers: number;
}

export interface Entitlements {
    plan: string;
    status: string;
    isPro: boolean;
    isTrial: boolean;
    isLifetime?: boolean;
    trialUsed: boolean;
    canStartTrial: boolean;
    startedAt: string | null;
    expiresAt: string | null;
    daysRemaining: number | null;
    source: string;
    inheritedFromFamily?: boolean;
    familyOwnerName?: string | null;
    features: EntitlementFeatures;
    limits: EntitlementLimits;
}

export type FamilyRole = 'owner' | 'partner' | 'member';
export type VisibilityScope = 'family' | 'personal' | 'private';
export type HiddenTotalsMode = 'exclude' | 'masked_row';
export type ViewScope = 'all' | 'own' | 'none';
export type EditScope = 'all' | 'own' | 'none';
export type PersonalSharingMode = 'none' | 'selected' | 'all';

export interface RolePermissionSet {
    expensesView: ViewScope;
    incomesView: ViewScope;
    savingsView: boolean;
    canAddExpenses: boolean;
    canAddIncomes: boolean;
    editDeleteScope: EditScope;
    canManageCategoriesAndBudgets: boolean;
    canManageSavingsAndPlanned: boolean;
}

export interface RolePermissions {
    partner: RolePermissionSet;
    member: RolePermissionSet;
}

export interface PersonalSharingEntry {
    mode: PersonalSharingMode;
    allowedUserIds: number[];
}

export interface PersonalSharingSettings {
    categories: PersonalSharingEntry;
    incomes: PersonalSharingEntry;
    expenses: PersonalSharingEntry;
    savings: PersonalSharingEntry;
}

export interface FamilyMember {
    id: number;
    userId: number;
    username: string;
    role: FamilyRole;
    joinedAt: string;
    isCurrentUser: boolean;
    permissionsOverride: Partial<RolePermissionSet> | null;
    effectivePermissions: RolePermissionSet | null;
}

export interface FamilyInvite {
    id: number;
    code: string;
    role: 'partner' | 'member';
    expiresAt: string;
    createdAt: string;
}

export interface FamilyGroup {
    id: number;
    name: string;
    ownerUserId: number;
    hiddenTotalsMode: HiddenTotalsMode;
    rolePermissions: RolePermissions;
}

export interface FamilyStatusResponse {
    inFamily: boolean;
    group: FamilyGroup | null;
    role: FamilyRole | null;
    effectivePermissions: RolePermissionSet;
    personalSharing: PersonalSharingSettings;
    members: FamilyMember[];
    invites: FamilyInvite[];
    maxMembers: number;
}

export interface MaskedSummaryRow {
    author_user_id: number;
    author_name: string;
    count: number;
    total_amount: number;
}

export interface User {
    id: number;
    username: string;
    email: string | null;
    emailConfirmed: boolean;
    recoverabilityStatus: 'protected' | 'unprotected';
    canSelfRecover: boolean;
    recoveryEmail: string | null;
    recoveryEmailConfirmed: boolean;
    recoveryEmailSource: 'account' | 'social' | null;
    recoveryEmailProvider: string | null;
    created_at?: string;
    linkedAuthProviders: Array<{
        provider: string;
        email: string | null;
        emailVerified: boolean;
    }>;
    entitlements?: Entitlements;
    family?: FamilyStatusResponse;
}

export interface AuthResponse {
    token: string;
    accessToken: string;
    refreshToken?: string;
    user: User;
}

export interface SocialProvider {
    id: string;
    displayName: string;
    enabled: boolean;
}

export interface PasswordRecoveryRequestResponse {
    success: boolean;
    message: string;
    debug?: {
        passwordReset?: DebugTokenPreview & {
            username?: string;
            source?: string;
        };
        passwordResets?: Array<DebugTokenPreview & {
            username?: string;
            source?: string;
        }>;
    };
}

export interface PasswordRecoveryConfirmResponse {
    success: boolean;
}

export interface EmailVerificationResponse {
    success: boolean;
    user: User;
}

export interface EmailDeliveryStatus {
    delivered: boolean;
    reason: string | null;
}

export interface UserEmailUpdateResponse {
    success: boolean;
    verificationRequired: boolean;
    user: User;
    delivery?: EmailDeliveryStatus;
    debug?: {
        emailVerification?: DebugTokenPreview;
    };
}

export interface UserEmailVerificationRequestResponse {
    success: boolean;
    verificationRequired: boolean;
    user: User;
    delivery?: EmailDeliveryStatus;
    debug?: {
        emailVerification?: DebugTokenPreview;
    };
}

export interface BackupEntrySummary {
    categories: number;
    incomeSources: number;
    savingsGoals: number;
    months: number;
    incomes: number;
    expenses: number;
    budgets: number;
    savingsTransactions: number;
    autoCreatedRecords?: number;
    plannedOverrides?: number;
}

export interface BackupEntry {
    id: number;
    createdAt: string;
    isPinned?: boolean;
    sizeBytes: number;
    summary: BackupEntrySummary;
}

export interface BackupListResponse {
    backups: BackupEntry[];
    maxBackups?: number;
    isExtended?: boolean;
}

export interface RestoreBackupResponse {
    success: boolean;
    backup: BackupEntry;
}

export interface UserSessionEntry {
    id: number;
    platform: string;
    deviceName: string;
    ip: string | null;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
    isCurrent: boolean;
}

export interface UserSessionsResponse {
    sessions: UserSessionEntry[];
    maxDevices: number;
    isUnlimited: boolean;
}

export interface BillingMutationResponse {
    success: boolean;
    entitlements: Entitlements;
}

export interface BillingPlan {
    id: 'month_1' | 'month_3' | 'month_6' | 'year_1';
    title: string;
    shortTitle: string;
    amountRub: number;
    durationDays: number;
    months: number;
    pricePerMonthRub: number;
    discountPercent: number;
    badge: string | null;
}

export interface BillingCatalogResponse {
    provider: 'mock' | 'yookassa' | 'disabled';
    paymentsEnabled: boolean;
    isSandbox: boolean;
    plans: BillingPlan[];
}

export interface CreateBillingPaymentResponse {
    paymentId: number;
    externalPaymentId: string;
    planId: string;
    planTitle: string;
    amountRub: number;
    status: string;
    confirmationUrl: string;
    provider: string;
    isSandbox: boolean;
}

export interface BillingPaymentEntry {
    id: number;
    provider: string;
    externalPaymentId: string | null;
    planId: string;
    planTitle: string;
    amountRub: number;
    status: 'pending' | 'succeeded' | 'canceled' | 'refunded' | string;
    createdAt: string;
    updatedAt: string;
}

export interface AnalyticsCategoryComparison {
    categoryId: number;
    categoryName: string;
    currentAmount: number;
    previousAmount: number;
    deltaAmount: number;
    deltaPercent: number | null;
}

export interface AnalyticsInsightsResponse {
    year: number;
    month: number;
    burnRate: {
        totalExpenses: number;
        plannedExpenses: number;
        daysInMonth: number;
        elapsedDays: number;
        dailyBurnRate: number;
        projectedLinearExpenses: number;
        projectedWithPlannedExpenses: number;
    };
    comparison: {
        previousYear: number;
        previousMonth: number;
        previousMonthIncome: number;
        previousMonthExpenses: number;
        expenseDeltaAmount: number;
        expenseDeltaPercent: number | null;
        categories: AnalyticsCategoryComparison[];
    };
}

export const loginUser = (data: AuthData) => api.post<AuthResponse>('/auth/login', data);
export const registerUser = (data: AuthData) => api.post<AuthResponse>('/auth/register', data);
export const getMe = () => api.get<User>('/auth/me');
export const getSocialProviders = () => api.get<{ providers: SocialProvider[] }>('/auth/social/providers', {
    params: {
        _: Date.now(),
    },
    headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
    },
});
export const exchangeSocialAuthCode = (code: string, rememberMe: boolean = false) => api.post<AuthResponse>('/auth/oauth/exchange', { code, rememberMe });
export const requestPasswordRecovery = (email: string) => api.post<PasswordRecoveryRequestResponse>('/auth/password-recovery/request', { email });
export const confirmPasswordRecovery = (token: string, newPassword: string) => api.post<PasswordRecoveryConfirmResponse>('/auth/password-recovery/confirm', { token, newPassword });
export const confirmEmailVerification = (token: string) => api.post<EmailVerificationResponse>('/auth/email-verification/confirm', { token });

// User Settings
export const updateUsername = (newUsername: string) => api.put('/user/rename', { newUsername });
export const updatePassword = (currentPassword: string, newPassword: string) => api.put('/user/password', { currentPassword, newPassword });
export const updateUserEmail = (email: string) => api.put<UserEmailUpdateResponse>('/user/email', { email });
export const clearUserEmail = () => api.put<UserEmailUpdateResponse>('/user/email', { email: '' });
export const requestEmailVerification = () => api.post<UserEmailVerificationRequestResponse>('/user/email/verification/request');
export const getBackupEntries = () => api.get<BackupListResponse>('/user/backups');
export const restoreBackup = (backupId: number, confirmationText: string) => api.post<RestoreBackupResponse>('/user/restore', { backupId, confirmationText });
export const createManualBackup = () => api.post('/user/backup');
export const togglePinBackup = (backupId: number, isPinned?: boolean) =>
    api.put<{ success: boolean; backup: BackupEntry }>(`/user/backups/${backupId}/pin`, isPinned !== undefined ? { isPinned } : {});
export const exportBackupJson = (backupId: number) =>
    api.get<Blob>(`/user/backups/${backupId}/export`, { responseType: 'blob' });
export const importBackupJson = (payload: { backup: unknown; restoreImmediately?: boolean; confirmationText?: string }) =>
    api.post<{ success: boolean; restored: boolean; backup: BackupEntry }>('/user/backups/import', payload);

export const getUserSessions = () => api.get<UserSessionsResponse>('/user/sessions');
export const revokeUserSession = (sessionId: number) =>
    api.delete<{ success: boolean; id: number }>(`/user/sessions/${sessionId}`);

export const getBillingStatus = () => api.get<{ entitlements: Entitlements }>('/billing/status');
export const getBillingPlans = () => api.get<BillingCatalogResponse>('/billing/plans');
export const createBillingPayment = (data: { planId: string; clientPlatform?: string; returnUrl?: string }) =>
    api.post<CreateBillingPaymentResponse>('/billing/create-payment', data);
export const getBillingPayments = () => api.get<{ payments: BillingPaymentEntry[] }>('/billing/payments');
export const syncBillingPayment = (paymentId: number) =>
    api.get<{ payment: BillingPaymentEntry; entitlements: Entitlements }>(`/billing/payments/${paymentId}/sync`);
export const startFreeTrial = () => api.post<BillingMutationResponse>('/billing/start-trial');
export const redeemPromoCode = (code: string) => api.post<BillingMutationResponse>('/billing/redeem-promo', { code });

// Family Access
export const getFamilyStatus = () => api.get<FamilyStatusResponse>('/family/status');
export const createFamilyGroup = (name: string) =>
    api.post<{ success: boolean; family: FamilyStatusResponse }>('/family/create', { name });
export const updateFamilySettings = (data: { name?: string; hiddenTotalsMode?: HiddenTotalsMode }) =>
    api.put<{ success: boolean; family: FamilyStatusResponse }>('/family/settings', data);
export const updateFamilyRolePermissions = (data: Partial<RolePermissions>) =>
    api.put<{ success: boolean; family: FamilyStatusResponse }>('/family/role-permissions', data);
export const updateFamilyMember = (
    userId: number,
    data: { role?: 'partner' | 'member'; permissionsOverride?: Partial<RolePermissionSet> | null }
) => api.put<{ success: boolean; family: FamilyStatusResponse }>(`/family/members/${userId}`, data);
export const removeFamilyMember = (userId: number) =>
    api.delete<{ success: boolean; family: FamilyStatusResponse }>(`/family/members/${userId}`);
export const updateFamilyPersonalSharing = (data: Partial<PersonalSharingSettings>) =>
    api.put<{ success: boolean; family: FamilyStatusResponse }>('/family/personal-sharing', data);
export const createFamilyInvite = (role: 'partner' | 'member') =>
    api.post<{ success: boolean; invite: FamilyInvite; family: FamilyStatusResponse }>('/family/invites', { role });
export const revokeFamilyInvite = (inviteId: number) =>
    api.delete<{ success: boolean; family: FamilyStatusResponse }>(`/family/invites/${inviteId}`);
export const joinFamilyByCode = (code: string) =>
    api.post<{ success: boolean; family: FamilyStatusResponse; entitlements: Entitlements }>('/family/join', { code });
export const leaveFamilyGroup = () =>
    api.post<{ success: boolean; family: FamilyStatusResponse; entitlements: Entitlements }>('/family/leave');
export const deleteFamilyGroup = () =>
    api.delete<{ success: boolean; family: FamilyStatusResponse; entitlements: Entitlements }>('/family/group');

export interface Category {
    id: number;
    name: string;
    is_active: number;
    is_fixed: number;
    fixed_amount: number | null;
    auto_day: number | null;
    require_confirm: number;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export interface IncomeSource {
    id: number;
    name: string;
    is_active: number;
    is_fixed: number;
    fixed_amount: number | null;
    auto_day: number | null;
    require_confirm: number;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export interface Month {
    id: number;
    year: number;
    month: number;
}

export interface Income {
    id: number;
    month_id: number;
    source: string;
    amount: number;
    date: string;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export interface Expense {
    id: number;
    month_id: number;
    category_id: number;
    amount: number;
    date: string;
    comment: string;
    category_name?: string;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export interface Budget {
    id: number;
    month_id: number;
    category_id: number;
    limit_amount: number;
    category_name?: string;
}

export const getCategories = () => api.get<Category[]>('/categories');
export const reorderCategories = (ids: number[]) => api.put('/categories/reorder', { ids });

export const getIncomeSources = () => api.get<IncomeSource[]>('/income_sources');
export const addIncomeSource = (data: { name: string; visibility?: VisibilityScope; is_fixed?: number; fixed_amount?: number | null; auto_day?: number | null; require_confirm?: number }) =>
    api.post<IncomeSource>('/income_sources', data);
export const updateIncomeSource = (id: number, data: { name?: string; is_active?: number; visibility?: VisibilityScope; is_fixed?: number; fixed_amount?: number | null; auto_day?: number | null; require_confirm?: number }) =>
    api.put(`/income_sources/${id}`, data);
export const deleteIncomeSource = (id: number) => api.delete(`/income_sources/${id}`);

export const getMonths = () => api.get<Month[]>('/months');
export const ensureMonth = (year: number, month: number) => api.post<Month>('/months/ensure', { year, month });

export const getIncomes = (monthId: number) => api.get<Income[]>(`/months/${monthId}/incomes`);
export const addIncome = (data: Omit<Income, 'id' | 'author_user_id' | 'author_name'>) => api.post<Income>('/incomes', data);
export const updateIncome = (id: number, data: { amount: number; visibility?: VisibilityScope }) => api.put(`/incomes/${id}`, data);
export const deleteIncome = (id: number) => api.delete(`/incomes/${id}`);

export const getExpenses = (monthId: number) => api.get<Expense[]>(`/months/${monthId}/expenses`);
export const addExpense = (data: Omit<Expense, 'id' | 'category_name' | 'author_user_id' | 'author_name'>) => api.post<Expense>('/expenses', data);
export const updateExpense = (id: number, data: { amount: number; comment?: string; visibility?: VisibilityScope }) => api.put(`/expenses/${id}`, data);
export const deleteExpense = (id: number) => api.delete(`/expenses/${id}`);

export const getBudgets = (monthId: number) => api.get<Budget[]>(`/months/${monthId}/budgets`);
export const setBudget = (data: { month_id: number, category_id: number, limit_amount: number }) => api.post<Budget>('/budgets', data);

export interface SavingsGoal {
    id: number;
    name: string;
    target_amount: number;
    current_amount: number;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export interface SavingsTransaction {
    id: number;
    goal_id: number;
    amount: number;
    date: string;
    month_id: number;
    author_user_id?: number | null;
    author_name?: string | null;
    visibility?: VisibilityScope;
}

export const getSavingsGoals = () => api.get<SavingsGoal[]>('/savings_goals');
export const addSavingsGoal = (data: { name: string; target_amount: number; visibility?: VisibilityScope }) => api.post<SavingsGoal>('/savings_goals', data);
export const updateSavingsGoal = (id: number, data: { name?: string; target_amount?: number; current_amount?: number; visibility?: VisibilityScope }) => api.put(`/savings_goals/${id}`, data);
export const deleteSavingsGoal = (id: number) => api.delete(`/savings_goals/${id}`);
export const addSavingsTransaction = (data: { goal_id: number, amount: number, date: string, month_id?: number }) => api.post('/savings_transactions', data);
export const getSavingsTransactions = (goalId: number) => api.get<SavingsTransaction[]>(`/savings_transactions/${goalId}`);

// План-слой: виртуальные запланированные платежи месяца (фиксированные
// категории/источники, ещё не превращённые в реальные записи)
export type PlannedTemplateType = 'category' | 'income_source';

export interface PlannedItem {
    template_type: PlannedTemplateType;
    template_id: number;
    name: string;
    amount: number;
    original_amount: number;
    due_day: number;
    due_date: string;
    require_confirm: number;
    is_skipped: number;
    is_overridden: number;
    is_overdue: number;
}

export interface PlannedTotals {
    plannedExpenses: number;
    plannedIncomes: number;
}

export interface PlannedResponse {
    expenses: PlannedItem[];
    incomes: PlannedItem[];
    totals: PlannedTotals;
}

export interface PlannedOverrideUpdate {
    is_skipped?: number;
    override_amount?: number | null;
    override_day?: number | null;
}

export interface PlannedMutationResponse {
    success: boolean;
    item: PlannedItem | null;
}

export interface MonthSummary {
    income: number;
    expenses: number;
    visibleExpenses?: number;
    savings: number;
    balance: number;
    plannedExpenses: number;
    plannedIncomes: number;
    forecastExpenses: number;
    forecastBalance: number;
    hiddenTotalsMode?: HiddenTotalsMode;
    hiddenExpensesTotal?: number;
    hiddenIncomesTotal?: number;
    maskedExpenses?: MaskedSummaryRow[];
    maskedIncomes?: MaskedSummaryRow[];
}

export const getPlannedRecords = (monthId: number) => api.get<PlannedResponse>(`/months/${monthId}/planned`);
export const setPlannedOverride = (monthId: number, templateType: PlannedTemplateType, templateId: number, data: PlannedOverrideUpdate) =>
    api.put<PlannedMutationResponse>(`/months/${monthId}/planned/${templateType}/${templateId}`, data);
export const resetPlannedOverride = (monthId: number, templateType: PlannedTemplateType, templateId: number) =>
    api.delete<PlannedMutationResponse>(`/months/${monthId}/planned/${templateType}/${templateId}/override`);
export const confirmPlanned = (monthId: number, templateType: PlannedTemplateType, templateId: number, data?: { amount?: number, date?: string }) =>
    api.post<Expense | Income>(`/months/${monthId}/planned/${templateType}/${templateId}/confirm`, data ?? {});

export const getAnalyticsTrend = (months: number = 6, year?: number, month?: number) => {
    const query = new URLSearchParams({ months: String(months) });
    if (year !== undefined && month !== undefined) {
        query.set('year', String(year));
        query.set('month', String(month));
    }
    return api.get<{ month: string; year?: number; monthNumber?: number; income: number; expense: number; savings: number; balance?: number }[]>(
        `/analytics/trend?${query.toString()}`
    );
};
export const getAnalyticsInsights = (year: number, month: number) =>
    api.get<AnalyticsInsightsResponse>(`/analytics/insights?year=${year}&month=${month}`);
export const exportFinancialReport = (params: {
    format: 'xlsx' | 'csv';
    period: 'month' | 'quarter' | 'year' | 'all';
    year: number;
    month: number;
}) => api.get<Blob>('/export/report', { params, responseType: 'blob' });
export const getMonthSummary = (monthId: number) => api.get<MonthSummary>(`/months/${monthId}/summary`);
export const getCumulativeBalance = (year: number, month: number) => api.get<{ cumulativeBalance: number }>(`/analytics/cumulative-balance?year=${year}&month=${month}`);

export default api;
