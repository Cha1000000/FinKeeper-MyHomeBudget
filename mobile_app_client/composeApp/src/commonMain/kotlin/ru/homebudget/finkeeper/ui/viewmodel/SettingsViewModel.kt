package ru.homebudget.finkeeper.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.homebudget.finkeeper.data.analytics.AnalyticsEvents
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.homebudget.finkeeper.data.analytics.NoOpAnalyticsTracker
import ru.homebudget.finkeeper.data.model.BackupEntry
import ru.homebudget.finkeeper.data.model.DebugTokenPreview
import ru.homebudget.finkeeper.data.model.Entitlements
import ru.homebudget.finkeeper.data.model.FamilyStatusResponse
import ru.homebudget.finkeeper.data.model.PersonalSharingSettings
import ru.homebudget.finkeeper.data.model.RolePermissionSet
import ru.homebudget.finkeeper.data.model.User
import ru.homebudget.finkeeper.data.model.UserSessionEntry
import ru.homebudget.finkeeper.data.network.NetworkMonitor
import ru.homebudget.finkeeper.data.remote.ApiClient
import ru.homebudget.finkeeper.data.remote.ApiException
import ru.homebudget.finkeeper.data.repository.SyncManager
import ru.homebudget.finkeeper.ui.Strings
import ru.homebudget.finkeeper.util.FileTransfer
import ru.homebudget.finkeeper.util.RetryConfig
import ru.homebudget.finkeeper.util.withRetry

data class SettingsState(
    val isLoading: Boolean = false,
    val isFamilyBusy: Boolean = false,
    val isBackupsLoading: Boolean = false,
    val backupEntries: List<BackupEntry> = emptyList(),
    val maxBackups: Int = 5,
    val sessions: List<UserSessionEntry> = emptyList(),
    val maxDevices: Int = 2,
    val isUnlimitedDevices: Boolean = false,
    val isSessionsLoading: Boolean = false,
    val statusMessage: String? = null,
    val statusIsError: Boolean = false,
    val error: String? = null,
    val isOnline: Boolean = true,
    val isSyncing: Boolean = false,
    val pendingSyncCount: Long = 0L,
    val lastSyncError: String? = null,
    val lastSuccessfulSyncAt: String? = null,
    val emailDebugToken: DebugTokenPreview? = null,
)

class SettingsViewModel(
    private val apiClient: ApiClient,
    private val syncManager: SyncManager,
    private val networkMonitor: NetworkMonitor,
    private val analyticsTracker: AnalyticsTracker = NoOpAnalyticsTracker,
) : ViewModel() {
    private val _state = MutableStateFlow(SettingsState())
    val state: StateFlow<SettingsState> = _state.asStateFlow()

    init {
        loadBackups()
        loadSessions()
        viewModelScope.launch {
            networkMonitor.isOnline.collectLatest { isOnline ->
                _state.value = _state.value.copy(isOnline = isOnline)
            }
        }
        viewModelScope.launch {
            syncManager.isSyncing.collectLatest { isSyncing ->
                _state.value = _state.value.copy(isSyncing = isSyncing)
            }
        }
        viewModelScope.launch {
            syncManager.pendingCount.collectLatest { pendingCount ->
                _state.value = _state.value.copy(pendingSyncCount = pendingCount)
            }
        }
        viewModelScope.launch {
            syncManager.lastSyncError.collectLatest { syncError ->
                _state.value = _state.value.copy(lastSyncError = syncError)
            }
        }
        viewModelScope.launch {
            syncManager.lastSuccessfulSyncAt.collectLatest { lastSuccessfulSyncAt ->
                _state.value = _state.value.copy(lastSuccessfulSyncAt = lastSuccessfulSyncAt)
            }
        }
    }

    fun loadBackups() {
        viewModelScope.launch {
            _state.value = _state.value.copy(isBackupsLoading = true)
            try {
                val response =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.getBackupEntries()
                    }
                _state.value =
                    _state.value.copy(
                        isBackupsLoading = false,
                        backupEntries = response.backups,
                        maxBackups = response.maxBackups,
                    )
            } catch (e: ApiException) {
                if (e.statusCode == 403 && e.code == "FAMILY_OWNER_ONLY") {
                    _state.value = _state.value.copy(
                        isBackupsLoading = false,
                        backupEntries = emptyList(),
                    )
                } else {
                    _state.value =
                        _state.value.copy(
                            isBackupsLoading = false,
                            statusMessage = e.message,
                            statusIsError = true,
                        )
                }
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isBackupsLoading = false,
                        statusMessage =
                            if (networkMonitor.isNetworkAvailable) {
                                Strings.ERROR_LOADING_BACKUPS
                            } else {
                                Strings.OFFLINE_RETRY_LATER
                            },
                        statusIsError = true,
                    )
            }
        }
    }

    fun updateUsername(username: String, onSuccess: () -> Unit) {
        val trimmedUsername = username.trim()
        if (trimmedUsername.isBlank()) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.ENTER_USERNAME_AND_PASSWORD,
                    statusIsError = true,
                )
            return
        }
        if (trimmedUsername.length > 64) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.USERNAME_TOO_LONG,
                    statusIsError = true,
                )
            return
        }
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                withRetry(config = RetryConfig(maxAttempts = 3)) {
                    apiClient.updateUsername(trimmedUsername)
                }
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.USERNAME_UPDATED,
                        statusIsError = false,
                    )
                onSuccess()
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage =
                            if (networkMonitor.isNetworkAvailable) {
                                Strings.ERROR_UPDATING_NAME
                            } else {
                                Strings.OFFLINE_RETRY_LATER
                            },
                        statusIsError = true,
                    )
            }
        }
    }

    fun updatePassword(
        currentPassword: String,
        newPassword: String,
        onSuccess: () -> Unit = {},
    ) {
        if (currentPassword.isBlank() || newPassword.isBlank()) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.ENTER_USERNAME_AND_PASSWORD,
                    statusIsError = true,
                )
            return
        }
        if (newPassword.length < 6) {
            _state.value =
                _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.PASSWORD_TOO_SHORT,
                    statusIsError = true,
                )
            return
        }
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                withRetry(config = RetryConfig(maxAttempts = 3)) {
                    apiClient.updatePassword(currentPassword, newPassword)
                }
                onSuccess()
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.PASSWORD_CHANGED,
                        statusIsError = false,
                    )
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage =
                            if (networkMonitor.isNetworkAvailable) {
                                Strings.ERROR_CHANGING_PASSWORD
                            } else {
                                Strings.OFFLINE_RETRY_LATER
                            },
                        statusIsError = true,
                    )
            }
        }
    }

    fun updateUserEmail(
        email: String,
        onSuccess: (User) -> Unit,
    ) {
        val normalizedEmail = email.trim().lowercase()
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                val response =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.updateUserEmail(normalizedEmail)
                    }
                onSuccess(response.user)
                val verificationDeliveryFailed = response.verificationRequired && response.delivery?.delivered == false
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage =
                            if (verificationDeliveryFailed) {
                                Strings.EMAIL_SAVE_VERIFICATION_DELIVERY_FAILED
                            } else if (response.verificationRequired) {
                                Strings.EMAIL_SAVE_REQUIRES_VERIFICATION
                            } else {
                                Strings.EMAIL_UPDATED
                            },
                        statusIsError = verificationDeliveryFailed,
                        emailDebugToken = response.debug?.emailVerification,
                    )
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.OFFLINE_RETRY_LATER,
                        statusIsError = true,
                    )
            }
        }
    }

    fun clearUserEmail(onSuccess: (User) -> Unit) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                val response =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.clearUserEmail()
                    }
                onSuccess(response.user)
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.EMAIL_REMOVED,
                        statusIsError = false,
                    )
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.OFFLINE_RETRY_LATER,
                        statusIsError = true,
                    )
            }
        }
    }

    fun requestEmailVerification(onSuccess: (User) -> Unit) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                val response =
                    withRetry(config = RetryConfig(maxAttempts = 3)) {
                        apiClient.requestEmailVerification()
                    }
                analyticsTracker.logEvent(AnalyticsEvents.EMAIL_VERIFICATION_REQUESTED)
                onSuccess(response.user)
                val verificationDeliveryFailed = response.verificationRequired && response.delivery?.delivered == false
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = if (verificationDeliveryFailed) Strings.EMAIL_VERIFICATION_DELIVERY_FAILED else Strings.EMAIL_VERIFICATION_SENT,
                        statusIsError = verificationDeliveryFailed,
                        emailDebugToken = response.debug?.emailVerification,
                    )
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.OFFLINE_RETRY_LATER,
                        statusIsError = true,
                    )
            }
        }
    }

    fun createBackup() {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                withRetry(config = RetryConfig(maxAttempts = 3)) {
                    apiClient.createManualBackup()
                }
                analyticsTracker.logEvent(AnalyticsEvents.BACKUP_CREATED)
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.BACKUP_CREATED,
                        statusIsError = false,
                    )
                loadBackups()
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage =
                            if (networkMonitor.isNetworkAvailable) {
                                Strings.ERROR_CREATING_BACKUP
                            } else {
                                Strings.OFFLINE_RETRY_LATER
                            },
                        statusIsError = true,
                    )
            }
        }
    }

    fun restoreBackup(
        backupId: Int,
        confirmationText: String,
        onSuccess: () -> Unit,
    ) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null, emailDebugToken = null)
            try {
                withRetry(config = RetryConfig(maxAttempts = 3)) {
                    apiClient.restoreBackup(backupId, confirmationText)
                }
                analyticsTracker.logEvent(AnalyticsEvents.BACKUP_RESTORED)
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = Strings.DATA_RESTORED,
                        statusIsError = false,
                    )
                loadBackups()
                onSuccess()
            } catch (e: ApiException) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage = e.message,
                        statusIsError = true,
                    )
            } catch (_: Exception) {
                _state.value =
                    _state.value.copy(
                        isLoading = false,
                        statusMessage =
                            if (networkMonitor.isNetworkAvailable) {
                                Strings.ERROR_RESTORING_DATA
                            } else {
                                Strings.OFFLINE_RETRY_LATER
                            },
                        statusIsError = true,
                    )
            }
        }
    }

    fun retrySync() {
        if (!networkMonitor.isNetworkAvailable) {
            _state.value =
                _state.value.copy(
                    statusMessage = Strings.OFFLINE_RETRY_LATER,
                    statusIsError = true,
                )
            return
        }
        analyticsTracker.logEvent(AnalyticsEvents.SYNC_MANUAL_RETRY)
        syncManager.retryFailed()
        syncManager.syncAll()
        _state.value =
            _state.value.copy(
                statusMessage = Strings.SYNC_IN_PROGRESS,
                statusIsError = false,
            )
    }

    fun clearSyncError() {
        syncManager.clearSyncError()
    }

    fun clearStatus() {
        _state.value = _state.value.copy(statusMessage = null, emailDebugToken = null)
    }

    fun loadSessions() {
        viewModelScope.launch {
            _state.value = _state.value.copy(isSessionsLoading = true)
            try {
                val res = withRetry(config = RetryConfig(maxAttempts = 2)) {
                    apiClient.getUserSessions()
                }
                _state.value = _state.value.copy(
                    isSessionsLoading = false,
                    sessions = res.sessions,
                    maxDevices = res.maxDevices,
                    isUnlimitedDevices = res.isUnlimited,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(isSessionsLoading = false)
            }
        }
    }

    fun revokeSession(sessionId: Int) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null)
            try {
                apiClient.revokeUserSession(sessionId)
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.PRO_SESSIONS_REVOKED_SUCCESS,
                    statusIsError = false,
                )
                loadSessions()
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = e.message,
                    statusIsError = true,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.OPERATION_FAILED,
                    statusIsError = true,
                )
            }
        }
    }

    fun togglePinBackup(backup: BackupEntry) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null)
            try {
                apiClient.togglePinBackup(backup.id, !backup.isPinned)
                _state.value = _state.value.copy(isLoading = false)
                loadBackups()
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = e.message,
                    statusIsError = true,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.OPERATION_FAILED,
                    statusIsError = true,
                )
            }
        }
    }

    fun exportBackupJson(backup: BackupEntry) {
        viewModelScope.launch {
            _state.value = _state.value.copy(isLoading = true, statusMessage = null)
            try {
                val bytes = apiClient.exportBackupJsonBytes(backup.id)
                val datePart = backup.createdAt.take(10).ifBlank { "snapshot" }
                val fileName = "finkeeper24-backup-${backup.id}-$datePart.json"
                val savedPath = withContext(Dispatchers.Default) {
                    FileTransfer.saveDownloadedFile(fileName, bytes)
                }
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = savedPath?.let { Strings.PRO_BACKUP_JSON_SAVED_FORMAT.replace("%1\$s", it) },
                    statusIsError = false,
                )
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = e.message,
                    statusIsError = true,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.OPERATION_FAILED,
                    statusIsError = true,
                )
            }
        }
    }

    fun importBackupJsonFromFile() {
        viewModelScope.launch {
            val picked = withContext(Dispatchers.Default) {
                FileTransfer.pickBackupJsonFile()
            } ?: return@launch
            _state.value = _state.value.copy(isLoading = true, statusMessage = null)
            try {
                apiClient.importBackupJson(
                    backupJsonText = picked.second,
                    restoreImmediately = false,
                )
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.PRO_BACKUP_JSON_IMPORTED,
                    statusIsError = false,
                )
                loadBackups()
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = e.message,
                    statusIsError = true,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    statusMessage = Strings.OPERATION_FAILED,
                    statusIsError = true,
                )
            }
        }
    }

    // ── Family Access (Веха 3) ──

    fun createFamilyGroup(
        name: String,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        val trimmed = name.trim().ifBlank { Strings.FAMILY_GROUP_NAME_DEFAULT }
        runFamilyAction(
            successMessage = Strings.FAMILY_CREATED_SUCCESS,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.createFamilyGroup(trimmed)
            analyticsTracker.logEvent(AnalyticsEvents.FAMILY_GROUP_CREATED)
            res.family to null
        }
    }

    fun joinFamilyByCode(
        code: String,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        val trimmed = code.trim().uppercase()
        if (trimmed.isBlank()) return
        runFamilyAction(
            successMessage = Strings.FAMILY_JOINED_SUCCESS,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.joinFamilyByCode(trimmed)
            analyticsTracker.logEvent(
                AnalyticsEvents.FAMILY_GROUP_JOINED,
                mapOf(AnalyticsEvents.Params.ROLE to (res.family.role ?: "member")),
            )
            res.family to res.entitlements
        }
    }

    fun updateFamilySettings(
        name: String? = null,
        hiddenTotalsMode: String? = null,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_SETTINGS_SAVED,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.updateFamilySettings(name = name, hiddenTotalsMode = hiddenTotalsMode)
            res.family to null
        }
    }

    fun updateFamilyRolePermissions(
        role: String,
        permissions: RolePermissionSet,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_PERMS_SAVED,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.updateFamilyRolePermissions(role, permissions)
            res.family to null
        }
    }

    fun updateFamilyMemberRole(
        memberUserId: Int,
        role: String,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_MEMBER_UPDATED,
            resetLocalCache = false,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.updateFamilyMember(memberUserId, role = role)
            res.family to null
        }
    }

    fun removeFamilyMember(
        memberUserId: Int,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_MEMBER_REMOVED,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.removeFamilyMember(memberUserId)
            res.family to null
        }
    }

    fun updateFamilyPersonalSharing(
        sharing: PersonalSharingSettings,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_SHARING_SAVED,
            resetLocalCache = false,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.updateFamilyPersonalSharing(sharing)
            res.family to null
        }
    }

    fun createFamilyInvite(
        role: String,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_INVITE_CREATED,
            resetLocalCache = false,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.createFamilyInvite(role)
            res.family to null
        }
    }

    fun revokeFamilyInvite(
        inviteId: Int,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_INVITE_REVOKED,
            resetLocalCache = false,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.revokeFamilyInvite(inviteId)
            res.family to null
        }
    }

    fun leaveFamilyGroup(
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_LEFT_SUCCESS,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.leaveFamilyGroup()
            res.family to res.entitlements
        }
    }

    fun deleteFamilyGroup(
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
    ) {
        runFamilyAction(
            successMessage = Strings.FAMILY_DISSOLVED_SUCCESS,
            resetLocalCache = true,
            onUpdated = onUpdated,
        ) {
            val res = apiClient.deleteFamilyGroup()
            res.family to res.entitlements
        }
    }

    private fun runFamilyAction(
        successMessage: String,
        resetLocalCache: Boolean,
        onUpdated: (FamilyStatusResponse, Entitlements?) -> Unit,
        block: suspend () -> Pair<FamilyStatusResponse, Entitlements?>,
    ) {
        if (_state.value.isFamilyBusy) return
        viewModelScope.launch {
            _state.value = _state.value.copy(isFamilyBusy = true, statusMessage = null)
            try {
                val (family, entitlements) = block()
                onUpdated(family, entitlements)
                if (resetLocalCache) {
                    syncManager.resetSyncedCacheAndSync()
                }
                _state.value = _state.value.copy(
                    isFamilyBusy = false,
                    statusMessage = successMessage,
                    statusIsError = false,
                )
            } catch (e: ApiException) {
                _state.value = _state.value.copy(
                    isFamilyBusy = false,
                    statusMessage = e.message,
                    statusIsError = true,
                )
            } catch (_: Exception) {
                _state.value = _state.value.copy(
                    isFamilyBusy = false,
                    statusMessage = if (networkMonitor.isNetworkAvailable) Strings.OPERATION_FAILED else Strings.OFFLINE_RETRY_LATER,
                    statusIsError = true,
                )
            }
        }
    }
}
