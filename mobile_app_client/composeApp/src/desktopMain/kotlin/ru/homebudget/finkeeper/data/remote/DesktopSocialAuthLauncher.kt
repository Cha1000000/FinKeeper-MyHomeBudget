package ru.homebudget.finkeeper.data.remote

import java.awt.Desktop
import java.net.URI

class DesktopSocialAuthLauncher : SocialAuthLauncher {
    override val clientType: String = "desktop"

    override fun open(url: String): Boolean {
        return try {
            val uri = URI(url)
            if (Desktop.isDesktopSupported() && Desktop.getDesktop().isSupported(Desktop.Action.BROWSE)) {
                Desktop.getDesktop().browse(uri)
                return true
            }
            openViaOsCommand(url)
        } catch (_: Exception) {
            openViaOsCommand(url)
        }
    }

    private fun openViaOsCommand(url: String): Boolean {
        val os = System.getProperty("os.name", "").lowercase()
        val command =
            when {
                os.contains("linux") -> listOf("xdg-open", url)
                os.contains("mac") || os.contains("darwin") -> listOf("open", url)
                os.contains("win") -> listOf("rundll32", "url.dll,FileProtocolHandler", url)
                else -> return false
            }
        return try {
            ProcessBuilder(command).start()
            true
        } catch (_: Exception) {
            false
        }
    }
}
