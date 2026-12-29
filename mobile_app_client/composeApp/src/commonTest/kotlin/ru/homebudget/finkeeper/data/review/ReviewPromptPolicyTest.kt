package ru.homebudget.finkeeper.data.review

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ReviewPromptPolicyTest {
    private val now = 1_800_000_000_000L

    @Test
    fun shouldPrompt_belowThreshold_returnsFalse() {
        assertFalse(
            ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = ReviewPromptPolicy.MIN_POSITIVE_ACTIONS - 1,
                lastPromptAtMillis = 0L,
                lastPromptedVersionCode = 0,
                currentVersionCode = 15,
                nowMillis = now,
            ),
        )
    }

    @Test
    fun shouldPrompt_atThresholdFirstTime_returnsTrue() {
        assertTrue(
            ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = ReviewPromptPolicy.MIN_POSITIVE_ACTIONS,
                lastPromptAtMillis = 0L,
                lastPromptedVersionCode = 0,
                currentVersionCode = 15,
                nowMillis = now,
            ),
        )
    }

    @Test
    fun shouldPrompt_sameVersionAlreadyPrompted_returnsFalse() {
        assertFalse(
            ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = 20,
                lastPromptAtMillis = now - ReviewPromptPolicy.COOLDOWN_MS - 10_000L,
                lastPromptedVersionCode = 15,
                currentVersionCode = 15,
                nowMillis = now,
            ),
        )
    }

    @Test
    fun shouldPrompt_withinCooldownOnNewVersion_returnsFalse() {
        assertFalse(
            ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = 20,
                lastPromptAtMillis = now - ReviewPromptPolicy.COOLDOWN_MS + 60_000L,
                lastPromptedVersionCode = 14,
                currentVersionCode = 15,
                nowMillis = now,
            ),
        )
    }

    @Test
    fun shouldPrompt_afterCooldownOnNewVersion_returnsTrue() {
        assertTrue(
            ReviewPromptPolicy.shouldPrompt(
                positiveActionsCount = 20,
                lastPromptAtMillis = now - ReviewPromptPolicy.COOLDOWN_MS - 1_000L,
                lastPromptedVersionCode = 14,
                currentVersionCode = 15,
                nowMillis = now,
            ),
        )
    }
}
