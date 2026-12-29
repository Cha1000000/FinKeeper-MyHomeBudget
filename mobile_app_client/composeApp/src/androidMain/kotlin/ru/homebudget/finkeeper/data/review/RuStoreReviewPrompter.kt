package ru.homebudget.finkeeper.data.review

import android.content.Context
import android.os.Build
import android.util.Log
import ru.homebudget.finkeeper.data.analytics.AnalyticsEvents
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.rustore.sdk.review.RuStoreReviewManagerFactory
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Android-реализация запроса оценки через RuStore Review SDK.
 * Запрос запускается мягко после накопления [ReviewPromptPolicy.MIN_POSITIVE_ACTIONS]
 * успешных операций и защищён от повторного спама по времени и версии приложения.
 */
class RuStoreReviewPrompter(
    private val context: Context,
    private val analyticsTracker: AnalyticsTracker,
) : AppReviewPrompter {

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }
    private val inFlight = AtomicBoolean(false)

    override fun onPositiveAction() {
        val nextCount = prefs.getInt(KEY_ACTIONS_COUNT, 0) + 1
        prefs.edit().putInt(KEY_ACTIONS_COUNT, nextCount).apply()

        val now = System.currentTimeMillis()
        val lastPromptAt = prefs.getLong(KEY_LAST_PROMPT_AT, 0L)
        val lastVersionCode = prefs.getInt(KEY_LAST_PROMPT_VERSION, 0)
        val currentVersionCode = resolveAppVersionCode()

        if (
            !ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = nextCount,
                lastPromptAtMillis = lastPromptAt,
                lastPromptedVersionCode = lastVersionCode,
                currentVersionCode = currentVersionCode,
                nowMillis = now,
            )
        ) {
            return
        }

        if (!inFlight.compareAndSet(false, true)) return

        runCatching {
            val manager = RuStoreReviewManagerFactory.create(context)
            manager.requestReviewFlow()
                .addOnSuccessListener { reviewInfo ->
                    prefs.edit()
                        .putLong(KEY_LAST_PROMPT_AT, System.currentTimeMillis())
                        .putInt(KEY_LAST_PROMPT_VERSION, currentVersionCode)
                        .apply()
                    analyticsTracker.logEvent(AnalyticsEvents.REVIEW_PROMPT_REQUESTED)

                    manager.launchReviewFlow(reviewInfo)
                        .addOnSuccessListener {
                            inFlight.set(false)
                        }
                        .addOnFailureListener { throwable ->
                            Log.w(TAG, "launchReviewFlow failed: ${throwable.message}")
                            inFlight.set(false)
                        }
                }
                .addOnFailureListener { throwable ->
                    Log.w(TAG, "requestReviewFlow failed: ${throwable.message}")
                    inFlight.set(false)
                }
        }.onFailure { throwable ->
            Log.w(TAG, "RuStore review init error: ${throwable.message}")
            inFlight.set(false)
        }
    }

    @Suppress("DEPRECATION")
    private fun resolveAppVersionCode(): Int = runCatching {
        val pkgInfo = context.packageManager.getPackageInfo(context.packageName, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.longVersionCode.toInt()
        } else {
            pkgInfo.versionCode
        }
    }.getOrDefault(0)

    private companion object {
        const val TAG = "RuStoreReviewPrompter"
        const val PREFS_NAME = "finkeeper_review_prompt"
        const val KEY_ACTIONS_COUNT = "positive_actions_count"
        const val KEY_LAST_PROMPT_AT = "last_prompt_at_ms"
        const val KEY_LAST_PROMPT_VERSION = "last_prompt_version_code"
    }
}
