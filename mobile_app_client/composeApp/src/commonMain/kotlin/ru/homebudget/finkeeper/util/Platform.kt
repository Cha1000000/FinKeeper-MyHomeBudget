package ru.homebudget.finkeeper.util

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

expect val isDesktop: Boolean

/** Платформа для сервера (заголовок X-App-Platform): android, ios или desktop */
expect val appPlatform: String

/** Человекочитаемое имя устройства и ОС для списка сессий (заголовок X-Device-Name, ASCII). */
expect val appDeviceName: String

@Composable
expect fun AppLogoIcon(modifier: Modifier = Modifier)

/** Настраивает цвета иконок системного статус-бара и панели навигации (Android) */
@Composable
expect fun ConfigureSystemBars(isDark: Boolean)

/** Вызывает [onResume] при возврате приложения на передний план. */
@Composable
expect fun ObserveAppResume(onResume: () -> Unit)
