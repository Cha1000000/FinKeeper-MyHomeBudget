package ru.homebudget.finkeeper.di

import android.content.Context
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.driver.android.AndroidSqliteDriver
import org.koin.dsl.module
import ru.homebudget.finkeeper.BuildConfig
import ru.homebudget.finkeeper.data.analytics.AnalyticsTracker
import ru.homebudget.finkeeper.data.analytics.AppMetricaAnalyticsTracker
import ru.homebudget.finkeeper.data.local.database.DatabaseProvider
import ru.homebudget.finkeeper.data.local.database.FinKeeperDatabase
import ru.homebudget.finkeeper.data.network.NetworkMonitor
import ru.homebudget.finkeeper.data.remote.AndroidSocialAuthLauncher
import ru.homebudget.finkeeper.data.remote.AndroidSecureTokenStorage
import ru.homebudget.finkeeper.data.remote.SecureTokenStorage
import ru.homebudget.finkeeper.data.remote.SocialAuthLauncher
import ru.homebudget.finkeeper.data.review.AppReviewPrompter
import ru.homebudget.finkeeper.data.review.RuStoreReviewPrompter
import ru.homebudget.finkeeper.data.update.AppUpdateChecker
import ru.homebudget.finkeeper.data.update.RuStoreUpdateChecker

/**
 * Android модуль Koin DI
 * Содержит зависимости специфичные для Android
 */
val androidAppModule =
    module {
        single<SecureTokenStorage> { AndroidSecureTokenStorage(get()) }
        single<SocialAuthLauncher> { AndroidSocialAuthLauncher(get()) }
        single<AppUpdateChecker> { RuStoreUpdateChecker(get(), get()) }
        single<AppReviewPrompter> { RuStoreReviewPrompter(get(), get()) }

        // Database Driver для Android
        single<SqlDriver> {
            AndroidSqliteDriver(
                FinKeeperDatabase.Schema,
                get<Context>(),
                "FinKeeperDatabase.db",
            )
        }

        // Database Provider
        single { DatabaseProvider(get()) }

        // Network Monitor
        single { NetworkMonitor(get()) }

        // Analytics (Yandex AppMetrica)
        single<AnalyticsTracker> {
            AppMetricaAnalyticsTracker(
                enabled = BuildConfig.APPMETRICA_ENABLED && BuildConfig.APPMETRICA_API_KEY.isNotBlank(),
            )
        }
    }
