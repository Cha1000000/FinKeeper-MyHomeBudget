package ru.homebudget.finkeeper.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.time.Clock
import kotlin.time.Instant
import ru.homebudget.finkeeper.data.analytics.AnalyticsEvents
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.homebudget.finkeeper.data.analytics.NoOpAnalyticsTracker
import ru.homebudget.finkeeper.data.model.AuthData
import ru.homebudget.finkeeper.data.model.BillingPaymentEntry
import ru.homebudget.finkeeper.data.model.BillingPlan
import ru.homebudget.finkeeper.data.model.DebugTokenPreview
import ru.homebudget.finkeeper.data.model.Entitlements
import ru.homebudget.finkeeper.data.model.FamilyStatusResponse
import ru.homebudget.finkeeper.data.model.PendingSocialAuthAttempt
import ru.homebudget.finkeeper.data.model.SocialProvider
import ru.homebudget.finkeeper.data.model.User
import ru.homebudget.finkeeper.data.remote.AuthSessionEvent
import ru.homebudget.finkeeper.data.remote.ApiClient
import ru.homebudget.finkeeper.data.network.isConnectivityFailure
import ru.homebudget.finkeeper.data.remote.ApiException
import ru.homebudget.finkeeper.data.remote.SocialAuthLauncher
import ru.homebudget.finkeeper.data.remote.TokenStorage
import ru.homebudget.finkeeper.ui.Strings
import ru.homebudget.finkeeper.util.RetryConfig
import ru.homebudget.finkeeper.util.withRetry

data class AuthState(
    val user: User? = null,
    val entitlements: Entitlements = Entitlements.FREE_DEFAULT,
    val family: FamilyStatusResponse = FamilyStatusResponse.SOLO_DEFAULT,
    val isLoading: Boolean = true,
    val isAuthenticated: Boolean = false,
    val error: String? = null,
    val infoMessage: String? = null,
    val recoveryDebugToken: DebugTokenPreview? = null,
    val socialProviders: List<SocialProvider> = emptyList(),
    val socialLoginProvider: String? = null,
    val isPaywallVisible: Boolean = false,
    val paywallFeatureKey: String? = null,
    val isPaywallBusy: Boolean = false,
    val paywallError: String? = null,
    val paywallSuccessMessage: String? = null,
    val billingPlans: List<BillingPlan> = BillingPlan.DEFAULT_PLANS,
    val paymentsEnabled: Boolean = true,
    val isBillingSandbox: Boolean = false,
    val billingPayments: List<BillingPaymentEntry> = emptyList(),
    val pendingPaymentId: Int? = null,
    val pendingPaymentUrl: String? = null,
)

class AuthViewModel(
    private val apiClient: ApiClient,
    private val tokenStorage: TokenStorage,
    private val socialAuthLauncher: SocialAuthLauncher,
    private val analyticsTracker: AnalyticsTracker = NoOpAnalyticsTracker,
) : ViewModel() {
    private val _state = MutableStateFlow(AuthState())
    val state: StateFlow<AuthState> = _state.asStateFlow()
    private var socialLoginJob: Job? = null
    private val appResumedEvents =
        MutableSharedFlow<Unit>(
            extraBufferCapacity = 1,
            onBufferOverflow = BufferOverflow.DROP_OLDEST,
        )

    init {
        observeAuthEvents()
        checkAuth()
        loadSocialProviders()
        resumePendingSocialLoginIfNeeded()
    }

    private fun updateLoggedOutState(infoMessage: String? = null) {
        _state.value =
            _state.value.copy(
                user = null,
                entitlements = Entitlements.FREE_DEFAULT,
                family = FamilyStatusResponse.SOLO_DEFAULT,
                isLoading = false,
                isAuthenticated = false,
                error = null,
                infoMessage = infoMessage,
                recoveryDebugToken = null,
                socialLoginProvider = null,
                isPaywallVisible = false,
                paywallFeatureKey = null,
                isPaywallBusy = false,
                paywallError = null,
                paywallSuccessMessage = null,
                billingPayments = emptyList(),
                pendingPaymentId = null,
                pendingPaymentUrl = null,
            )
    }

    private fun reportProAttributes(entitlements: Entitlements) {
        analyticsTracker.setProAttributes(
            isPro = entitlements.isPro,
            isTrial = entitlements.isTrial,
            plan = entitlements.plan,
            source = entitlements.source,
        )
    }

    private fun resolveUserEntitlements(user: User, isOffline: Boolean): Entitlements {
        val nowMillis = Clock.System.now().toEpochMilliseconds()
        val serverEntitlements = user.entitlements
        val resolved = if (serverEntitlements != null) {
            tokenStorage.saveCachedEntitlements(user.id.toLong(), serverEntitlements)
            serverEntitlements.withOfflineGrace(isOffline = isOffline, nowEpochMillis = nowMillis)
        } else {
            val cached = tokenStorage.loadCachedEntitlements(user.id.toLong())
            cached?.withOfflineGrace(isOffline = isOffline, nowEpochMillis = nowMillis)
                ?: Entitlements.FREE_DEFAULT
        }
        reportProAttributes(resolved)
        return resolved
    }

    private fun resolveUserFamily(user: User): FamilyStatusResponse {
        val serverFamily = user.family
        if (serverFamily != null) {
            tokenStorage.saveCachedFamilyStatus(user.id.toLong(), serverFamily)
            return serverFamily
        }
        return tokenStorage.loadCachedFamilyStatus(user.id.toLong()) ?: FamilyStatusResponse.SOLO_DEFAULT
    }

    private fun persistAuthData(authData: AuthData) {
        tokenStorage.clearPendingSocialAuth()
        tokenStorage.accessToken = authData.accessToken
        tokenStorage.refreshToken = authData.refreshToken
        tokenStorage.userId = authData.user.id.toLong()
        tokenStorage.username = authData.user.username
        tokenStorage.email = authData.user.email
        authData.user.entitlements?.let {
            tokenStorage.saveCachedEntitlements(authData.user.id.toLong(), it)
        }
        authData.user.family?.let {
            tokenStorage.saveCachedFamilyStatus(authData.user.id.toLong(), it)
        }
        analyticsTracker.setUserId(authData.user.id.toLong())
    }

    private fun observeAuthEvents() {
        viewModelScope.launch {
            tokenStorage.authEvents.collect { event ->
                when (event) {
                    AuthSessionEvent.LoggedOut -> updateLoggedOutState()
                    AuthSessionEvent.SessionExpired -> updateLoggedOutState(infoMessage = Strings.SESSION_EXPIRED)
                }
            }
        }
    }

    private fun cachedUser(): User {
        val uid = tokenStorage.userId.toInt()
        val cachedEnt = tokenStorage.loadCachedEntitlements(tokenStorage.userId)
            ?.withOfflineGrace(isOffline = true, nowEpochMillis = Clock.System.now().toEpochMilliseconds())
        val cachedFam = tokenStorage.loadCachedFamilyStatus(tokenStorage.userId)
        return User(
            id = uid,
            username = tokenStorage.username ?: "Офлайн",
            email = tokenStorage.email,
            entitlements = cachedEnt,
            family = cachedFam,
        )
    }

    private fun checkAuth() {
        val hasAccessToken = tokenStorage.accessToken != null
        val hasRefreshToken = tokenStorage.refreshToken != null
        if (!hasAccessToken && !hasRefreshToken) {
            updateLoggedOutState(infoMessage = _state.value.infoMessage)
            return
        }
        // Local-first: при известном пользователе открываем приложение сразу с локальными данными,
        // а сессию проверяем в фоне. Иначе на «зависшей» сети Splash ждёт getMe по 30+ секунд.
        val hasLocalUser = tokenStorage.userId > 0L
        if (hasLocalUser) {
            analyticsTracker.setUserId(tokenStorage.userId)
            val localUser = cachedUser()
            _state.value = _state.value.copy(
                user = localUser,
                entitlements = resolveUserEntitlements(localUser, isOffline = true),
                family = resolveUserFamily(localUser),
                isLoading = false,
                isAuthenticated = true,
                error = null,
            )
        }
        viewModelScope.launch {
            try {
                val user =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.getMe()
                    }
                tokenStorage.userId = user.id.toLong()
                tokenStorage.username = user.username
                tokenStorage.email = user.email
                val resolvedEntitlements = resolveUserEntitlements(user, isOffline = false)
                val resolvedFamily = resolveUserFamily(user)
                _state.value = _state.value.copy(
                    user = user,
                    entitlements = resolvedEntitlements,
                    family = resolvedFamily,
                    isLoading = false,
                    isAuthenticated = true,
                    error = null,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val currentInfoMessage = _state.value.infoMessage

                if (e is ApiException && (e.statusCode == 401 || e.statusCode == 403)) {
                    // getMe failed with auth error — the interceptor already tried refresh.
                    // Try one more explicit refresh as a last resort before logging out.
                    var refreshFailedOnNetwork = false
                    if (tokenStorage.refreshToken != null) {
                        try {
                            apiClient.refreshAuth()
                            val user = apiClient.getMe()
                            tokenStorage.userId = user.id.toLong()
                            tokenStorage.username = user.username
                            tokenStorage.email = user.email
                            _state.value = _state.value.copy(
                                user = user,
                                entitlements = resolveUserEntitlements(user, isOffline = false),
                                family = resolveUserFamily(user),
                                isLoading = false,
                                isAuthenticated = true,
                                error = null,
                            )
                            return@launch
                        } catch (ce: CancellationException) {
                            throw ce
                        } catch (re: Exception) {
                            // Обрыв сети — не повод разлогинивать: refresh-токен может быть валиден
                            // То же для 5xx (деплой, прокси): разлогиниваем только по 401/403 на refresh
                            refreshFailedOnNetwork = re.isConnectivityFailure() ||
                                (re is ApiException && re.statusCode >= 500)
                        }
                    }
                    if (refreshFailedOnNetwork) {
                        // Локального пользователя нет — Splash не должен висеть: пускаем в офлайн-режиме
                        if (!hasLocalUser) {
                            _state.value = _state.value.copy(
                                user = cachedUser(),
                                isLoading = false,
                                error = Strings.CONNECTION_ERROR,
                                isAuthenticated = true,
                            )
                        }
                        return@launch
                    }
                    if (tokenStorage.accessToken != null || tokenStorage.refreshToken != null) {
                        tokenStorage.clear()
                    }
                    updateLoggedOutState(infoMessage = currentInfoMessage)
                } else if (hasLocalUser) {
                    // Нет связи с сервером: приложение уже открыто на локальных данных,
                    // статус «нет связи» показывают сами экраны (isOffline)
                } else {
                    // Network error — keep session, show error, but allow offline access
                    // Restore the offline user so that the app can navigate past the login screen
                    _state.value = _state.value.copy(
                        user = cachedUser(),
                        isLoading = false,
                        error = Strings.CONNECTION_ERROR,
                        isAuthenticated = true,
                    )
                }
            }
        }
    }

    private fun loadSocialProviders() {
        viewModelScope.launch {
            try {
                val providers =
                    withRetry(config = RetryConfig(maxAttempts = 2)) {
                        apiClient.getSocialProviders()
                    }
                _state.value = _state.value.copy(socialProviders = providers.filter { it.enabled })
            } catch (_: Exception) {
                _state.value = _state.value.copy(socialProviders = emptyList())
            }
        }
    }

    private fun resolveSocialAuthDeadlineMillis(expiresAt: String): Long {
        val nowMillis = Clock.System.now().toEpochMilliseconds()
        val fallbackDeadline = nowMillis + DEFAULT_SOCIAL_AUTH_TTL_MILLIS
        return try {
            Instant.parse(expiresAt).toEpochMilliseconds()
        } catch (_: Exception) {
            fallbackDeadline
        }
    }

    private fun stopPendingSocialLogin(clearUi: Boolean = false) {
        socialLoginJob?.cancel()
        socialLoginJob = null
        tokenStorage.clearPendingSocialAuth()
        if (clearUi && _state.value.socialLoginProvider != null) {
            _state.value =
                _state.value.copy(
                    socialLoginProvider = null,
                    infoMessage = null,
                )
        }
    }

    private fun resumePendingSocialLoginIfNeeded() {
        if (tokenStorage.accessToken != null || tokenStorage.refreshToken != null || _state.value.isAuthenticated) {
            tokenStorage.clearPendingSocialAuth()
            return
        }
        if (socialLoginJob?.isActive == true) return
        val pending = tokenStorage.loadPendingSocialAuth() ?: return
        val deadlineMillis = resolveSocialAuthDeadlineMillis(pending.expiresAt)
        if (Clock.System.now().toEpochMilliseconds() >= deadlineMillis) {
            tokenStorage.clearPendingSocialAuth()
            return
        }
        _state.value =
            _state.value.copy(
                isLoading = false,
                error = null,
                infoMessage = Strings.SOCIAL_LOGIN_IN_PROGRESS,
                socialLoginProvider = pending.provider,
            )
        socialLoginJob =
            viewModelScope.launch {
                pollSocialLoginAttempt(pending, checkImmediately = true)
            }
    }

    fun onAppResumed() {
        appResumedEvents.tryEmit(Unit)
        if (!_state.value.isAuthenticated && socialLoginJob?.isActive != true) {
            resumePendingSocialLoginIfNeeded()
        }
    }

    fun cancelSocialLogin() {
        stopPendingSocialLogin(clearUi = true)
        _state.value = _state.value.copy(error = null)
    }

    private suspend fun pollSocialLoginAttempt(
        attempt: PendingSocialAuthAttempt,
        checkImmediately: Boolean,
    ) {
        val basePollMs = attempt.pollIntervalMs.toLong().coerceAtLeast(750L)
        val deadlineMillis = resolveSocialAuthDeadlineMillis(attempt.expiresAt)
        var consecutiveNetworkErrors = 0
        var firstIteration = true

        try {
            while (Clock.System.now().toEpochMilliseconds() < deadlineMillis) {
                val shouldWait = !(firstIteration && checkImmediately)
                firstIteration = false
                if (shouldWait) {
                    val waitMs =
                        if (consecutiveNetworkErrors == 0) {
                            basePollMs
                        } else {
                            // На Android 15/16 ОС блокирует сеть фоновому процессу (APP_BACKGROUND) через ~5 с после ухода в браузер:
                            // не прерываем попытку входа, мягко реже опрашиваем в фоне и мгновенно просыпаемся по ON_RESUME.
                            (basePollMs * (1L shl (consecutiveNetworkErrors - 1).coerceAtMost(2)))
                                .coerceAtMost(MAX_SOCIAL_POLL_BACKOFF_MILLIS)
                        }
                    val wokenByResume =
                        withTimeoutOrNull(waitMs) {
                            appResumedEvents.first()
                            true
                        } == true
                    if (wokenByResume) {
                        consecutiveNetworkErrors = 0
                    }
                }

                if (Clock.System.now().toEpochMilliseconds() >= deadlineMillis) {
                    break
                }

                val status =
                    try {
                        apiClient.getNativeSocialAuthStatus(attempt.attemptToken)
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (e: ApiException) {
                        if (e.isConnectivityFailure()) {
                            consecutiveNetworkErrors += 1
                            continue
                        }
                        throw e
                    } catch (e: Exception) {
                        if (e.isConnectivityFailure()) {
                            consecutiveNetworkErrors += 1
                            continue
                        }
                        throw e
                    }

                consecutiveNetworkErrors = 0

                when (status.status.lowercase()) {
                    "completed" -> {
                        val code = status.code?.trim().orEmpty()
                        if (code.isBlank()) {
                            throw ApiException(400, Strings.SOCIAL_LOGIN_TIMEOUT)
                        }
                        val authData = apiClient.exchangeSocialAuthCode(code)
                        persistAuthData(authData)
                        analyticsTracker.logEvent(
                            AnalyticsEvents.AUTH_SOCIAL_SUCCESS,
                            mapOf(AnalyticsEvents.Params.PROVIDER to attempt.provider),
                        )
                        _state.value =
                            _state.value.copy(
                                user = authData.user,
                                entitlements = resolveUserEntitlements(authData.user, isOffline = false),
                                family = resolveUserFamily(authData.user),
                                isLoading = false,
                                isAuthenticated = true,
                                error = null,
                                infoMessage = null,
                                socialLoginProvider = null,
                            )
                        return
                    }
                    "error" -> {
                        throw ApiException(
                            400,
                            status.errorDescription ?: status.error ?: Strings.SOCIAL_LOGIN_TIMEOUT,
                        )
                    }
                }
            }

            throw ApiException(408, Strings.SOCIAL_LOGIN_TIMEOUT)
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: ApiException) {
            tokenStorage.clearPendingSocialAuth()
            analyticsTracker.logEvent(
                AnalyticsEvents.AUTH_SOCIAL_FAILED,
                mapOf(
                    AnalyticsEvents.Params.PROVIDER to attempt.provider,
                    AnalyticsEvents.Params.REASON to "http_${e.statusCode}",
                ),
            )
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    socialLoginProvider = null,
                    error = e.message,
                    infoMessage = null,
                )
        } catch (e: Exception) {
            tokenStorage.clearPendingSocialAuth()
            analyticsTracker.logEvent(
                AnalyticsEvents.AUTH_SOCIAL_FAILED,
                mapOf(
                    AnalyticsEvents.Params.PROVIDER to attempt.provider,
                    AnalyticsEvents.Params.REASON to "network",
                ),
            )
            analyticsTracker.logError(e, "auth_social_${attempt.provider}")
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    socialLoginProvider = null,
                    error = Strings.CONNECTION_ERROR,
                    infoMessage = null,
                )
        }
    }

    private suspend fun completeSocialLogin(provider: String) {
        val startResponse =
            withRetry(config = RetryConfig(maxAttempts = 2)) {
                apiClient.startNativeSocialAuth(
                    provider = provider,
                    clientType = socialAuthLauncher.clientType,
                    redirectUri = socialAuthLauncher.redirectUri,
                )
            }

        if (!socialAuthLauncher.openAuth(startResponse.authorizeUrl)) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    socialLoginProvider = null,
                    error = Strings.SOCIAL_BROWSER_OPEN_ERROR,
                    infoMessage = null,
                )
            return
        }

        val attempt =
            PendingSocialAuthAttempt(
                provider = provider,
                attemptToken = startResponse.attemptToken,
                expiresAt = startResponse.expiresAt,
                pollIntervalMs = startResponse.pollIntervalMs,
            )
        tokenStorage.savePendingSocialAuth(attempt)

        _state.value =
            _state.value.copy(
                isLoading = false,
                error = null,
                infoMessage = Strings.SOCIAL_LOGIN_IN_PROGRESS,
                socialLoginProvider = provider,
            )

        pollSocialLoginAttempt(attempt, checkImmediately = false)
    }

    private fun validateCredentials(username: String, password: String): String? {
        if (username.isBlank() || password.isBlank()) {
            return Strings.ENTER_USERNAME_AND_PASSWORD
        }
        if (username.length > 64) {
            return Strings.USERNAME_TOO_LONG
        }
        if (password.length < 6) {
            return Strings.PASSWORD_TOO_SHORT
        }
        return null
    }

    fun login(username: String, password: String) {
        stopPendingSocialLogin()
        val trimmedUsername = username.trim()
        val validationError = validateCredentials(trimmedUsername, password)
        if (validationError != null) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    error = validationError,
                    infoMessage = null,
                    recoveryDebugToken = null,
                )
            return
        }

        _state.value =
            _state.value.copy(
                isLoading = true,
                error = null,
                infoMessage = null,
                recoveryDebugToken = null,
            )
        viewModelScope.launch {
            try {
                val authData =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.login(trimmedUsername, password)
                    }
                persistAuthData(authData)
                analyticsTracker.logEvent(AnalyticsEvents.AUTH_LOGIN_SUCCESS)
                _state.value =
                    _state.value.copy(
                        user = authData.user,
                        entitlements = resolveUserEntitlements(authData.user, isOffline = false),
                        family = resolveUserFamily(authData.user),
                        isLoading = false,
                        isAuthenticated = true,
                        error = null,
                        infoMessage = null,
                        recoveryDebugToken = null,
                        socialLoginProvider = null,
                    )
            } catch (e: ApiException) {
                analyticsTracker.logEvent(
                    AnalyticsEvents.AUTH_LOGIN_FAILED,
                    mapOf(AnalyticsEvents.Params.REASON to "http_${e.statusCode}"),
                )
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = if (e.statusCode == 401) Strings.INVALID_USERNAME_OR_PASSWORD else e.message,
                    )
            } catch (e: Exception) {
                analyticsTracker.logEvent(
                    AnalyticsEvents.AUTH_LOGIN_FAILED,
                    mapOf(AnalyticsEvents.Params.REASON to "network"),
                )
                analyticsTracker.logError(e, "auth_login")
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = Strings.CONNECTION_ERROR,
                    )
            }
        }
    }

    fun register(username: String, password: String) {
        stopPendingSocialLogin()
        val trimmedUsername = username.trim()
        val validationError = validateCredentials(trimmedUsername, password)
        if (validationError != null) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    error = validationError,
                    infoMessage = null,
                    recoveryDebugToken = null,
                )
            return
        }

        _state.value =
            _state.value.copy(
                isLoading = true,
                error = null,
                infoMessage = null,
                recoveryDebugToken = null,
            )
        viewModelScope.launch {
            try {
                val authData =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.register(trimmedUsername, password)
                    }
                persistAuthData(authData)
                analyticsTracker.logEvent(AnalyticsEvents.AUTH_REGISTER_SUCCESS)
                _state.value =
                    _state.value.copy(
                        user = authData.user,
                        entitlements = resolveUserEntitlements(authData.user, isOffline = false),
                        family = resolveUserFamily(authData.user),
                        isLoading = false,
                        isAuthenticated = true,
                        error = null,
                        infoMessage = null,
                        recoveryDebugToken = null,
                        socialLoginProvider = null,
                    )
            } catch (e: ApiException) {
                analyticsTracker.logEvent(
                    AnalyticsEvents.AUTH_REGISTER_FAILED,
                    mapOf(AnalyticsEvents.Params.REASON to "http_${e.statusCode}"),
                )
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = if (e.statusCode == 401) Strings.INVALID_USERNAME_OR_PASSWORD else e.message,
                    )
            } catch (e: Exception) {
                analyticsTracker.logEvent(
                    AnalyticsEvents.AUTH_REGISTER_FAILED,
                    mapOf(AnalyticsEvents.Params.REASON to "network"),
                )
                analyticsTracker.logError(e, "auth_register")
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = Strings.CONNECTION_ERROR,
                    )
            }
        }
    }

    fun loginWithSocial(provider: String) {
        stopPendingSocialLogin()
        analyticsTracker.logEvent(
            AnalyticsEvents.AUTH_SOCIAL_START,
            mapOf(AnalyticsEvents.Params.PROVIDER to provider),
        )
        _state.value =
            _state.value.copy(
                isLoading = false,
                error = null,
                infoMessage = null,
                recoveryDebugToken = null,
                socialLoginProvider = provider,
            )

        socialLoginJob =
            viewModelScope.launch {
                try {
                    completeSocialLogin(provider)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (e: ApiException) {
                    tokenStorage.clearPendingSocialAuth()
                    analyticsTracker.logEvent(
                        AnalyticsEvents.AUTH_SOCIAL_FAILED,
                        mapOf(
                            AnalyticsEvents.Params.PROVIDER to provider,
                            AnalyticsEvents.Params.REASON to "http_${e.statusCode}",
                        ),
                    )
                    _state.value =
                        _state.value.copy(
                            isLoading = false,
                            socialLoginProvider = null,
                            error = e.message,
                            infoMessage = null,
                        )
                } catch (e: Exception) {
                    tokenStorage.clearPendingSocialAuth()
                    analyticsTracker.logEvent(
                        AnalyticsEvents.AUTH_SOCIAL_FAILED,
                        mapOf(
                            AnalyticsEvents.Params.PROVIDER to provider,
                            AnalyticsEvents.Params.REASON to "network",
                        ),
                    )
                    analyticsTracker.logError(e, "auth_social_$provider")
                    _state.value =
                        _state.value.copy(
                            isLoading = false,
                            socialLoginProvider = null,
                            error = Strings.CONNECTION_ERROR,
                            infoMessage = null,
                        )
                }
            }
    }

    fun requestPasswordRecovery(email: String) {
        stopPendingSocialLogin()
        val normalizedEmail = email.trim().lowercase()
        if (normalizedEmail.isBlank()) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    error = Strings.RECOVERY_EMAIL_REQUIRED,
                    infoMessage = null,
                    recoveryDebugToken = null,
                )
            return
        }

        _state.value =
            _state.value.copy(
                isLoading = true,
                error = null,
                infoMessage = null,
                recoveryDebugToken = null,
            )
        viewModelScope.launch {
            try {
                val response =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.requestPasswordRecovery(normalizedEmail)
                    }
                analyticsTracker.logEvent(AnalyticsEvents.AUTH_PASSWORD_RECOVERY_REQUESTED)
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = null,
                        infoMessage = response.message,
                        recoveryDebugToken = response.debug?.passwordReset,
                    )
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = e.message,
                        infoMessage = null,
                        recoveryDebugToken = null,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = Strings.CONNECTION_ERROR,
                        infoMessage = null,
                        recoveryDebugToken = null,
                    )
            }
        }
    }

    fun confirmPasswordRecovery(
        token: String,
        newPassword: String,
        onSuccess: () -> Unit = {},
    ) {
        stopPendingSocialLogin()
        val normalizedToken = token.trim()
        if (normalizedToken.isBlank()) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    error = Strings.RECOVERY_TOKEN_REQUIRED,
                    infoMessage = null,
                )
            return
        }
        if (newPassword.length < 6) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    error = Strings.PASSWORD_TOO_SHORT,
                    infoMessage = null,
                )
            return
        }

        _state.value =
            _state.value.copy(
                isLoading = true,
                error = null,
                infoMessage = null,
                recoveryDebugToken = null,
            )
        viewModelScope.launch {
            try {
                withRetry(config = RetryConfig(maxAttempts = 3)) {
                    apiClient.confirmPasswordRecovery(normalizedToken, newPassword)
                }
                analyticsTracker.logEvent(AnalyticsEvents.AUTH_PASSWORD_RECOVERY_CONFIRMED)
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = null,
                        infoMessage = Strings.RECOVERY_PASSWORD_CHANGED,
                        recoveryDebugToken = null,
                    )
                onSuccess()
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = e.message,
                        infoMessage = null,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        error = Strings.CONNECTION_ERROR,
                        infoMessage = null,
                    )
            }
        }
    }

    fun logout() {
        stopPendingSocialLogin()
        viewModelScope.launch {
            try {
                apiClient.logout()
            } catch (_: Exception) {
            } finally {
                analyticsTracker.logEvent(AnalyticsEvents.AUTH_LOGOUT)
                analyticsTracker.setUserId(null)
                tokenStorage.clear()
                updateLoggedOutState()
            }
        }
    }

    fun updateUser(user: User) {
        val nextEntitlements = user.entitlements?.also {
            tokenStorage.saveCachedEntitlements(user.id.toLong(), it)
        } ?: _state.value.entitlements
        val nextFamily = user.family?.also {
            tokenStorage.saveCachedFamilyStatus(user.id.toLong(), it)
        } ?: _state.value.family
        _state.value = _state.value.copy(
            user = user,
            entitlements = nextEntitlements,
            family = nextFamily,
        )
        reportProAttributes(nextEntitlements)
    }

    fun updateFamilyState(
        family: FamilyStatusResponse,
        entitlements: Entitlements? = null,
    ) {
        val uid = _state.value.user?.id?.toLong() ?: tokenStorage.userId
        if (uid > 0L) {
            tokenStorage.saveCachedFamilyStatus(uid, family)
            entitlements?.let { tokenStorage.saveCachedEntitlements(uid, it) }
        }
        val nextEntitlements = entitlements ?: _state.value.entitlements
        _state.value = _state.value.copy(
            family = family,
            entitlements = nextEntitlements,
            user = _state.value.user?.copy(
                family = family,
                entitlements = entitlements ?: _state.value.user?.entitlements,
            ),
        )
        if (entitlements != null) {
            reportProAttributes(nextEntitlements)
        }
    }

    fun refreshFamily() {
        viewModelScope.launch {
            try {
                val status = apiClient.getFamilyStatus()
                updateFamilyState(status)
            } catch (_: Exception) {
            }
        }
    }

    fun openPaywall(featureKey: String? = null) {
        analyticsTracker.logEvent(
            AnalyticsEvents.PRO_PAYWALL_OPENED,
            mapOf(AnalyticsEvents.Params.FEATURE to (featureKey ?: "general")),
        )
        _state.value = _state.value.copy(
            isPaywallVisible = true,
            paywallFeatureKey = featureKey,
            paywallError = null,
            paywallSuccessMessage = null,
        )
        loadBillingCatalog()
    }

    fun closePaywall() {
        if (_state.value.isPaywallBusy) return
        _state.value = _state.value.copy(
            isPaywallVisible = false,
            paywallFeatureKey = null,
            paywallError = null,
            paywallSuccessMessage = null,
            pendingPaymentId = null,
            pendingPaymentUrl = null,
        )
    }

    fun clearPaywallFeedback() {
        _state.value = _state.value.copy(
            paywallError = null,
            paywallSuccessMessage = null,
        )
    }

    fun loadBillingCatalog() {
        viewModelScope.launch {
            try {
                val catalog = apiClient.getBillingPlans()
                _state.value = _state.value.copy(
                    billingPlans = catalog.plans.ifEmpty { BillingPlan.DEFAULT_PLANS },
                    paymentsEnabled = catalog.paymentsEnabled,
                    isBillingSandbox = catalog.isSandbox,
                )
            } catch (_: Exception) {
            }
        }
    }

    fun loadBillingPayments() {
        viewModelScope.launch {
            try {
                val res = apiClient.getBillingPayments()
                _state.value = _state.value.copy(billingPayments = res.payments)
            } catch (_: Exception) {
            }
        }
    }

    fun createBillingPayment(
        planId: String,
        onConfirmationUrlReady: (String) -> Unit,
    ) {
        if (_state.value.isPaywallBusy) return
        _state.value = _state.value.copy(
            isPaywallBusy = true,
            paywallError = null,
            paywallSuccessMessage = null,
        )
        viewModelScope.launch {
            try {
                val res = apiClient.createBillingPayment(planId = planId, clientPlatform = "app")
                analyticsTracker.logEvent(
                    AnalyticsEvents.PRO_CHECKOUT_STARTED,
                    mapOf(
                        AnalyticsEvents.Params.PLAN_ID to planId,
                        AnalyticsEvents.Params.PROVIDER to res.provider,
                        AnalyticsEvents.Params.IS_SANDBOX to res.isSandbox,
                    ),
                )
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    pendingPaymentId = res.paymentId,
                    pendingPaymentUrl = res.confirmationUrl,
                )
                onConfirmationUrlReady(res.confirmationUrl)
                loadBillingPayments()
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = e.message,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = Strings.CONNECTION_ERROR,
                )
            }
        }
    }

    fun syncPendingPayment(onActivated: (Entitlements) -> Unit = {}) {
        val paymentId = _state.value.pendingPaymentId ?: return
        if (_state.value.isPaywallBusy) return
        _state.value = _state.value.copy(
            isPaywallBusy = true,
            paywallError = null,
            paywallSuccessMessage = null,
        )
        viewModelScope.launch {
            try {
                val res = apiClient.syncBillingPayment(paymentId)
                val uid = _state.value.user?.id?.toLong() ?: tokenStorage.userId
                if (uid > 0L) {
                    tokenStorage.saveCachedEntitlements(uid, res.entitlements)
                }
                loadBillingPayments()
                when (res.payment.status) {
                    "succeeded" -> {
                        analyticsTracker.logEvent(
                            AnalyticsEvents.PRO_PAYMENT_SUCCEEDED,
                            mapOf(
                                AnalyticsEvents.Params.PLAN_ID to res.payment.planId,
                                AnalyticsEvents.Params.PROVIDER to res.payment.provider,
                            ),
                        )
                        reportProAttributes(res.entitlements)
                        _state.value = _state.value.copy(
                            entitlements = res.entitlements,
                            user = _state.value.user?.copy(entitlements = res.entitlements),
                            isPaywallBusy = false,
                            pendingPaymentId = null,
                            pendingPaymentUrl = null,
                            paywallSuccessMessage = Strings.PRO_BILLING_PAID_SUCCESS,
                        )
                        onActivated(res.entitlements)
                        delay(900)
                        _state.value = _state.value.copy(
                            isPaywallVisible = false,
                            paywallFeatureKey = null,
                            paywallSuccessMessage = null,
                        )
                    }
                    "canceled" -> {
                        analyticsTracker.logEvent(
                            AnalyticsEvents.PRO_PAYMENT_CANCELED,
                            mapOf(
                                AnalyticsEvents.Params.PLAN_ID to res.payment.planId,
                                AnalyticsEvents.Params.PROVIDER to res.payment.provider,
                            ),
                        )
                        _state.value = _state.value.copy(
                            isPaywallBusy = false,
                            pendingPaymentId = null,
                            pendingPaymentUrl = null,
                            paywallError = Strings.PRO_BILLING_CANCELED_NOTE,
                        )
                    }
                    else -> {
                        _state.value = _state.value.copy(
                            isPaywallBusy = false,
                            paywallError = Strings.PRO_BILLING_STILL_PENDING,
                        )
                    }
                }
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = e.message,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = Strings.CONNECTION_ERROR,
                )
            }
        }
    }

    fun refreshEntitlements() {
        viewModelScope.launch {
            try {
                val status = apiClient.getBillingStatus()
                val uid = _state.value.user?.id?.toLong() ?: tokenStorage.userId
                if (uid > 0L) {
                    tokenStorage.saveCachedEntitlements(uid, status.entitlements)
                }
                _state.value = _state.value.copy(
                    entitlements = status.entitlements,
                    user = _state.value.user?.copy(entitlements = status.entitlements),
                )
                reportProAttributes(status.entitlements)
                loadBillingPayments()
            } catch (_: Exception) {
            }
        }
    }

    fun startFreeTrial(onActivated: (Entitlements) -> Unit = {}) {
        if (_state.value.isPaywallBusy) return
        _state.value = _state.value.copy(
            isPaywallBusy = true,
            paywallError = null,
            paywallSuccessMessage = null,
        )
        viewModelScope.launch {
            try {
                val res = apiClient.startFreeTrial()
                val uid = _state.value.user?.id?.toLong() ?: tokenStorage.userId
                if (uid > 0L) {
                    tokenStorage.saveCachedEntitlements(uid, res.entitlements)
                }
                analyticsTracker.logEvent(AnalyticsEvents.PRO_TRIAL_STARTED)
                reportProAttributes(res.entitlements)
                _state.value = _state.value.copy(
                    entitlements = res.entitlements,
                    user = _state.value.user?.copy(entitlements = res.entitlements),
                    isPaywallBusy = false,
                    paywallSuccessMessage = Strings.PRO_TRIAL_ACTIVATED_SUCCESS,
                )
                onActivated(res.entitlements)
                delay(800)
                _state.value = _state.value.copy(
                    isPaywallVisible = false,
                    paywallFeatureKey = null,
                    paywallSuccessMessage = null,
                )
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = e.message,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = Strings.CONNECTION_ERROR,
                )
            }
        }
    }

    fun redeemPromoCode(
        code: String,
        onActivated: (Entitlements) -> Unit = {},
    ) {
        val trimmed = code.trim().uppercase()
        if (trimmed.isBlank() || _state.value.isPaywallBusy) return
        _state.value = _state.value.copy(
            isPaywallBusy = true,
            paywallError = null,
            paywallSuccessMessage = null,
        )
        viewModelScope.launch {
            try {
                val res = apiClient.redeemPromoCode(trimmed)
                val uid = _state.value.user?.id?.toLong() ?: tokenStorage.userId
                if (uid > 0L) {
                    tokenStorage.saveCachedEntitlements(uid, res.entitlements)
                }
                analyticsTracker.logEvent(
                    AnalyticsEvents.PRO_PROMO_REDEEMED,
                    mapOf(AnalyticsEvents.Params.SOURCE to res.entitlements.source),
                )
                reportProAttributes(res.entitlements)
                _state.value = _state.value.copy(
                    entitlements = res.entitlements,
                    user = _state.value.user?.copy(entitlements = res.entitlements),
                    isPaywallBusy = false,
                    paywallSuccessMessage = Strings.PRO_PROMO_ACTIVATED_SUCCESS,
                )
                onActivated(res.entitlements)
                delay(800)
                _state.value = _state.value.copy(
                    isPaywallVisible = false,
                    paywallFeatureKey = null,
                    paywallSuccessMessage = null,
                )
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = e.message,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isPaywallBusy = false,
                    paywallError = Strings.CONNECTION_ERROR,
                )
            }
        }
    }

    fun clearError() {
        _state.value =
            _state.value.copy(
                error = null,
                infoMessage = if (_state.value.socialLoginProvider != null) _state.value.infoMessage else null,
            )
    }

    val currentServerUrl: String
        get() = tokenStorage.serverUrl

    fun updateServerUrl(url: String) {
        tokenStorage.serverUrl = url
    }

    companion object {
        private const val DEFAULT_SOCIAL_AUTH_TTL_MILLIS = 10L * 60L * 1000L
        private const val MAX_SOCIAL_POLL_BACKOFF_MILLIS = 5_000L
    }
}
