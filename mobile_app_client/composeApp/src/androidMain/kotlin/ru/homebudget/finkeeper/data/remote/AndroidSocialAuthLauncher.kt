package ru.homebudget.finkeeper.data.remote

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import ru.homebudget.finkeeper.AndroidCurrentActivityHolder

class AndroidSocialAuthLauncher(
    private val context: Context,
) : SocialAuthLauncher {
    override val clientType: String = "android"
    override val redirectUri: String = "finkeeper24://auth/callback"

    override fun open(url: String): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun openAuth(url: String): Boolean {
        val uri = Uri.parse(url)
        val activity = AndroidCurrentActivityHolder.currentActivity
        if (activity != null) {
            try {
                val customTabsIntent = CustomTabsIntent.Builder()
                    .setShowTitle(true)
                    .build()
                customTabsIntent.launchUrl(activity, uri)
                return true
            } catch (_: Exception) {
                // Если браузер с поддержкой Custom Tabs не установлен — откатываемся к обычному браузеру
            }
        }
        return open(url)
    }
}
