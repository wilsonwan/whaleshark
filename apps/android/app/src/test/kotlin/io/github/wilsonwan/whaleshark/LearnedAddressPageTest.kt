package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Looper
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

private const val SERVER = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"

class LearnedAddressPageTest : ShellFixture() {
    private val home = Address("192.168.1.20", 22)
    private val tailnet = Address("100.80.1.2", 22)
    private val entry = MachineEntry("m", "Workbench", "sam", listOf(home))

    private fun directory() = buildJsonObject {
        put("epoch", "e")
        put("seq", 1)
        put("reset", true)
        putJsonArray("entities") {
            addJsonObject {
                put("kind", "machine")
                put("id", "k")
                put("seq", 1)
                putJsonObject("data") {
                    put("name", "Workbench")
                    put("serverId", SERVER)
                }
            }
        }
    }

    private fun computer() =
        ListedComputer(
            SERVER,
            "Workbench",
            user = "sam",
            addresses = listOf(home, tailnet).map { ListedAddress(it.host, it.port) },
            hostKeys = emptyList(),
        )

    private fun openConnected() {
        val peer =
            PanelPeer(listOf(Computers.FEATURE)) { request ->
                when (request.method) {
                    "directory.subscribe" -> directory()
                    "computers.subscribe" -> buildJsonObject { put("computer", computer().json()) }
                    "access.subscribe" -> buildJsonObject { putJsonArray("requests") {} }
                    else -> null
                }
            }
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        app.signIn = { SignInResult.Success }
        app.runs = peer::run
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(entry), entry, mapOf(home to app.offered))
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
        openConnection()
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag("way").fetchSemanticsNodes().size == 2
        }
    }

    @Test
    fun theConnectionPageNamesEachWayAndForgetsThemWithTheConnection() {
        openConnected()
        val ways = compose.onAllNodesWithTag("way")
        ways[0].assertTextEquals("sam@192.168.1.20:22", "Local network", "In use")
        ways[1].assertTextEquals("sam@100.80.1.2:22", "Tailscale")
        val kept = app.engine.learnedWays
        compose.waitUntil(10000) { kept.of("m").addresses == listOf(tailnet) }

        tap("configure")
        tag("remove").performScrollTo().performClick()
        tap("confirm")
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idle()
            kept.of("m") == Learned()
        }
    }
}
