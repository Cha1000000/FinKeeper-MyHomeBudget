package ru.homebudget.finkeeper.util

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UIApplicationDidBecomeActiveNotification

actual val isDesktop: Boolean = false

actual val appPlatform: String = "ios"

actual val appDeviceName: String = "iOS"

@Composable
actual fun AppLogoIcon(modifier: Modifier) {
    // Not used on mobile
}

@Composable
actual fun ConfigureSystemBars(isDark: Boolean) {
    // iOS handles status bar style separately
}

@Composable
actual fun ObserveAppResume(onResume: () -> Unit) {
    val currentOnResume by rememberUpdatedState(onResume)
    DisposableEffect(Unit) {
        val observer = NSNotificationCenter.defaultCenter.addObserverForName(
            name = UIApplicationDidBecomeActiveNotification,
            `object` = null,
            queue = NSOperationQueue.mainQueue,
        ) { _ ->
            currentOnResume()
        }
        onDispose {
            NSNotificationCenter.defaultCenter.removeObserver(observer)
        }
    }
}
