package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.connection.WayKind
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ConnectionWaysTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val home = Address("192.168.1.20", 22)
    private val tailnet = Address("100.80.1.2", 2222)
    private val named = Address("workbench.example", 22)
    private val entry = MachineEntry("m", "Workbench", "sam", listOf(home, named))
    private val learned = Way(tailnet, WayKind.Tailscale, isLearned = true)

    private fun connected(throughHub: Boolean = false) =
        MachineState.Connected(
            AppInfo("whaleshark-server", "3.2.1"),
            features = emptyList(),
            changedHostKeys = emptyList(),
            throughHub = throughHub,
        )

    private fun show(ways: List<Way>, state: MachineState?, used: Address?) {
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme { Column { ConnectionWays(entry.user, ways, state, used) } }
            }
        }
        compose.waitForIdle()
    }

    private fun rows() = compose.onAllNodesWithTag("way")

    @Test
    fun eachWayHasARowAndTheOneInUseSaysSo() {
        show(waysTo(entry, listOf(learned)), connected(), tailnet)
        rows().assertCountEquals(3)
        rows()[0].assertTextEquals("sam@192.168.1.20:22", "Local network")
        rows()[1].assertTextEquals("sam@workbench.example:22")
        rows()[2].assertTextEquals("sam@100.80.1.2:2222", "Tailscale", "In use")

        show(waysTo(entry, listOf(learned)), MachineState.Idle, tailnet)
        compose.onNodeWithText("In use", substring = true).assertDoesNotExist()
    }

    @Test
    fun theHubHasARowOnlyWhileItIsInUse() {
        show(listOf(Way(home, WayKind.Local)), connected(throughHub = true), home)
        rows().assertCountEquals(2)
        rows()[0].assertTextEquals("sam@192.168.1.20:22", "Local network")
        rows()[1].assertTextEquals("Hub", "In use")
    }

    @Test
    fun oneAddressStaysAsItWas() {
        show(listOf(Way(home, WayKind.Local)), connected(), home)
        rows().assertCountEquals(0)
        compose.onNodeWithText("sam@192.168.1.20:22").assertExists()
    }
}
