package ru.homebudget.finkeeper.data.review

/**
 * Кроссплатформенный интерфейс запроса оценки приложения в сторе.
 * - Android: RuStore In-app Review SDK ([RuStoreReviewPrompter]).
 * - Desktop / iOS: заглушка [NoOpAppReviewPrompter].
 */
interface AppReviewPrompter {
    /**
     * Вызывается после успешного позитивного действия пользователя
     * (например, добавления расхода или дохода).
     */
    fun onPositiveAction()
}

object NoOpAppReviewPrompter : AppReviewPrompter {
    override fun onPositiveAction() = Unit
}

/**
 * Правила мягкого показа запроса оценки без навязчивости:
 * - минимум 5 добавленных записей;
 * - не чаще 1 раза в 30 дней;
 * - не чаще 1 раза на одну версию приложения (versionCode).
 */
object ReviewPromptPolicy {
    const val MIN_POSITIVE_ACTIONS = 5
    const val COOLDOWN_MS = 30L * 24L * 60L * 60L * 1000L

    fun shouldPrompt(
        positiveActionsCount: Int,
        lastPromptAtMillis: Long,
        lastPromptedVersionCode: Int,
        currentVersionCode: Int,
        nowMillis: Long,
    ): Boolean {
        if (positiveActionsCount < MIN_POSITIVE_ACTIONS) return false
        if (currentVersionCode > 0 && lastPromptedVersionCode == currentVersionCode) return false
        if (lastPromptAtMillis > 0L && (nowMillis - lastPromptAtMillis) < COOLDOWN_MS) return false
        return true
    }
}
