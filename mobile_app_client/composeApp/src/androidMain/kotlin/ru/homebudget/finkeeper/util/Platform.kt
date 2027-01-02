package ru.homebudget.finkeeper.util

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

actual val isDesktop: Boolean = false

actual val appPlatform: String = "android"

actual val appDeviceName: String by lazy {
    val manufacturer = Build.MANUFACTURER.orEmpty().trim()
    val model = Build.MODEL.orEmpty().trim()
    val deviceLabel = when {
        model.isBlank() -> ""
        manufacturer.isNotBlank() && !model.startsWith(manufacturer, ignoreCase = true) ->
            "${manufacturer.replaceFirstChar { it.uppercase() }} $model"
        else -> model
    }
    if (deviceLabel.isBlank()) "Android" else "Android - $deviceLabel"
}

@Composable
actual fun AppLogoIcon(modifier: Modifier) {
    // Not used on mobile
}

@Composable
actual fun ConfigureSystemBars(isDark: Boolean) {
    val view = LocalView.current
    if (view.isInEditMode) return
    val context = view.context
    val activity = remember(context) {
        var ctx: Context? = context
        while (ctx is ContextWrapper) {
            if (ctx is Activity) break
            ctx = ctx.baseContext
        }
        ctx as? Activity
    }
    SideEffect {
        activity?.window?.let { window ->
            val controller = WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
    }
}

@Composable
actual fun ObserveAppResume(onResume: () -> Unit) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnResume by rememberUpdatedState(onResume)
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                currentOnResume()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }
}
