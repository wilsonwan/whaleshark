package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class, shadows = [ConversationClock::class])
class LongStepTest {
    @get:Rule val compose = ConversationClock.rule()

    private var server = 1_000_000L

    private val command =
        ItemContent.ToolRun(
            Tool.Command("pnpm test", ToolOutput(null, false), null),
            ToolStatus.RUNNING,
            null,
        )

    private fun show(content: @Composable () -> Unit) = compose.runOnUiThread {
        compose.activity.setContent {
            WhalesharkTheme {
                CompositionLocalProvider(LocalServerNow provides { server }) { content() }
            }
        }
    }

    private fun pass(ms: Long) {
        server += ms
        compose.mainClock.advanceTimeBy(1_100)
    }

    @Test
    fun theWorkingLineShowsTheTimeOfTheStepOnceItIsLong() {
        val working = Working("Running pnpm test", server - 300_000, server)
        show { WorkingLine(working, open = null) }
        val time = compose.onNodeWithTag("worked", useUnmergedTree = true)
        time.assertTextEquals("5m 00s")
        pass(9_000)
        time.assertTextEquals("5m 09s")
        pass(1_000)
        time.assertTextEquals("10s")
        pass(714_000)
        time.assertTextEquals("12m 04s")
    }

    @Test
    fun aRunningStepShowsItsTimeOnceItIsLong() {
        val item = TimelineItem("c", 1, 1, server - 5_000, command.copy(waited = 2_000), 1)
        show { StepRecord(item) {} }
        val times = compose.onAllNodes(isTime, useUnmergedTree = true)
        times.assertCountEquals(0)
        pass(9_000)
        compose.onNodeWithText("12s", useUnmergedTree = true).assertExists()
    }

    private val isTime =
        SemanticsMatcher("is a time") { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().any {
                Regex("\\d+s").matches(it.text)
            }
        }
}
