package ru.homebudget.finkeeper.ui.viewmodel

import com.russhwolf.settings.MapSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import ru.homebudget.finkeeper.data.model.PendingSocialAuthAttempt
import ru.homebudget.finkeeper.data.network.ServerLinkState
import ru.homebudget.finkeeper.data.remote.ApiClient
import ru.homebudget.finkeeper.data.remote.ApiTimeouts
import ru.homebudget.finkeeper.data.remote.SecureTokenStorage
import ru.homebudget.finkeeper.data.remote.SocialAuthLauncher
import ru.homebudget.finkeeper.data.remote.TokenStorage
import ru.homebudget.finkeeper.ui.Strings
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Clock
import kotlin.time.Duration.Companion.minutes

@OptIn(ExperimentalCoroutinesApi::class)
class SocialAuthResilienceTest {
    private val fastTimeouts = ApiTimeouts(requestMillis = 3_000, connectMillis = 1_500, socketMillis = 1_500)

    @BeforeTest
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Default)
    }

    @AfterTest
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun socialLogin_survivesBackgroundNetworkFailuresAndCompletesOnResume() =
        runBlocking {
            val pollAttempts = AtomicInteger(0)
            val allowComplete = AtomicBoolean(false)
            val expiresAt = (Clock.System.now() + 10.minutes).toString()

            withMockAuthServer(
                handler = { method, path ->
                    when {
                        method == "GET" && path == "/api/auth/social/providers" ->
                            MockReply.Http("200 OK", """{"providers":[{"id":"google","enabled":true}]}""")
                        method == "POST" && path == "/api/auth/oauth/google/native/start" ->
                            MockReply.Http(
                                "200 OK",
                                """{"provider":"google","clientType":"android","attemptToken":"tok-bg-1","authorizeUrl":"https://accounts.google.com/test","expiresAt":"$expiresAt","pollIntervalMs":750}""",
                            )
                        method == "GET" && path == "/api/auth/oauth/native/tok-bg-1" -> {
                            val n = pollAttempts.incrementAndGet()
                            if (n <= 2 || !allowComplete.get()) {
                                // Имитация блокировки сети фоновому процессу (Android 15/16 APP_BACKGROUND)
                                MockReply.DropConnection
                            } else {
                                MockReply.Http(
                                    "200 OK",
                                    """{"provider":"google","clientType":"android","status":"completed","code":"code-ok-1","expiresAt":"$expiresAt"}""",
                                )
                            }
                        }
                        method == "POST" && path == "/api/auth/oauth/exchange" ->
                            MockReply.Http(
                                "200 OK",
                                """{"token":"access-42","accessToken":"access-42","refreshToken":"refresh-42","user":{"id":42,"username":"Владимир","email":"v@example.com"}}""",
                            )
                        else -> MockReply.Http("404 Not Found", """{"error":"not_found"}""")
                    }
                },
            ) { port ->
                val storage = createTokenStorage(port)
                val apiClient = ApiClient(storage, ServerLinkState(), fastTimeouts)
                val launcher = FakeSocialAuthLauncher(openResult = true)
                val viewModel = AuthViewModel(apiClient, storage, launcher)

                viewModel.loginWithSocial("google")

                awaitCondition(timeoutMs = 5_000) { pollAttempts.get() >= 2 }

                // После сетевых ошибок в фоне попытка входа не должна сбрасываться в ошибку подключения
                assertNull(viewModel.state.value.error)
                assertEquals("google", viewModel.state.value.socialLoginProvider)
                assertEquals(Strings.SOCIAL_LOGIN_IN_PROGRESS, viewModel.state.value.infoMessage)
                assertNotNull(storage.loadPendingSocialAuth())

                // Пользователь завершил вход в браузере и вернулся в приложение
                allowComplete.set(true)
                viewModel.onAppResumed()

                awaitCondition(timeoutMs = 5_000) { viewModel.state.value.isAuthenticated }

                assertTrue(viewModel.state.value.isAuthenticated)
                assertEquals(42, viewModel.state.value.user?.id)
                assertEquals("Владимир", viewModel.state.value.user?.username)
                assertNull(viewModel.state.value.socialLoginProvider)
                assertNull(viewModel.state.value.error)
                assertEquals("access-42", storage.accessToken)
                assertEquals("refresh-42", storage.refreshToken)
                assertEquals("Владимир", storage.username)
                assertEquals("v@example.com", storage.email)
                assertNull(storage.loadPendingSocialAuth())
            }
        }

    @Test
    fun socialLogin_resumesPersistedAttemptAfterViewModelRecreation() =
        runBlocking {
            val expiresAt = (Clock.System.now() + 10.minutes).toString()

            withMockAuthServer(
                handler = { method, path ->
                    when {
                        method == "GET" && path == "/api/auth/social/providers" ->
                            MockReply.Http("200 OK", """{"providers":[{"id":"yandex","enabled":true}]}""")
                        method == "GET" && path == "/api/auth/oauth/native/tok-recreate-1" ->
                            MockReply.Http(
                                "200 OK",
                                """{"provider":"yandex","clientType":"android","status":"completed","code":"ya-code-7","expiresAt":"$expiresAt"}""",
                            )
                        method == "POST" && path == "/api/auth/oauth/exchange" ->
                            MockReply.Http(
                                "200 OK",
                                """{"token":"access-ya","accessToken":"access-ya","refreshToken":"refresh-ya","user":{"id":7,"username":"Яндекс Тест","email":"ya@example.ru"}}""",
                            )
                        else -> MockReply.Http("404 Not Found", """{"error":"not_found"}""")
                    }
                },
            ) { port ->
                val storage = createTokenStorage(port)
                storage.savePendingSocialAuth(
                    PendingSocialAuthAttempt(
                        provider = "yandex",
                        attemptToken = "tok-recreate-1",
                        expiresAt = expiresAt,
                        pollIntervalMs = 750,
                    ),
                )

                val apiClient = ApiClient(storage, ServerLinkState(), fastTimeouts)
                val viewModel = AuthViewModel(apiClient, storage, FakeSocialAuthLauncher(openResult = true))

                awaitCondition(timeoutMs = 5_000) { viewModel.state.value.isAuthenticated }

                assertEquals(7, viewModel.state.value.user?.id)
                assertEquals("Яндекс Тест", storage.username)
                assertEquals("ya@example.ru", storage.email)
                assertNull(storage.loadPendingSocialAuth())
            }
        }

    @Test
    fun cancelSocialLogin_stopsPollingAndClearsPersistedAttempt() =
        runBlocking {
            val expiresAt = (Clock.System.now() + 10.minutes).toString()

            withMockAuthServer(
                handler = { method, path ->
                    when {
                        method == "GET" && path == "/api/auth/social/providers" ->
                            MockReply.Http("200 OK", """{"providers":[{"id":"google","enabled":true}]}""")
                        method == "POST" && path == "/api/auth/oauth/google/native/start" ->
                            MockReply.Http(
                                "200 OK",
                                """{"provider":"google","clientType":"android","attemptToken":"tok-cancel-1","authorizeUrl":"https://accounts.google.com/test","expiresAt":"$expiresAt","pollIntervalMs":750}""",
                            )
                        method == "GET" && path == "/api/auth/oauth/native/tok-cancel-1" ->
                            MockReply.Http(
                                "200 OK",
                                """{"provider":"google","clientType":"android","status":"pending","expiresAt":"$expiresAt"}""",
                            )
                        else -> MockReply.Http("404 Not Found", """{"error":"not_found"}""")
                    }
                },
            ) { port ->
                val storage = createTokenStorage(port)
                val apiClient = ApiClient(storage, ServerLinkState(), fastTimeouts)
                val viewModel = AuthViewModel(apiClient, storage, FakeSocialAuthLauncher(openResult = true))

                viewModel.loginWithSocial("google")
                awaitCondition(timeoutMs = 3_000) { storage.loadPendingSocialAuth() != null }

                viewModel.cancelSocialLogin()

                assertFalse(viewModel.state.value.isAuthenticated)
                assertNull(viewModel.state.value.socialLoginProvider)
                assertNull(viewModel.state.value.infoMessage)
                assertNull(viewModel.state.value.error)
                assertNull(storage.loadPendingSocialAuth())
            }
        }

    private suspend fun awaitCondition(
        timeoutMs: Long,
        condition: () -> Boolean,
    ) {
        val deadline = Clock.System.now().toEpochMilliseconds() + timeoutMs
        while (Clock.System.now().toEpochMilliseconds() < deadline) {
            if (condition()) return
            delay(50)
        }
        assertTrue(condition(), "Условие не выполнилось за ${timeoutMs} мс")
    }

    private fun createTokenStorage(port: Int): TokenStorage =
        TokenStorage(
            settings = MapSettings(),
            secureTokenStorage =
                object : SecureTokenStorage {
                    override var accessToken: String? = null
                    override var refreshToken: String? = null

                    override fun clear() {
                        accessToken = null
                        refreshToken = null
                    }
                },
        ).apply { serverUrl = "http://127.0.0.1:$port" }

    private class FakeSocialAuthLauncher(
        private val openResult: Boolean,
    ) : SocialAuthLauncher {
        override val clientType: String = "android"

        override fun open(url: String): Boolean = openResult
    }

    private sealed interface MockReply {
        data class Http(
            val status: String,
            val body: String,
        ) : MockReply

        data object DropConnection : MockReply
    }

    private suspend fun withMockAuthServer(
        handler: (method: String, path: String) -> MockReply,
        block: suspend (port: Int) -> Unit,
    ) {
        val running = AtomicBoolean(true)
        ServerSocket(0).use { server ->
            val worker =
                thread(isDaemon = true) {
                    while (running.get()) {
                        val socket =
                            try {
                                server.accept()
                            } catch (_: Exception) {
                                break
                            }
                        try {
                            socket.use { s ->
                                val reader = s.getInputStream().bufferedReader()
                                val requestLine = reader.readLine() ?: return@use
                                val parts = requestLine.split(" ")
                                val method = parts.getOrElse(0) { "GET" }
                                val path = parts.getOrElse(1) { "/" }.substringBefore("?")
                                var contentLength = 0
                                while (true) {
                                    val header = reader.readLine() ?: break
                                    if (header.isEmpty()) break
                                    if (header.startsWith("Content-Length:", ignoreCase = true)) {
                                        contentLength = header.substringAfter(":").trim().toIntOrNull() ?: 0
                                    }
                                }
                                if (contentLength > 0) {
                                    val buf = CharArray(contentLength)
                                    var read = 0
                                    while (read < contentLength) {
                                        val r = reader.read(buf, read, contentLength - read)
                                        if (r <= 0) break
                                        read += r
                                    }
                                }
                                when (val reply = handler(method, path)) {
                                    MockReply.DropConnection -> {
                                        // Немедленно закрываем сокет без ответа
                                    }
                                    is MockReply.Http -> {
                                        val bytes = reply.body.toByteArray()
                                        s.getOutputStream().apply {
                                            write(
                                                (
                                                    "HTTP/1.1 ${reply.status}\r\n" +
                                                        "Content-Type: application/json; charset=utf-8\r\n" +
                                                        "Content-Length: ${bytes.size}\r\n" +
                                                        "Connection: close\r\n\r\n"
                                                ).toByteArray(),
                                            )
                                            write(bytes)
                                            flush()
                                        }
                                    }
                                }
                            }
                        } catch (_: Exception) {
                        }
                    }
                }
            try {
                block(server.localPort)
            } finally {
                running.set(false)
                try {
                    server.close()
                } catch (_: Exception) {
                }
                worker.join(2_000)
            }
        }
    }
}
