package ru.homebudget.finkeeper.ui.navigation

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.koin.compose.koinInject
import ru.homebudget.finkeeper.data.analytics.AnalyticsEvents
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.homebudget.finkeeper.data.remote.TokenStorage
import ru.homebudget.finkeeper.data.repository.SyncManager
import ru.homebudget.finkeeper.data.repository.WebSocketService
import ru.homebudget.finkeeper.data.update.AppUpdateChecker
import ru.homebudget.finkeeper.data.update.AppUpdateStatus
import ru.homebudget.finkeeper.ui.Strings
import ru.homebudget.finkeeper.ui.components.AppButton
import ru.homebudget.finkeeper.ui.components.GlassyCard
import ru.homebudget.finkeeper.ui.components.GlassyButtonStyle
import ru.homebudget.finkeeper.ui.components.IconCalendar
import ru.homebudget.finkeeper.ui.components.IconDashboard
import ru.homebudget.finkeeper.ui.components.IconLogOut
import ru.homebudget.finkeeper.ui.components.IconPiggyBank
import ru.homebudget.finkeeper.ui.components.IconProCrownGlass
import ru.homebudget.finkeeper.ui.components.IconReceipt
import ru.homebudget.finkeeper.ui.components.IconSettings
import ru.homebudget.finkeeper.ui.components.ProPaywallDialog
import ru.homebudget.finkeeper.ui.components.ProPillBadge
import ru.homebudget.finkeeper.ui.components.PullToRefreshWrapper
import ru.homebudget.finkeeper.ui.screens.CategoriesScreen
import ru.homebudget.finkeeper.ui.screens.DashboardScreen
import ru.homebudget.finkeeper.ui.screens.MonthViewScreen
import ru.homebudget.finkeeper.ui.screens.SavingsScreen
import ru.homebudget.finkeeper.ui.screens.SettingsScreen
import ru.homebudget.finkeeper.ui.onboarding.AppUpdatePromptState
import ru.homebudget.finkeeper.ui.onboarding.SecurityOnboardingPromptState
import ru.homebudget.finkeeper.ui.theme.AppSemanticColors
import ru.homebudget.finkeeper.ui.theme.AppTheme
import ru.homebudget.finkeeper.ui.viewmodel.AuthViewModel
import ru.homebudget.finkeeper.ui.viewmodel.CategoriesViewModel
import ru.homebudget.finkeeper.ui.viewmodel.DashboardViewModel
import ru.homebudget.finkeeper.ui.viewmodel.MonthViewModel
import ru.homebudget.finkeeper.ui.viewmodel.SavingsViewModel
import ru.homebudget.finkeeper.ui.viewmodel.SettingsViewModel
import ru.homebudget.finkeeper.util.AppLogoIcon
import ru.homebudget.finkeeper.util.isDesktop
import ru.homebudget.finkeeper.util.formatCurrency

enum class Screen(
    val title: String,
) {
    Dashboard("Обзор"),
    MonthView("Месяц"),
    Categories("Категории"),
    Savings("Копилки"),
    Settings("Настр."),
}

@Composable
fun AppNavigation(
    authViewModel: AuthViewModel,
    dashboardViewModel: DashboardViewModel,
    monthViewModel: MonthViewModel,
    categoriesViewModel: CategoriesViewModel,
    savingsViewModel: SavingsViewModel,
    settingsViewModel: SettingsViewModel,
    currentThemeMode: String,
    onThemeModeChange: (String) -> Unit,
    currentUiScale: Float?,
    onUiScaleChange: (Float?) -> Unit,
) {
    val tokenStorage = koinInject<TokenStorage>()
    val analyticsTracker = koinInject<AnalyticsTracker>()
    val webSocketService = koinInject<WebSocketService>()
    val syncManager = koinInject<SyncManager>()
    val securityOnboardingPromptState = remember { SecurityOnboardingPromptState(tokenStorage) }
    val appUpdateChecker = koinInject<AppUpdateChecker>()
    val appUpdatePromptState = remember { AppUpdatePromptState() }
    var currentScreen by remember { mutableStateOf(Screen.Dashboard) }
    var showLogoutConfirm by remember { mutableStateOf(false) }
    var showSecurityOnboardingPrompt by remember { mutableStateOf(false) }
    // Настройки открыты из подсказки «Добавьте email» — раскрыть раздел защиты аккаунта
    var settingsFocusAccountProtection by remember { mutableStateOf(false) }
    LaunchedEffect(webSocketService) {
        webSocketService.dataChanged.collect { event ->
            if (event.entity == "entitlements") {
                authViewModel.refreshEntitlements()
                settingsViewModel.loadBackups()
                settingsViewModel.loadSessions()
                dashboardViewModel.loadData(showLoader = false)
            } else if (event.entity == "family") {
                authViewModel.refreshFamily()
                authViewModel.refreshEntitlements()
                syncManager.resetSyncedCacheAndSync()
                dashboardViewModel.loadData(showLoader = false)
                monthViewModel.loadData(showLoader = false)
                categoriesViewModel.loadData(showLoader = false)
                savingsViewModel.loadData(showLoader = false)
            }
        }
    }
    LaunchedEffect(currentScreen) {
        if (currentScreen != Screen.Settings) settingsFocusAccountProtection = false
        val screenName = when (currentScreen) {
            Screen.Dashboard -> AnalyticsEvents.Screens.DASHBOARD
            Screen.MonthView -> AnalyticsEvents.Screens.MONTH_VIEW
            Screen.Categories -> AnalyticsEvents.Screens.CATEGORIES
            Screen.Savings -> AnalyticsEvents.Screens.SAVINGS
            Screen.Settings -> AnalyticsEvents.Screens.SETTINGS
        }
        analyticsTracker.logScreen(screenName)
    }
    var securityPromptShownThisSession by remember { mutableStateOf(false) }
    var securityPromptSessionUserId by remember { mutableStateOf<Int?>(null) }
    var showAppUpdatePrompt by remember { mutableStateOf(false) }
    var appUpdateAvailable by remember { mutableStateOf<AppUpdateStatus.Available?>(null) }
    var appUpdateShownThisSession by remember { mutableStateOf(false) }

    val authState by authViewModel.state.collectAsState()
    val dashboardState by dashboardViewModel.state.collectAsState()
    val monthState by monthViewModel.state.collectAsState()
    val categoriesState by categoriesViewModel.state.collectAsState()
    val savingsState by savingsViewModel.state.collectAsState()
    val settingsState by settingsViewModel.state.collectAsState()

    val semantic = AppTheme.semanticColors
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    val desktopPadding = if (isDesktop) 80.dp else 0.dp

    LaunchedEffect(authState.user?.id, authState.user?.recoverabilityStatus, currentScreen) {
        val user = authState.user
        if (user == null) {
            showSecurityOnboardingPrompt = false
            securityPromptShownThisSession = false
            securityPromptSessionUserId = null
            return@LaunchedEffect
        }

        if (securityPromptSessionUserId != user.id) {
            securityPromptSessionUserId = user.id
            securityPromptShownThisSession = false
        }

        if (user.recoverabilityStatus == "protected") {
            securityOnboardingPromptState.reset()
            showSecurityOnboardingPrompt = false
            securityPromptShownThisSession = false
            return@LaunchedEffect
        }

        if (currentScreen != Screen.Dashboard) {
            showSecurityOnboardingPrompt = false
            return@LaunchedEffect
        }

        if (securityOnboardingPromptState.shouldShow(user, securityPromptShownThisSession)) {
            securityOnboardingPromptState.markShown(user)
            securityPromptShownThisSession = true
            showSecurityOnboardingPrompt = true
        } else {
            showSecurityOnboardingPrompt = false
        }
    }

    // Проверка доступности новой версии — один раз за сессию (не зависит от авторизации).
    LaunchedEffect(Unit) {
        val status = appUpdateChecker.check()
        if (status is AppUpdateStatus.Available &&
            appUpdatePromptState.shouldShow(status, appUpdateShownThisSession)
        ) {
            appUpdatePromptState.markShown()
            appUpdateShownThisSession = true
            appUpdateAvailable = status
            showAppUpdatePrompt = true
        }
    }

    val screenContent: @Composable () -> Unit = {
        Box(modifier = Modifier.padding(horizontal = desktopPadding)) {
            Column {
                val dashboardBanner: (@Composable () -> Unit)? =
                    if (showSecurityOnboardingPrompt || (showAppUpdatePrompt && appUpdateAvailable != null)) {
                        {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                if (showSecurityOnboardingPrompt) {
                                    SecurityOnboardingPromptCard(
                                        onOpenSettings = {
                                            authState.user?.let { securityOnboardingPromptState.dismiss(it) }
                                            showSecurityOnboardingPrompt = false
                                            settingsFocusAccountProtection = true
                                            currentScreen = Screen.Settings
                                        },
                                        onDismiss = {
                                            authState.user?.let { securityOnboardingPromptState.dismiss(it) }
                                            showSecurityOnboardingPrompt = false
                                        },
                                    )
                                }

                                if (showAppUpdatePrompt) {
                                    appUpdateAvailable?.let { update ->
                                        AppUpdatePromptCard(
                                            versionLabel = update.versionLabel,
                                            onUpdate = {
                                                appUpdateChecker.startUpdate()
                                                showAppUpdatePrompt = false
                                            },
                                            onDismiss = {
                                                appUpdatePromptState.dismiss(update.versionToken)
                                                showAppUpdatePrompt = false
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    } else {
                        null
                    }

                when (currentScreen) {
                    Screen.Dashboard ->
                        PullToRefreshWrapper(
                            isRefreshing = dashboardState.isRefreshing,
                            onRefresh = { dashboardViewModel.refreshData() },
                        ) {
                            DashboardScreen(
                                state = dashboardState,
                                entitlements = authState.entitlements,
                                family = authState.family,
                                onRefresh = { dashboardViewModel.loadData() },
                                onPrevMonth = { dashboardViewModel.prevMonth() },
                                onNextMonth = { dashboardViewModel.nextMonth() },
                                onDismissError = { dashboardViewModel.clearError() },
                                onSelectTrendPeriod = { dashboardViewModel.selectTrendPeriod(it) },
                                onExportReport = { fmt, period -> dashboardViewModel.exportReport(fmt, period) },
                                onOpenPaywall = { featureKey -> authViewModel.openPaywall(featureKey) },
                                topBanner = dashboardBanner,
                                onOpenMonthExpenses = {
                                    monthViewModel.setActiveTab(0)
                                    currentScreen = Screen.MonthView
                                },
                                onOpenMonthIncomes = {
                                    monthViewModel.setActiveTab(1)
                                    currentScreen = Screen.MonthView
                                },
                                onOpenSavings = {
                                    currentScreen = Screen.Savings
                                },
                            )
                        }

                    Screen.MonthView ->
                        PullToRefreshWrapper(
                            isRefreshing = monthState.isRefreshing,
                            onRefresh = { monthViewModel.refreshData() },
                            enableNestedScroll = false,
                        ) {
                            MonthViewScreen(
                                state = monthState,
                                family = authState.family,
                                currentUserId = authState.user?.id ?: 0,
                                onPrevMonth = { monthViewModel.prevMonth() },
                                onNextMonth = { monthViewModel.nextMonth() },
                                onSetActiveTab = { monthViewModel.setActiveTab(it) },
                                onAddIncome = { source, amount, vis -> monthViewModel.addIncome(source, amount, vis) },
                                onAddIncomeWithSourceCheck = { source, amount, vis -> monthViewModel.addIncomeWithSourceCheck(source, amount, vis) },
                                onAddExpense = { catId, amount, comment, vis -> monthViewModel.addExpense(catId, amount, comment, vis) },
                                onUpdateIncome = { id, amount, _ -> monthViewModel.updateIncome(id, amount) },
                                onUpdateExpense = { id, amount, comment -> monthViewModel.updateExpense(id, amount, comment) },
                                onDeleteIncome = { monthViewModel.deleteIncome(it) },
                                onDeleteExpense = { monthViewModel.deleteExpense(it) },
                                onSetBudget = { catId, limit -> monthViewModel.setBudget(catId, limit) },
                                onAddIncomeSource = { monthViewModel.addIncomeSource(it) },
                                onConfirmAddIncomeSource = { monthViewModel.confirmAddIncomeSource() },
                                onCancelAddIncomeSource = { monthViewModel.cancelAddIncomeSource() },
                                onReorderExpenseGroups = { monthViewModel.reorderExpenseGroups(it) },
                                onRefresh = { monthViewModel.loadData() },
                                onDismissError = { monthViewModel.clearError() },
                                onConfirmPlanned = { item, amount -> monthViewModel.confirmPlanned(item, amount) },
                                onSkipPlanned = { item, skipped -> monthViewModel.skipPlanned(item, skipped) },
                                onOverridePlanned = { item, amount, day -> monthViewModel.overridePlanned(item, amount, day) },
                                onResetPlanned = { monthViewModel.resetPlanned(it) },
                            )
                        }

                    Screen.Categories ->
                        PullToRefreshWrapper(
                            isRefreshing = categoriesState.isRefreshing,
                            onRefresh = { categoriesViewModel.refreshData() },
                        ) {
                            CategoriesScreen(
                                state = categoriesState,
                                family = authState.family,
                                currentUserId = authState.user?.id ?: 0,
                                onSetActiveTab = { categoriesViewModel.setActiveTab(it) },
                                onAddCategory = { name, vis -> categoriesViewModel.addCategory(name, vis) },
                                onUpdateCategory = { id, name -> categoriesViewModel.updateCategory(id, name) },
                                onDeactivateCategory = { categoriesViewModel.deactivateCategory(it) },
                                onAddIncomeSource = { name, vis -> categoriesViewModel.addIncomeSource(name, vis) },
                                onUpdateIncomeSource = { id, name -> categoriesViewModel.updateIncomeSource(id, name) },
                                onDeactivateIncomeSource = { categoriesViewModel.deactivateIncomeSource(it) },
                                onRefresh = { categoriesViewModel.loadData() },
                                onToggleReorderMode = { categoriesViewModel.toggleReorderMode() },
                                onToggleIncomeSourceReorderMode = { categoriesViewModel.toggleIncomeSourceReorderMode() },
                                onUpdateCategoriesOrder = { categoriesViewModel.updateCategoriesOrder(it) },
                                onUpdateIncomeSourcesOrder = { categoriesViewModel.updateIncomeSourcesOrder(it) },
                                onReorderCategories = { categoriesViewModel.reorderCategories(it) },
                                onReorderIncomeSources = { categoriesViewModel.reorderIncomeSources(it) },
                                onAddFixedCategory = { name, amount, day, requireConfirm, vis -> categoriesViewModel.addFixedCategory(name, amount, day, requireConfirm, vis) },
                                onUpdateFixedCategory = { id, name, amount, day, requireConfirm, vis -> categoriesViewModel.updateFixedCategory(id, name, amount, day, requireConfirm, vis) },
                                onDeactivateFixedCategory = { categoriesViewModel.deactivateFixedCategory(it) },
                                onAddFixedIncomeSource = { name, amount, day, requireConfirm, vis -> categoriesViewModel.addFixedIncomeSource(name, amount, day, requireConfirm, vis) },
                                onUpdateFixedIncomeSource = { id, name, amount, day, requireConfirm, vis -> categoriesViewModel.updateFixedIncomeSource(id, name, amount, day, requireConfirm, vis) },
                                onDeactivateFixedIncomeSource = { categoriesViewModel.deactivateFixedIncomeSource(it) },
                                onDismissError = { categoriesViewModel.clearError() },
                            )
                        }

                    Screen.Savings ->
                        PullToRefreshWrapper(
                            isRefreshing = savingsState.isRefreshing,
                            onRefresh = { savingsViewModel.refreshData() },
                        ) {
                            SavingsScreen(
                                state = savingsState,
                                family = authState.family,
                                currentUserId = authState.user?.id ?: 0,
                                onCreateGoal = { name, target, vis -> savingsViewModel.createGoal(name, target, vis) },
                                onUpdateGoal = { id, name, target, current, vis -> savingsViewModel.updateGoal(id, name, target, current, vis) },
                                onDeleteGoal = { savingsViewModel.deleteGoal(it) },
                                onAddTransaction = { goalId, amount -> savingsViewModel.addTransaction(goalId, amount) },
                                onRefresh = { savingsViewModel.loadData() },
                                onDismissError = { savingsViewModel.clearError() },
                            )
                        }

                    Screen.Settings -> {
                        val onFamilyUpdated: (ru.homebudget.finkeeper.data.model.FamilyStatusResponse, ru.homebudget.finkeeper.data.model.Entitlements?) -> Unit =
                            { fam, ent ->
                                authViewModel.updateFamilyState(fam, ent)
                                dashboardViewModel.loadData(showLoader = false)
                                monthViewModel.loadData(showLoader = false)
                                categoriesViewModel.loadData(showLoader = false)
                                savingsViewModel.loadData(showLoader = false)
                                if (!fam.inFamily || fam.isOwner) {
                                    settingsViewModel.loadBackups()
                                }
                            }
                        LaunchedEffect(Unit) {
                            authViewModel.loadBillingPayments()
                        }
                        SettingsScreen(
                            state = settingsState,
                            user = authState.user,
                            entitlements = authState.entitlements,
                            family = authState.family,
                            username = authState.user?.username ?: "",
                            onUpdateUsername = { name, callback ->
                                settingsViewModel.updateUsername(name, callback)
                            },
                            onUpdatePassword = { currentPassword, newPassword, onSuccess ->
                                settingsViewModel.updatePassword(currentPassword, newPassword, onSuccess)
                            },
                            onUpdateEmail = { email, onSuccess ->
                                settingsViewModel.updateUserEmail(email) { updatedUser ->
                                    authViewModel.updateUser(updatedUser)
                                    onSuccess(updatedUser)
                                }
                            },
                            onClearEmail = { onSuccess ->
                                settingsViewModel.clearUserEmail { updatedUser ->
                                    authViewModel.updateUser(updatedUser)
                                    onSuccess(updatedUser)
                                }
                            },
                            onRequestEmailVerification = { onSuccess ->
                                settingsViewModel.requestEmailVerification { updatedUser ->
                                    authViewModel.updateUser(updatedUser)
                                    onSuccess(updatedUser)
                                }
                            },
                            onCreateBackup = { settingsViewModel.createBackup() },
                            onRestoreBackup = { backupId, confirmationText, callback ->
                                settingsViewModel.restoreBackup(backupId, confirmationText, callback)
                            },
                            onTogglePinBackup = { backup ->
                                settingsViewModel.togglePinBackup(backup)
                            },
                            onExportBackupJson = { backup ->
                                settingsViewModel.exportBackupJson(backup)
                            },
                            onImportBackupJson = {
                                settingsViewModel.importBackupJsonFromFile()
                            },
                            onRevokeSession = { sessionId ->
                                settingsViewModel.revokeSession(sessionId)
                            },
                            onOpenPaywall = { featureKey ->
                                authViewModel.openPaywall(featureKey)
                            },
                            onRedeemPromo = { code ->
                                authViewModel.redeemPromoCode(code) {
                                    dashboardViewModel.loadData(showLoader = false)
                                    settingsViewModel.loadBackups()
                                    settingsViewModel.loadSessions()
                                }
                            },
                            onClearPromoFeedback = { authViewModel.clearPaywallFeedback() },
                            isPromoBusy = authState.isPaywallBusy,
                            promoError = if (!authState.isPaywallVisible) authState.paywallError else null,
                            promoSuccessMessage = if (!authState.isPaywallVisible) authState.paywallSuccessMessage else null,
                            billingPayments = authState.billingPayments,
                            onCreateFamilyGroup = { name -> settingsViewModel.createFamilyGroup(name, onFamilyUpdated) },
                            onJoinFamilyByCode = { code -> settingsViewModel.joinFamilyByCode(code, onFamilyUpdated) },
                            onUpdateFamilySettings = { name, mode -> settingsViewModel.updateFamilySettings(name, mode, onFamilyUpdated) },
                            onUpdateFamilyRolePermissions = { role, perms -> settingsViewModel.updateFamilyRolePermissions(role, perms, onFamilyUpdated) },
                            onUpdateFamilyMemberRole = { uid, role -> settingsViewModel.updateFamilyMemberRole(uid, role, onFamilyUpdated) },
                            onRemoveFamilyMember = { uid -> settingsViewModel.removeFamilyMember(uid, onFamilyUpdated) },
                            onUpdateFamilyPersonalSharing = { sharing -> settingsViewModel.updateFamilyPersonalSharing(sharing, onFamilyUpdated) },
                            onCreateFamilyInvite = { role -> settingsViewModel.createFamilyInvite(role, onFamilyUpdated) },
                            onRevokeFamilyInvite = { inviteId -> settingsViewModel.revokeFamilyInvite(inviteId, onFamilyUpdated) },
                            onLeaveFamilyGroup = { settingsViewModel.leaveFamilyGroup(onFamilyUpdated) },
                            onDissolveFamilyGroup = { settingsViewModel.deleteFamilyGroup(onFamilyUpdated) },
                            onLogout = { authViewModel.logout() },
                            onClearStatus = { settingsViewModel.clearStatus() },
                            onRetrySync = { settingsViewModel.retrySync() },
                            onDismissSyncError = { settingsViewModel.clearSyncError() },
                            currentThemeMode = currentThemeMode,
                            onThemeModeChange = onThemeModeChange,
                            currentUiScale = currentUiScale,
                            onUiScaleChange = onUiScaleChange,
                            expandAccountProtection = settingsFocusAccountProtection,
                        )
                    }
                }
            }
        }
    }

    if (isDesktop) {
        Row(
            modifier = Modifier.fillMaxSize()
        ) {
            DesktopSidebar(
                currentScreen = currentScreen,
                onScreenSelected = { currentScreen = it },
                onLogout = { showLogoutConfirm = true },
                isDark = isDark,
                semantic = semantic,
                username = authState.user?.username ?: "",
                totalAssets = if (!authState.family.inFamily || authState.family.permissions.savingsView) dashboardState.totalAssets else null,
                showTotalAssets = !authState.family.inFamily || authState.family.permissions.savingsView,
                resource = dashboardState.availableWithoutSavings,
                available = dashboardState.available,
            )
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
            ) {
                Column(modifier = Modifier.fillMaxSize().then(
                    if (isDesktop) Modifier.padding(top = 40.dp) else Modifier
                )) {
                    screenContent()
                }
            }
        }
    } else {
        Scaffold(
            bottomBar = {
                GradientBottomBar(
                    currentScreen = currentScreen,
                    onScreenSelected = { currentScreen = it },
                    isDark = isDark,
                    semantic = semantic,
                )
            },
        ) { innerPadding ->
            Box(modifier = Modifier.padding(innerPadding)) {
                screenContent()
            }
        }
    }

    if (showLogoutConfirm) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.4f))
                .clickable(enabled = true, onClick = { showLogoutConfirm = false }),
            contentAlignment = Alignment.Center
        ) {
            GlassyCard(
                modifier = Modifier
                    .widthIn(max = 400.dp)
                    .fillMaxWidth()
                    .padding(24.dp)
                    .clickable(enabled = true, onClick = {}),
                shape = RoundedCornerShape(24.dp),
                baseColor = MaterialTheme.colorScheme.surface,
                highlightColor = MaterialTheme.colorScheme.error.copy(alpha = 0.2f)
            ) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text(
                        text = Strings.LOGOUT_TITLE,
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Text(
                        text = Strings.LOGOUT_CONFIRM,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(24.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        AppButton(
                            text = Strings.CANCEL,
                            onClick = { showLogoutConfirm = false },
                            modifier = Modifier.weight(1f).height(48.dp),
                            containerColor = MaterialTheme.colorScheme.surfaceVariant,
                            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = GlassyButtonStyle.Glassy
                        )
                        AppButton(
                            text = Strings.LOGOUT_BUTTON,
                            onClick = {
                                authViewModel.logout()
                                showLogoutConfirm = false
                            },
                            modifier = Modifier.weight(1f).height(48.dp),
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = Color.White,
                            style = GlassyButtonStyle.Glassy
                        )
                    }
                }
            }
        }
    }

    if (authState.isPaywallVisible) {
        val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
        ProPaywallDialog(
            entitlements = authState.entitlements,
            highlightedFeatureKey = authState.paywallFeatureKey,
            isBusy = authState.isPaywallBusy,
            errorMessage = authState.paywallError,
            successMessage = authState.paywallSuccessMessage,
            plans = authState.billingPlans,
            paymentsEnabled = authState.paymentsEnabled,
            isSandbox = authState.isBillingSandbox,
            pendingPaymentId = authState.pendingPaymentId,
            pendingPaymentUrl = authState.pendingPaymentUrl,
            onCreatePayment = { planId ->
                authViewModel.createBillingPayment(planId) { confirmationUrl ->
                    runCatching { uriHandler.openUri(confirmationUrl) }
                }
            },
            onSyncPendingPayment = {
                authViewModel.syncPendingPayment {
                    dashboardViewModel.loadData(showLoader = false)
                    settingsViewModel.loadBackups()
                    settingsViewModel.loadSessions()
                }
            },
            onStartTrial = {
                authViewModel.startFreeTrial {
                    dashboardViewModel.loadData(showLoader = false)
                    settingsViewModel.loadBackups()
                    settingsViewModel.loadSessions()
                    authViewModel.loadBillingPayments()
                }
            },
            onRedeemPromo = { code ->
                authViewModel.redeemPromoCode(code) {
                    dashboardViewModel.loadData(showLoader = false)
                    settingsViewModel.loadBackups()
                    settingsViewModel.loadSessions()
                    authViewModel.loadBillingPayments()
                }
            },
            onClearFeedback = { authViewModel.clearPaywallFeedback() },
            onDismiss = { authViewModel.closePaywall() },
        )
    }
}

@Composable
private fun SecurityOnboardingPromptCard(
    onOpenSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val baseBg = if (isDark) Color(0xFF2D2112) else Color(0xFFFFF6E5)
    val accentAmber = if (isDark) Color(0xFFF59E0B) else Color(0xFFD97706)
    val titleColor = if (isDark) Color(0xFFFDE68A) else Color(0xFF7C2D12)
    val bodyColor = if (isDark) Color(0xFFFCD34D).copy(alpha = 0.88f) else Color(0xFF9A3412)
    val dismissBg = if (isDark) Color.White.copy(alpha = 0.14f) else Color(0xFFFFEDD5)
    val dismissContent = if (isDark) Color(0xFFFDE68A) else Color(0xFF92400E)

    GlassyCard(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        baseColor = baseBg,
        highlightColor = accentAmber.copy(alpha = 0.18f),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = Strings.SECURITY_ONBOARDING_TITLE,
                style = MaterialTheme.typography.titleSmall,
                color = titleColor,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = Strings.SECURITY_ONBOARDING_MESSAGE,
                style = MaterialTheme.typography.bodySmall,
                color = bodyColor,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AppButton(
                    text = Strings.LATER,
                    onClick = onDismiss,
                    modifier = Modifier.weight(1f).height(40.dp),
                    containerColor = dismissBg,
                    contentColor = dismissContent,
                    style = GlassyButtonStyle.Glassy,
                    textStyle = MaterialTheme.typography.labelLarge,
                )
                AppButton(
                    text = Strings.SECURITY_ONBOARDING_ACTION,
                    onClick = onOpenSettings,
                    modifier = Modifier.weight(1.45f).height(40.dp),
                    containerColor = accentAmber,
                    contentColor = if (isDark) Color(0xFF231606) else Color.White,
                    style = GlassyButtonStyle.Solid,
                    textStyle = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
private fun AppUpdatePromptCard(
    versionLabel: String,
    onUpdate: () -> Unit,
    onDismiss: () -> Unit,
) {
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val title = if (versionLabel.isNotBlank()) {
        "${Strings.APP_UPDATE_TITLE} $versionLabel"
    } else {
        Strings.APP_UPDATE_TITLE
    }
    val message = if (isDesktop) Strings.APP_UPDATE_MESSAGE_DESKTOP else Strings.APP_UPDATE_MESSAGE
    val actionText = if (isDesktop) Strings.APP_UPDATE_ACTION_DESKTOP else Strings.APP_UPDATE_ACTION_ANDROID

    val baseBg = if (isDark) Color(0xFF172542) else Color(0xFFE6F0FF)
    val accentBlue = if (isDark) Color(0xFF60A5FA) else Color(0xFF2563EB)
    val titleColor = if (isDark) Color(0xFFDBEAFE) else Color(0xFF1E3A8A)
    val bodyColor = if (isDark) Color(0xFFBFDBFE).copy(alpha = 0.88f) else Color(0xFF1D4ED8)
    val dismissBg = if (isDark) Color.White.copy(alpha = 0.14f) else Color(0xFFDBEAFE)
    val dismissContent = if (isDark) Color(0xFFDBEAFE) else Color(0xFF1E40AF)

    GlassyCard(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        baseColor = baseBg,
        highlightColor = accentBlue.copy(alpha = 0.18f),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = titleColor,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = bodyColor,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AppButton(
                    text = Strings.LATER,
                    onClick = onDismiss,
                    modifier = Modifier.weight(1f).height(40.dp),
                    containerColor = dismissBg,
                    contentColor = dismissContent,
                    style = GlassyButtonStyle.Glassy,
                    textStyle = MaterialTheme.typography.labelLarge,
                )
                AppButton(
                    text = actionText,
                    onClick = onUpdate,
                    modifier = Modifier.weight(1.45f).height(40.dp),
                    containerColor = accentBlue,
                    contentColor = if (isDark) Color(0xFF0A192F) else Color.White,
                    style = GlassyButtonStyle.Solid,
                    textStyle = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
private fun GradientBottomBar(
    currentScreen: Screen,
    onScreenSelected: (Screen) -> Unit,
    isDark: Boolean,
    semantic: AppSemanticColors,
) {
    val gradientBrush =
        if (isDark) {
            Brush.horizontalGradient(
                colors = listOf(semantic.navBarColor, semantic.navBarColor),
            )
        } else {
            Brush.horizontalGradient(
                colors = listOf(
                    Color(0xFF064E3B),
                    Color(0xFF047857),
                    Color(0xFF134E4A),
                ),
            )
        }

    val activeColor = if (isDark) semantic.navBarContent else Color.White
    val inactiveColor = if (isDark) semantic.navBarContentInactive else Color(0xBBD1FAE5)

    val navigationBarInsets = WindowInsets.navigationBars
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(gradientBrush)
            .windowInsetsPadding(navigationBarInsets),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 6.dp)
                .padding(top = 6.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Screen.entries.forEach { screen ->
                val isSelected = currentScreen == screen
                val color = if (isSelected) activeColor else inactiveColor
                NavBarItem(
                    icon = {
                        when (screen) {
                            Screen.Dashboard -> IconDashboard(color, isSelected)
                            Screen.MonthView -> IconCalendar(color, isSelected)
                            Screen.Categories -> IconReceipt(color, isSelected)
                            Screen.Savings -> IconPiggyBank(color, isSelected)
                            Screen.Settings -> IconSettings(color, isSelected)
                        }
                    },
                    label = screen.title,
                    isSelected = isSelected,
                    activeColor = activeColor,
                    inactiveColor = inactiveColor,
                    onClick = { onScreenSelected(screen) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun NavBarItem(
    icon: @Composable () -> Unit,
    label: String,
    isSelected: Boolean,
    activeColor: Color,
    inactiveColor: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val color = if (isSelected) activeColor else inactiveColor

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .then(
                if (isSelected) {
                    Modifier.background(activeColor.copy(alpha = 0.15f))
                } else {
                    Modifier
                },
            ).clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        icon()
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = color,
            maxLines = 1,
        )
    }
}

@Composable
private fun DesktopSidebar(
    currentScreen: Screen,
    onScreenSelected: (Screen) -> Unit,
    onLogout: () -> Unit,
    isDark: Boolean,
    semantic: AppSemanticColors,
    username: String,
    totalAssets: Double?,
    showTotalAssets: Boolean = true,
    resource: Double?,
    available: Double,
) {
    val gradientBrush =
        if (isDark) {
            Brush.verticalGradient(
                colors = listOf(semantic.navBarColor, semantic.navBarColor),
            )
        } else {
            Brush.verticalGradient(
                colors = listOf(
                    Color(0xFF064E3B),
                    Color(0xFF047857),
                    Color(0xFF0D9488),
                ),
            )
        }

    val activeColor = if (isDark) semantic.navBarContent else Color.White
    val inactiveColor = if (isDark) semantic.navBarContentInactive else Color(0xBBD1FAE5)

    Column(
        modifier = Modifier
            .width(200.dp)
            .fillMaxHeight()
            .background(gradientBrush)
            .padding(vertical = 16.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AppLogoIcon()
            Text(
                text = Strings.APP_TITLE,
                style = MaterialTheme.typography.titleMedium.copy(
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp,
                ),
                color = activeColor,
            )
        }

        Spacer(modifier = Modifier.height(24.dp))

        val navScreens = listOf(
            Screen.Dashboard,
            Screen.MonthView,
            Screen.Categories,
            Screen.Savings,
        )
        navScreens.forEach { screen ->
            SidebarNavItem(
                icon = { color ->
                    val isSelected = currentScreen == screen
                    when (screen) {
                        Screen.Dashboard -> IconDashboard(color, isSelected)
                        Screen.MonthView -> IconCalendar(color, isSelected)
                        Screen.Categories -> IconReceipt(color, isSelected)
                        Screen.Savings -> IconPiggyBank(color, isSelected)
                        else -> {}
                    }
                },
                label = screen.title,
                isSelected = currentScreen == screen,
                activeColor = activeColor,
                inactiveColor = inactiveColor,
                onClick = { onScreenSelected(screen) },
            )
        }

        Spacer(modifier = Modifier.weight(1f))

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = username,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = activeColor,
                    modifier = Modifier.weight(1f),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onScreenSelected(Screen.Settings) }
                            .padding(6.dp),
                    ) {
                        IconSettings(inactiveColor, size = 20.dp)
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(onClick = onLogout)
                            .padding(6.dp),
                    ) {
                        IconLogOut(inactiveColor, size = 20.dp)
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(activeColor.copy(alpha = 0.1f))
                    .padding(12.dp),
            ) {
            if (showTotalAssets) {
                Text(
                    text = Strings.TOTAL_ASSETS,
                    style = MaterialTheme.typography.labelSmall,
                    color = inactiveColor,
                )
                Text(
                    text = totalAssets?.let(::formatCurrency) ?: Strings.NO_VALUE,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = activeColor,
                )
                Spacer(modifier = Modifier.height(4.dp))
            }
                Text(
                    text = Strings.RESOURCE,
                    style = MaterialTheme.typography.labelSmall,
                    color = inactiveColor,
                )
                Text(
                    text = resource?.let(::formatCurrency) ?: Strings.NO_VALUE,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = activeColor,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = Strings.AVAILABLE,
                    style = MaterialTheme.typography.labelSmall,
                    color = inactiveColor,
                )
                Text(
                    text = formatCurrency(available),
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = if (available >= 0) activeColor else Color(0xFFEF4444),
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = "${Strings.APP_TITLE} ${ru.homebudget.finkeeper.BuildConfig.APP_VERSION}",
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                color = inactiveColor.copy(alpha = 0.6f),
            )
        }
    }
}

private enum class WindowControlGlyph { Minimize, Fullscreen, Close }

@Composable
fun DesktopWindowControls(
    onClose: () -> Unit,
    onMinimize: () -> Unit,
    onToggleFullscreen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    Row(
        modifier = modifier
            .padding(top = 12.dp, end = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LiquidGlassWindowControlButton(
            glyph = WindowControlGlyph.Minimize,
            tint = Color(0xFFD6A85A),
            isDark = isDark,
            onClick = onMinimize,
        )
        LiquidGlassWindowControlButton(
            glyph = WindowControlGlyph.Fullscreen,
            tint = Color(0xFF4CA887),
            isDark = isDark,
            onClick = onToggleFullscreen,
        )
        LiquidGlassWindowControlButton(
            glyph = WindowControlGlyph.Close,
            tint = Color(0xFFD66A6A),
            isDark = isDark,
            onClick = onClose,
        )
    }
}

@Composable
private fun LiquidGlassWindowControlButton(
    glyph: WindowControlGlyph,
    tint: Color,
    isDark: Boolean,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val isHovered by interactionSource.collectIsHoveredAsState()
    val hoverProgress by animateFloatAsState(
        targetValue = if (isHovered) 1f else 0f,
        animationSpec = tween(durationMillis = 150),
    )

    val baseAlpha = if (isDark) {
        0.24f + 0.34f * hoverProgress
    } else {
        0.22f + 0.30f * hoverProgress
    }
    val topGlossAlpha = if (isDark) {
        0.28f + 0.14f * hoverProgress
    } else {
        0.55f + 0.15f * hoverProgress
    }
    val borderTopAlpha = if (isDark) {
        0.42f + 0.25f * hoverProgress
    } else {
        0.70f + 0.15f * hoverProgress
    }
    val iconColor = if (isDark) {
        Color.White.copy(alpha = 0.72f + 0.26f * hoverProgress)
    } else {
        Color(0xFF0F172A).copy(alpha = 0.65f + 0.28f * hoverProgress)
    }

    val bgBrush = Brush.verticalGradient(
        colors = listOf(
            tint.copy(alpha = (baseAlpha + 0.14f).coerceAtMost(0.88f)),
            tint.copy(alpha = baseAlpha),
            tint.copy(alpha = (baseAlpha + 0.08f).coerceAtMost(0.84f)),
        ),
    )
    val borderBrush = Brush.linearGradient(
        colors = listOf(
            Color.White.copy(alpha = borderTopAlpha),
            tint.copy(alpha = 0.45f + 0.30f * hoverProgress),
            Color.Black.copy(alpha = if (isDark) 0.30f else 0.12f),
        ),
        start = Offset(0f, 0f),
        end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
    )

    Box(
        modifier = Modifier
            .size(22.dp)
            .shadow(
                elevation = (3f + 3f * hoverProgress).dp,
                shape = CircleShape,
                spotColor = tint.copy(alpha = 0.38f + 0.22f * hoverProgress),
                ambientColor = Color.Black.copy(alpha = 0.35f),
            )
            .clip(CircleShape)
            .background(bgBrush)
            .border(width = 1.dp, brush = borderBrush, shape = CircleShape)
            .hoverable(interactionSource = interactionSource)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        // Верхний глянцевый блик линзы (Liquid Glass)
        Box(
            modifier = Modifier
                .matchParentSize()
                .background(
                    Brush.verticalGradient(
                        0.0f to Color.White.copy(alpha = topGlossAlpha),
                        0.46f to Color.White.copy(alpha = 0.04f),
                        0.50f to Color.Transparent,
                        1.0f to Color.Black.copy(alpha = if (isDark) 0.16f else 0.06f),
                    ),
                ),
        )

        Canvas(modifier = Modifier.size(10.dp)) {
            val w = size.width
            val h = size.height
            val stroke = 1.4.dp.toPx()

            when (glyph) {
                WindowControlGlyph.Minimize -> {
                    val y = h * 0.54f
                    drawLine(
                        color = iconColor,
                        start = Offset(w * 0.14f, y),
                        end = Offset(w * 0.86f, y),
                        strokeWidth = stroke,
                        cap = StrokeCap.Round,
                    )
                }
                WindowControlGlyph.Fullscreen -> {
                    val inset = w * 0.16f
                    drawRoundRect(
                        color = iconColor,
                        topLeft = Offset(inset, inset),
                        size = Size(w - inset * 2f, h - inset * 2f),
                        cornerRadius = CornerRadius(1.6.dp.toPx(), 1.6.dp.toPx()),
                        style = Stroke(width = stroke),
                    )
                }
                WindowControlGlyph.Close -> {
                    val inset = w * 0.18f
                    drawLine(
                        color = iconColor,
                        start = Offset(inset, inset),
                        end = Offset(w - inset, h - inset),
                        strokeWidth = stroke,
                        cap = StrokeCap.Round,
                    )
                    drawLine(
                        color = iconColor,
                        start = Offset(w - inset, inset),
                        end = Offset(inset, h - inset),
                        strokeWidth = stroke,
                        cap = StrokeCap.Round,
                    )
                }
            }
        }
    }
}

@Composable
private fun SidebarNavItem(
    icon: @Composable (Color) -> Unit,
    label: String,
    isSelected: Boolean,
    activeColor: Color,
    inactiveColor: Color,
    onClick: () -> Unit,
) {
    val color = if (isSelected) activeColor else inactiveColor

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 2.dp)
            .clip(RoundedCornerShape(10.dp))
            .then(
                if (isSelected) {
                    Modifier.background(activeColor.copy(alpha = 0.15f))
                } else {
                    Modifier
                },
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        icon(color)
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium.copy(
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
            ),
            color = color,
        )
    }
}
