package ru.homebudget.finkeeper.data.remote

interface SocialAuthLauncher {
    val clientType: String

    /** Deep link для автоматического возврата из OAuth-браузера в приложение (если поддерживается платформой). */
    val redirectUri: String?
        get() = null

    fun open(url: String): Boolean

    /** Открывает OAuth-авторизацию (на Android — через Custom Tabs в той же задаче, чтобы вкладка закрылась при возврате). */
    fun openAuth(url: String): Boolean = open(url)
}
