package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@Config(qualifiers = "w360dp-h900dp-mdpi", shadows = [ShadowNativeHardwareRenderer::class])
class ConnectionProofTest : ComputersFixture() {
    private var dark by mutableStateOf(false)
    private var scale by mutableFloatStateOf(1f)

    private fun show(content: @Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalDensity provides Density(1f, scale)) {
                    WhalesharkTheme(dark) {
                        Surface(Modifier.fillMaxSize().testTag("proof")) { content() }
                    }
                }
            }
        }
    }

    private fun capture(page: String) {
        val out = File("build/connection-proof").apply { mkdirs() }
        for (night in listOf(false, true)) for (large in listOf(false, true)) {
            compose.runOnIdle {
                dark = night
                scale = if (large) 1.6f else 1f
            }
            compose.waitForIdle()
            val bitmap = tag("proof").captureToImage().asAndroidBitmap()
            val name = "$page-${if (night) "dark" else "light"}${if (large) "-large" else ""}"
            out.resolve("$name.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        }
    }

    @Test
    fun firstComputer() {
        val current = shell
        compose.runOnIdle { app.start.reopen() }
        show { WindowLayers { ShellScreen(current) } }
        awaitTag("start-add")
        capture("start")
        tap("start-add")
        awaitTag("host0")
        capture("manual")
    }

    @Test
    fun choice() {
        show { AddConnection({}, {}) }
        capture("choice")
    }

    @Test
    fun guide() {
        show { Guide(GuidePage.PHONE.file, {}, {}) }
        val text = hasText("The phone app does the same work", substring = true)
        compose.waitUntil(10000) { compose.onAllNodes(text).fetchSemanticsNodes().isNotEmpty() }
        capture("guide")
    }

    @Test
    fun menu() {
        val sources =
            listOf("mars", "earth", "studio").map {
                val state = if (it == "mars") MachineState.Idle else connected
                HomeSource(it, it, MachineIcon.LAPTOP, state, snapshot())
            }
        show { Column { SideMenu(sources, emptyList(), SideMenuActions({}, {}, {})) } }
        capture("menu")
    }

    @Test
    fun connections() = runTest {
        computers(
            "earth" to emptyList(),
            "mars" to emptyList(),
            "studio" to emptyList(),
            off = setOf("mars"),
        )
        val current = shell
        show { WindowLayers { ShellScreen(current) } }
        settle()
        press("side-sheet-open")
        press("menu-connections")
        tag("open-mars").assertIsDisplayed()
        capture("connections")
    }

    @Test
    fun checking() {
        val key =
            HostKeyQuestion(
                "a",
                "mars",
                Address("mars.local", 22),
                "ssh-ed25519",
                "SHA256:1234567890abcdefghijABCDEFGHIJ1234567890abc",
            )
        show { FirstConnection(key) }
        tap("trust-check")
        capture("check")
    }

    @Test
    fun ready() = runTest {
        lateinit var gate: CompletableDeferred<Unit>
        val setting = FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("full-access"))
        computers("office" to listOf(setting)) {
            agents = setupAgents("ready", unattended = true)
            gate = hold("agents.list")
        }
        val all = checkNotNull(shell.machines.value)
        show { ComputerReady(all.single(), all, null, {}, {}) }
        settle()
        capture("loading")
        gate.complete(Unit)
        settle()
        tag("ready-agent-future7").assertExists()
        capture("ready")
    }
}
