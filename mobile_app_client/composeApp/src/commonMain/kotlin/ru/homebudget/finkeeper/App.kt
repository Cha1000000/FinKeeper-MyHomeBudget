package ru.homebudget.finkeeper

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import ru.homebudget.finkeeper.ui.UiScale
import ru.homebudget.finkeeper.util.DraggableArea
import ru.homebudget.finkeeper.util.LocalWindowControls
import ru.homebudget.finkeeper.util.ObserveAppResume
import ru.homebudget.finkeeper.util.detectSystemUiScale
import ru.homebudget.finkeeper.util.isDesktop
import ru.homebudget.finkeeper.ui.navigation.DesktopWindowControls
import kotlinx.coroutines.delay
import org.koin.compose.koinInject
import ru.homebudget.finkeeper.data.analytics.AnalyticsEvents
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.homebudget.finkeeper.data.remote.TokenStorage
import ru.homebudget.finkeeper.ui.navigation.AppNavigation
import ru.homebudget.finkeeper.ui.screens.LoginScreen
import ru.homebudget.finkeeper.ui.screens.SplashScreen
import ru.homebudget.finkeeper.ui.theme.FinKeeperTheme
import ru.homebudget.finkeeper.ui.theme.ThemePalette
import ru.homebudget.finkeeper.ui.viewmodel.*

@Composable
fun App() {
    val tokenStorage = koinInject<TokenStorage>()
    val analyticsTracker = koinInject<AnalyticsTracker>()
    var themeMode by remember { mutableStateOf(tokenStorage.themeMode) }
    // null = режим «Авто» (следуем системному scale); число = ручной множитель.
    var uiScalePref by remember { mutableStateOf(tokenStorage.uiScale) }

    val palette = when (themeMode) {
        "light" -> ThemePalette.Light
        "dark" -> ThemePalette.Cyberpunk
        "night" -> ThemePalette.Dark
        "dark_night" -> ThemePalette.DarkNight
        "blue_ocean" -> ThemePalette.BlueOcean
        else -> if (isSystemInDarkTheme()) ThemePalette.Dark else ThemePalette.Light
    }

    val themedContent = @Composable {
    FinKeeperTheme(palette = palette) {
        val authViewModel = koinInject<AuthViewModel>()
        val authState by authViewModel.state.collectAsState()

        ObserveAppResume {
            authViewModel.onAppResumed()
        }

        var isSplashTimeFinished by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            delay(2000)
            isSplashTimeFinished = true
        }

        val content: @Composable () -> Unit = {
            when {
                authState.isLoading || !isSplashTimeFinished -> SplashScreen(version = BuildConfig.APP_VERSION)
                authState.user == null -> {
                    LaunchedEffect(Unit) {
                        analyticsTracker.logScreen(AnalyticsEvents.Screens.LOGIN)
                    }
                    LoginScreen(
                        state = authState,
                        onLogin = { u, p -> authViewModel.login(u, p) },
                        onRegister = { u, p -> authViewModel.register(u, p) },
                        onLoginWithSocial = { provider -> authViewModel.loginWithSocial(provider) },
                        onCancelSocialLogin = { authViewModel.cancelSocialLogin() },
                        onRequestPasswordRecovery = { email -> authViewModel.requestPasswordRecovery(email) },
                        onConfirmPasswordRecovery = { token, newPassword, onSuccess ->
                            authViewModel.confirmPasswordRecovery(token, newPassword, onSuccess)
                        },
                        onClearError = { authViewModel.clearError() },
                        onServerUrlChange = { authViewModel.updateServerUrl(it) },
                        currentServerUrl = authViewModel.currentServerUrl,
                        showServerSettingsEnabled = BuildConfig.SHOW_SERVER_SETTINGS,
                    )
                }
                else -> {
                    val dashboardViewModel = koinInject<DashboardViewModel>()
                    val monthViewModel = koinInject<MonthViewModel>()
                    val categoriesViewModel = koinInject<CategoriesViewModel>()
                    val savingsViewModel = koinInject<SavingsViewModel>()
                    val settingsViewModel = koinInject<SettingsViewModel>()

                    AppNavigation(
                        authViewModel = authViewModel,
                        dashboardViewModel = dashboardViewModel,
                        monthViewModel = monthViewModel,
                        categoriesViewModel = categoriesViewModel,
                        savingsViewModel = savingsViewModel,
                        settingsViewModel = settingsViewModel,
                        currentThemeMode = themeMode,
                        onThemeModeChange = { mode ->
                            tokenStorage.themeMode = mode
                            themeMode = mode
                            analyticsTracker.logEvent(
                                AnalyticsEvents.THEME_CHANGED,
                                mapOf(AnalyticsEvents.Params.THEME to mode),
                            )
                        },
                        currentUiScale = uiScalePref,
                        onUiScaleChange = { pref ->
                            tokenStorage.uiScale = pref
                            uiScalePref = pref
                        },
                    )
                }
            }
        }

        if (isDesktop) {
            val windowControls = LocalWindowControls.current
            
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background)
            ) {
                DraggableArea {
                    Box(modifier = Modifier.fillMaxSize()) {
                        content()
                    }
                }
                
                // Глобальные кнопки управления окном для десктопа
                DesktopWindowControls(
                    onClose = windowControls.onClose,
                    onMinimize = windowControls.onMinimize,
                    onToggleFullscreen = windowControls.onToggleFullscreen,
                    modifier = Modifier.align(Alignment.TopEnd)
                )
            }
        } else {
            content()
        }
    }
    }

    if (isDesktop) {
        // Системный density как база; наш множитель (ручной или авто) — поверх.
        val base = LocalDensity.current
        val autoMultiplier = remember(base.density) {
            detectSystemUiScale()?.let { UiScale.nearestStep(it / base.density) } ?: 1f
        }
        val effective = uiScalePref ?: autoMultiplier
        CompositionLocalProvider(
            LocalDensity provides Density(base.density * effective, base.fontScale)
        ) {
            themedContent()
        }
    } else {
        themedContent()
    }
}
