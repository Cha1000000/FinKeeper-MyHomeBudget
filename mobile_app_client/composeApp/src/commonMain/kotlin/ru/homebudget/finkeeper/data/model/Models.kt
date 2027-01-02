package ru.homebudget.finkeeper.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class AuthData(
    val token: String,
    @SerialName("accessToken") private val rawAccessToken: String? = null,
    @SerialName("refreshToken") val refreshToken: String? = null,
    val user: User
) {
    val accessToken: String
        get() = rawAccessToken ?: token
}

@Serializable
data class EntitlementFeatures(
    val exportReports: Boolean = false,
    val extendedAnalytics: Boolean = false,
    val extendedBackups: Boolean = false,
    val unlimitedDevices: Boolean = false,
    val familyAccess: Boolean = false,
    val prioritySupport: Boolean = false,
)

@Serializable
data class EntitlementLimits(
    val maxBackups: Int = 5,
    val maxDevices: Int = 2,
    val analyticsMonths: Int = 6,
    val maxFamilyMembers: Int = 1,
)

@Serializable
data class Entitlements(
    val plan: String = "free",
    val status: String = "active",
    val isPro: Boolean = false,
    val isTrial: Boolean = false,
    val isLifetime: Boolean = false,
    val trialUsed: Boolean = false,
    val canStartTrial: Boolean = true,
    val startedAt: String? = null,
    val expiresAt: String? = null,
    val daysRemaining: Int? = null,
    val source: String = "system",
    val inheritedFromFamily: Boolean = false,
    val familyOwnerName: String? = null,
    val features: EntitlementFeatures = EntitlementFeatures(),
    val limits: EntitlementLimits = EntitlementLimits(),
) {
    /**
     * Применяет 7-дневный льготный офлайн-период (OFFLINE_GRACE_DAYS = 7) для КМП-клиента:
     * если устройство офлайн и у пользователя была активная PRO-подписка с датой окончания expiresAt,
     * PRO-функции сохраняются ещё 7 суток после expiresAt до выхода в сеть.
     */
    fun withOfflineGrace(
        isOffline: Boolean,
        nowEpochMillis: Long,
    ): Entitlements {
        if (!isPro) return this
        val expiresStr = expiresAt ?: return this
        val expiresMillis = try {
            kotlin.time.Instant.parse(expiresStr).toEpochMilliseconds()
        } catch (_: Exception) {
            return this
        }

        if (nowEpochMillis <= expiresMillis) {
            return this
        }

        val graceDeadlineMillis = expiresMillis + OFFLINE_GRACE_DAYS * MILLIS_PER_DAY
        if (isOffline && nowEpochMillis <= graceDeadlineMillis) {
            return this.copy(
                status = "grace_period",
                daysRemaining = 0,
            )
        }

        return FREE_DEFAULT.copy(
            status = "expired",
            trialUsed = this.trialUsed,
            canStartTrial = false,
            startedAt = this.startedAt,
            expiresAt = this.expiresAt,
        )
    }

    companion object {
        const val OFFLINE_GRACE_DAYS = 7L
        private const val MILLIS_PER_DAY = 24L * 60L * 60L * 1000L

        val FREE_DEFAULT = Entitlements()
    }
}

@Serializable
data class BillingStatusResponse(
    val entitlements: Entitlements = Entitlements.FREE_DEFAULT,
)

@Serializable
data class BillingMutationResponse(
    val success: Boolean = false,
    val entitlements: Entitlements = Entitlements.FREE_DEFAULT,
)

@Serializable
data class RedeemPromoRequest(
    val code: String,
)

@Serializable
data class BillingPlan(
    val id: String,
    val title: String,
    val shortTitle: String = "",
    val amountRub: Int,
    val durationDays: Int,
    val months: Int = 1,
    val pricePerMonthRub: Int = 0,
    val discountPercent: Int = 0,
    val badge: String? = null,
) {
    companion object {
        val DEFAULT_PLANS = listOf(
            BillingPlan("month_1", "1 месяц", "1 мес", 199, 30, 1, 199, 0, null),
            BillingPlan("month_3", "3 месяца", "3 мес", 588, 90, 3, 196, 2, null),
            BillingPlan("month_6", "Полгода", "6 мес", 999, 180, 6, 167, 16, "Выгодно"),
            BillingPlan("year_1", "1 год", "12 мес", 1989, 365, 12, 166, 17, "Максимум выгоды"),
        )
    }
}

@Serializable
data class BillingCatalogResponse(
    val provider: String = "disabled",
    val paymentsEnabled: Boolean = false,
    val isSandbox: Boolean = false,
    val plans: List<BillingPlan> = BillingPlan.DEFAULT_PLANS,
)

@Serializable
data class CreateBillingPaymentRequest(
    val planId: String,
    val clientPlatform: String = "android",
)

@Serializable
data class CreateBillingPaymentResponse(
    val paymentId: Int,
    val externalPaymentId: String,
    val planId: String,
    val planTitle: String,
    val amountRub: Int,
    val status: String,
    val confirmationUrl: String,
    val provider: String,
    val isSandbox: Boolean = false,
)

@Serializable
data class BillingPaymentEntry(
    val id: Int,
    val provider: String,
    val externalPaymentId: String? = null,
    val planId: String,
    val planTitle: String,
    val amountRub: Double = 0.0,
    val status: String,
    val createdAt: String,
    val updatedAt: String = "",
)

@Serializable
data class BillingPaymentsResponse(
    val payments: List<BillingPaymentEntry> = emptyList(),
)

@Serializable
data class SyncBillingPaymentResponse(
    val payment: BillingPaymentEntry,
    val entitlements: Entitlements = Entitlements.FREE_DEFAULT,
)

@Serializable
data class PinBackupRequest(
    val isPinned: Boolean,
)

@Serializable
data class PinBackupResponse(
    val success: Boolean,
    val backup: BackupEntry,
)

@Serializable
data class ImportBackupJsonRequest(
    val backup: JsonElement,
    val restoreImmediately: Boolean = false,
    val confirmationText: String? = null,
)

@Serializable
data class ImportBackupJsonResponse(
    val success: Boolean,
    val restored: Boolean = false,
    val backup: BackupEntry,
)

@Serializable
data class UserSessionEntry(
    val id: Int,
    val platform: String = "web",
    val deviceName: String = "FinKeeper24",
    val ip: String? = null,
    val createdAt: String = "",
    val lastUsedAt: String = "",
    val expiresAt: String = "",
    val isCurrent: Boolean = false,
)

@Serializable
data class UserSessionsResponse(
    val sessions: List<UserSessionEntry> = emptyList(),
    val maxDevices: Int = 2,
    val isUnlimited: Boolean = false,
)

@Serializable
data class BurnRateMetrics(
    val totalExpenses: Double = 0.0,
    val plannedExpenses: Double = 0.0,
    val daysInMonth: Int = 30,
    val elapsedDays: Int = 1,
    val dailyBurnRate: Double = 0.0,
    val projectedLinearExpenses: Double = 0.0,
    val projectedWithPlannedExpenses: Double = 0.0,
)

@Serializable
data class AnalyticsCategoryComparison(
    val categoryId: Int,
    val categoryName: String,
    val currentAmount: Double = 0.0,
    val previousAmount: Double = 0.0,
    val deltaAmount: Double = 0.0,
    val deltaPercent: Double? = null,
)

@Serializable
data class AnalyticsMonthComparison(
    val previousYear: Int = 0,
    val previousMonth: Int = 0,
    val previousMonthIncome: Double = 0.0,
    val previousMonthExpenses: Double = 0.0,
    val expenseDeltaAmount: Double = 0.0,
    val expenseDeltaPercent: Double? = null,
    val categories: List<AnalyticsCategoryComparison> = emptyList(),
)

@Serializable
data class AnalyticsInsightsResponse(
    val year: Int,
    val month: Int,
    val burnRate: BurnRateMetrics = BurnRateMetrics(),
    val comparison: AnalyticsMonthComparison = AnalyticsMonthComparison(),
)

@Serializable
data class RolePermissionSet(
    val expensesView: String = "all",
    val incomesView: String = "all",
    val savingsView: Boolean = true,
    val canAddExpenses: Boolean = true,
    val canAddIncomes: Boolean = true,
    val editDeleteScope: String = "all",
    val canManageCategoriesAndBudgets: Boolean = true,
    val canManageSavingsAndPlanned: Boolean = true,
) {
    companion object {
        val OWNER_FULL = RolePermissionSet()
        val PARTNER_DEFAULT = RolePermissionSet()
        val MEMBER_DEFAULT = RolePermissionSet(
            expensesView = "all",
            incomesView = "none",
            savingsView = false,
            canAddExpenses = true,
            canAddIncomes = false,
            editDeleteScope = "own",
            canManageCategoriesAndBudgets = false,
            canManageSavingsAndPlanned = false,
        )
    }
}

@Serializable
data class RolePermissions(
    val partner: RolePermissionSet = RolePermissionSet.PARTNER_DEFAULT,
    val member: RolePermissionSet = RolePermissionSet.MEMBER_DEFAULT,
)

@Serializable
data class PersonalSharingEntry(
    val mode: String = "none",
    val allowedUserIds: List<Int> = emptyList(),
)

@Serializable
data class PersonalSharingSettings(
    val categories: PersonalSharingEntry = PersonalSharingEntry(),
    val incomes: PersonalSharingEntry = PersonalSharingEntry(),
    val expenses: PersonalSharingEntry = PersonalSharingEntry(),
    val savings: PersonalSharingEntry = PersonalSharingEntry(),
)

@Serializable
data class FamilyMember(
    val userId: Int,
    val username: String,
    val role: String,
    val joinedAt: String = "",
    @SerialName("permissionsOverride") val customPermissions: RolePermissionSet? = null,
    val isCurrentUser: Boolean = false,
)

@Serializable
data class FamilyInvite(
    val id: Int,
    val code: String,
    val role: String,
    val expiresAt: String = "",
    val createdAt: String = "",
)

@Serializable
data class FamilyGroup(
    val id: Int,
    val name: String,
    val ownerUserId: Int,
    val maxMembers: Int = 5,
    val hiddenTotalsMode: String = "exclude",
    val rolePermissions: RolePermissions = RolePermissions(),
    val createdAt: String = "",
)

@Serializable
data class FamilyStatusResponse(
    val inFamily: Boolean = false,
    val role: String? = null,
    val group: FamilyGroup? = null,
    @SerialName("effectivePermissions") val permissions: RolePermissionSet = RolePermissionSet.OWNER_FULL,
    val personalSharing: PersonalSharingSettings = PersonalSharingSettings(),
    val members: List<FamilyMember> = emptyList(),
    val invites: List<FamilyInvite> = emptyList(),
    val maxMembers: Int = 5,
) {
    val isOwner: Boolean
        get() = inFamily && role == "owner"

    fun canMutateEntity(
        visibility: String?,
        authorUserId: Int?,
        currentUserId: Int,
        isCategoryOrBudget: Boolean = false,
        isSavingsOrPlanned: Boolean = false,
    ): Boolean {
        if (!inFamily) return true
        val vis = visibility ?: "family"
        val isAuthor = authorUserId == null || authorUserId == currentUserId
        if (vis == "personal" || vis == "private") {
            return isAuthor
        }
        if (isOwner) return true
        if (isCategoryOrBudget) return permissions.canManageCategoriesAndBudgets
        if (isSavingsOrPlanned) return permissions.canManageSavingsAndPlanned
        return when (permissions.editDeleteScope) {
            "all" -> true
            "own" -> isAuthor
            else -> false
        }
    }

    companion object {
        val SOLO_DEFAULT = FamilyStatusResponse()
    }
}

@Serializable
data class MaskedSummaryRow(
    @SerialName("author_user_id") val authorUserId: Int,
    @SerialName("author_name") val authorName: String,
    val count: Int = 0,
    @SerialName("total_amount") val total: Double = 0.0,
)

@Serializable
data class CreateFamilyRequest(
    val name: String,
)

@Serializable
data class UpdateFamilySettingsRequest(
    val name: String? = null,
    val hiddenTotalsMode: String? = null,
)

@Serializable
data class UpdateRolePermissionsRequest(
    val partner: RolePermissionSet? = null,
    val member: RolePermissionSet? = null,
)

@Serializable
data class UpdateFamilyMemberRequest(
    val role: String? = null,
    @SerialName("permissionsOverride") val customPermissions: RolePermissionSet? = null,
)

@Serializable
data class CreateFamilyInviteRequest(
    val role: String,
)

@Serializable
data class JoinFamilyRequest(
    val code: String,
)

@Serializable
data class FamilyMutationResponse(
    val success: Boolean = false,
    val family: FamilyStatusResponse = FamilyStatusResponse.SOLO_DEFAULT,
)

@Serializable
data class CreateFamilyInviteResponse(
    val success: Boolean = false,
    val invite: FamilyInvite? = null,
    val family: FamilyStatusResponse = FamilyStatusResponse.SOLO_DEFAULT,
)

@Serializable
data class FamilyMembershipEntitlementResponse(
    val success: Boolean = false,
    val family: FamilyStatusResponse = FamilyStatusResponse.SOLO_DEFAULT,
    val entitlements: Entitlements = Entitlements.FREE_DEFAULT,
)

@Serializable
data class User(
    val id: Int,
    val username: String,
    val email: String? = null,
    @SerialName("emailConfirmed") val emailConfirmed: Boolean = false,
    @SerialName("recoverabilityStatus") val recoverabilityStatus: String = "unprotected",
    @SerialName("canSelfRecover") val canSelfRecover: Boolean = false,
    val entitlements: Entitlements? = null,
    val family: FamilyStatusResponse? = null,
)

@Serializable
data class SocialProvider(
    val id: String,
    val enabled: Boolean = false,
    val displayName: String? = null,
)

@Serializable
data class SocialProvidersResponse(
    val providers: List<SocialProvider> = emptyList(),
)

@Serializable
data class NativeSocialAuthStartRequest(
    @SerialName("clientType") val clientType: String,
    @SerialName("redirectUri") val redirectUri: String? = null,
)

@Serializable
data class NativeSocialAuthStartResponse(
    val provider: String,
    @SerialName("clientType") val clientType: String,
    @SerialName("attemptToken") val attemptToken: String,
    @SerialName("authorizeUrl") val authorizeUrl: String,
    @SerialName("expiresAt") val expiresAt: String,
    @SerialName("pollIntervalMs") val pollIntervalMs: Int = 1500,
)

@Serializable
data class NativeSocialAuthStatusResponse(
    val provider: String,
    @SerialName("clientType") val clientType: String,
    val status: String,
    val code: String? = null,
    val error: String? = null,
    @SerialName("errorDescription") val errorDescription: String? = null,
    @SerialName("expiresAt") val expiresAt: String,
    @SerialName("completedAt") val completedAt: String? = null,
)

@Serializable
data class PendingSocialAuthAttempt(
    val provider: String,
    val attemptToken: String,
    val expiresAt: String,
    val pollIntervalMs: Int = 1500,
)

@Serializable
data class SocialAuthExchangeRequest(
    val code: String,
    @SerialName("rememberMe") val rememberMe: Boolean = true,
)

@Serializable
data class DebugTokenPreview(
    val token: String,
    @SerialName("expiresAt") val expiresAt: String,
)

@Serializable
data class PasswordRecoveryDebug(
    @SerialName("passwordReset") val passwordReset: DebugTokenPreview? = null,
)

@Serializable
data class EmailVerificationDebug(
    @SerialName("emailVerification") val emailVerification: DebugTokenPreview? = null,
)

@Serializable
data class PasswordRecoveryRequestResponse(
    val success: Boolean,
    val message: String,
    val debug: PasswordRecoveryDebug? = null,
)

@Serializable
data class PasswordRecoveryConfirmResponse(
    val success: Boolean,
)

@Serializable
data class EmailVerificationResponse(
    val success: Boolean,
    val user: User,
)

@Serializable
data class EmailDeliveryStatus(
    val delivered: Boolean,
    val reason: String? = null,
)

@Serializable
data class UserEmailUpdateResponse(
    val success: Boolean,
    val verificationRequired: Boolean,
    val user: User,
    val delivery: EmailDeliveryStatus? = null,
    val debug: EmailVerificationDebug? = null,
)

@Serializable
data class UserEmailVerificationRequestResponse(
    val success: Boolean,
    val verificationRequired: Boolean,
    val user: User,
    val delivery: EmailDeliveryStatus? = null,
    val debug: EmailVerificationDebug? = null,
)

@Serializable
data class BackupEntrySummary(
    val categories: Int = 0,
    val incomeSources: Int = 0,
    val savingsGoals: Int = 0,
    val months: Int = 0,
    val incomes: Int = 0,
    val expenses: Int = 0,
    val budgets: Int = 0,
    val savingsTransactions: Int = 0,
)

@Serializable
data class BackupEntry(
    val id: Int,
    val createdAt: String,
    val isPinned: Boolean = false,
    val sizeBytes: Int = 0,
    val summary: BackupEntrySummary = BackupEntrySummary(),
)

@Serializable
data class BackupListResponse(
    val backups: List<BackupEntry> = emptyList(),
    val maxBackups: Int = 5,
    val isExtended: Boolean = false,
)

@Serializable
data class RestoreBackupResponse(
    val success: Boolean,
    val backup: BackupEntry,
)

@Serializable
data class Category(
    val id: Int,
    @SerialName("user_id") val userId: Int? = null,
    val name: String,
    @SerialName("sort_order") val sortOrder: Int = 0,
    @SerialName("is_active") val isActive: Int = 1,
    @SerialName("is_fixed") val isFixed: Int = 0,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int = 0,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class IncomeSource(
    val id: Int,
    @SerialName("user_id") val userId: Int? = null,
    val name: String,
    @SerialName("sort_order") val sortOrder: Int = 0,
    @SerialName("is_active") val isActive: Int = 1,
    @SerialName("is_fixed") val isFixed: Int = 0,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int = 0,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class Month(
    val id: Int,
    @SerialName("user_id") val userId: Int? = null,
    val year: Int,
    val month: Int,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class Income(
    val id: Int,
    @SerialName("month_id") val monthId: Int,
    val source: String,
    val amount: Double,
    val date: String,
    val description: String? = null,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class Expense(
    val id: Int,
    @SerialName("month_id") val monthId: Int,
    @SerialName("category_id") val categoryId: Int,
    val amount: Double,
    val date: String,
    val comment: String? = null,
    @SerialName("category_name") val categoryName: String? = null,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class Budget(
    val id: Int,
    @SerialName("month_id") val monthId: Int,
    @SerialName("category_id") val categoryId: Int,
    @SerialName("limit_amount") val limitAmount: Double,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class SavingsGoal(
    val id: Int,
    @SerialName("user_id") val userId: Int? = null,
    val name: String,
    @SerialName("target_amount") val targetAmount: Double = 0.0,
    @SerialName("current_amount") val currentAmount: Double = 0.0,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class SavingsTransaction(
    val id: Int,
    @SerialName("goal_id") val goalId: Int,
    val amount: Double,
    val date: String,
    @SerialName("month_id") val monthId: Int? = null,
    @SerialName("author_user_id") val authorUserId: Int? = null,
    @SerialName("author_name") val authorName: String? = null,
    val visibility: String = "family",
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
)

@Serializable
data class DeletedRecord(
    @SerialName("entity_type") val entityType: String,
    @SerialName("entity_id") val entityId: Int,
    @SerialName("deleted_at") val deletedAt: String,
)

@Serializable
data class MonthSummary(
    val income: Double = 0.0,
    val expenses: Double = 0.0,
    val visibleExpenses: Double? = null,
    val savings: Double = 0.0,
    val balance: Double = 0.0,
    @SerialName("plannedExpenses") val plannedExpenses: Double = 0.0,
    @SerialName("plannedIncomes") val plannedIncomes: Double = 0.0,
    @SerialName("forecastExpenses") val forecastExpenses: Double = 0.0,
    @SerialName("forecastBalance") val forecastBalance: Double = 0.0,
    val hiddenTotalsMode: String = "exclude",
    val hiddenExpensesTotal: Double = 0.0,
    val hiddenIncomesTotal: Double = 0.0,
    val maskedExpenses: List<MaskedSummaryRow> = emptyList(),
    val maskedIncomes: List<MaskedSummaryRow> = emptyList(),
)

@Serializable
data class CumulativeBalanceResponse(
    @SerialName("cumulativeBalance") val cumulativeBalance: Double = 0.0
)

@Serializable
data class TrendItem(
    val month: String,
    val income: Double = 0.0,
    val expense: Double = 0.0,
    val savings: Double = 0.0
)

// Request bodies
@Serializable
data class LoginRequest(
    val username: String,
    val password: String,
    val rememberMe: Boolean = true,
)

@Serializable
data class RefreshTokenRequest(
    @SerialName("refreshToken") val refreshToken: String
)

@Serializable
data class PasswordRecoveryRequest(
    val email: String,
)

@Serializable
data class PasswordRecoveryConfirmRequest(
    val token: String,
    @SerialName("newPassword") val newPassword: String,
)

@Serializable
data class EmailVerificationConfirmRequest(
    val token: String,
)

@Serializable
data class UpdateUserEmailRequest(
    val email: String,
)

@Serializable
data class AddIncomeRequest(
    @SerialName("month_id") val monthId: Int,
    val source: String,
    val amount: Double,
    val date: String,
    val visibility: String? = null,
)

@Serializable
data class AddExpenseRequest(
    @SerialName("month_id") val monthId: Int,
    @SerialName("category_id") val categoryId: Int,
    val amount: Double,
    val date: String,
    val comment: String? = null,
    val visibility: String? = null,
)

@Serializable
data class UpdateAmountRequest(
    val amount: Double,
    val visibility: String? = null,
)

@Serializable
data class UpdateExpenseRequest(
    val amount: Double,
    val comment: String? = null,
    val visibility: String? = null,
)

@Serializable
data class SetBudgetRequest(
    @SerialName("month_id") val monthId: Int,
    @SerialName("category_id") val categoryId: Int,
    @SerialName("limit_amount") val limitAmount: Double
)

@Serializable
data class EnsureMonthRequest(
    val year: Int,
    val month: Int
)

@Serializable
data class CreateCategoryRequest(
    val name: String,
    @SerialName("is_fixed") val isFixed: Int? = null,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int? = null,
    val visibility: String? = null,
)

@Serializable
data class UpdateCategoryRequest(
    val name: String? = null,
    @SerialName("is_active") val isActive: Int? = null,
    @SerialName("is_fixed") val isFixed: Int? = null,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int? = null,
    val visibility: String? = null,
)

@Serializable
data class CreateIncomeSourceRequest(
    val name: String,
    @SerialName("is_fixed") val isFixed: Int? = null,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int? = null,
    val visibility: String? = null,
)

@Serializable
data class UpdateIncomeSourceRequest(
    val name: String? = null,
    @SerialName("is_active") val isActive: Int? = null,
    @SerialName("is_fixed") val isFixed: Int? = null,
    @SerialName("fixed_amount") val fixedAmount: Double? = null,
    @SerialName("auto_day") val autoDay: Int? = null,
    @SerialName("require_confirm") val requireConfirm: Int? = null,
    val visibility: String? = null,
)

@Serializable
data class CreateSavingsGoalRequest(
    val name: String,
    @SerialName("target_amount") val targetAmount: Double = 0.0,
    val visibility: String? = null,
)

@Serializable
data class UpdateSavingsGoalRequest(
    val name: String? = null,
    @SerialName("target_amount") val targetAmount: Double? = null,
    @SerialName("current_amount") val currentAmount: Double? = null,
    val visibility: String? = null,
)

@Serializable
data class AddSavingsTransactionRequest(
    @SerialName("goal_id") val goalId: Int,
    val amount: Double,
    val date: String,
    @SerialName("month_id") val monthId: Int? = null
)

@Serializable
data class ReorderCategoriesRequest(
    val ids: List<Int>
)

@Serializable
data class ReorderIncomeSourcesRequest(
    val ids: List<Int>
)

@Serializable
data class UpdateUsernameRequest(
    @SerialName("newUsername") val newUsername: String
)

@Serializable
data class UpdatePasswordRequest(
    @SerialName("currentPassword") val currentPassword: String,
    @SerialName("newPassword") val newPassword: String
)

@Serializable
data class RestoreBackupRequest(
    @SerialName("backupId") val backupId: Int,
    @SerialName("confirmationText") val confirmationText: String,
)

@Serializable
data class ValidationErrorDetail(
    val field: String? = null,
    val message: String? = null
)

@Serializable
data class ErrorResponse(
    val error: String? = null,
    val code: String? = null,
    val details: List<ValidationErrorDetail> = emptyList(),
    // Только для code = IDEMPOTENCY_KEY_REUSED: ответ на первое применение ключа операции
    @SerialName("original_response") val originalResponse: JsonElement? = null,
)

// --- План-слой (запланированные регулярные платежи) ---

/** Сырое состояние план-слоя месяца с сервера: GET /months/:id/planned-state */
@Serializable
data class PlannedStateResponse(
    @SerialName("auto_created") val autoCreated: List<AutoCreatedDto> = emptyList(),
    val overrides: List<PlannedOverrideDto> = emptyList(),
)

@Serializable
data class AutoCreatedDto(
    @SerialName("template_type") val templateType: String,
    @SerialName("template_id") val templateId: Int,
    @SerialName("created_record_type") val createdRecordType: String,
    @SerialName("created_at") val createdAt: String? = null,
)

@Serializable
data class PlannedOverrideDto(
    @SerialName("template_type") val templateType: String,
    @SerialName("template_id") val templateId: Int,
    @SerialName("override_amount") val overrideAmount: Double? = null,
    @SerialName("override_day") val overrideDay: Int? = null,
    @SerialName("is_skipped") val isSkipped: Int = 0,
    @SerialName("updated_at") val updatedAt: String? = null,
)

/**
 * Тело PUT /months/:id/planned/:type/:id.
 * Клиент всегда шлёт ПОЛНОЕ состояние исключения (сервер: null = сброс поля к шаблону,
 * отсутствующее поле = «не менять» — на полном состоянии разница исчезает).
 */
@Serializable
data class PlannedOverrideRequest(
    @SerialName("is_skipped") val isSkipped: Int,
    @SerialName("override_amount") val overrideAmount: Double?,
    @SerialName("override_day") val overrideDay: Int?,
)

/** Тело POST /months/:id/planned/:type/:id/confirm */
@Serializable
data class ConfirmPlannedRequest(
    val amount: Double? = null,
    val date: String? = null,
)
