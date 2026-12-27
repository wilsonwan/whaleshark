package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(
    application = ScriptedApp::class,
    qualifiers = "w390dp-h760dp-notnight-xhdpi",
    shadows = [ConversationClock::class],
)
class McpPanelTest {
    @get:Rule val compose = ConversationClock.rule()

    @Test
    fun theSheetWaitsAndTheSameAppComesBackFromFullScreen() {
        var asking by mutableStateOf(false)
        val slots = McpSlots()
        var row by mutableStateOf(true)
        var loads = 0
        val question =
            McpQuestion(
                "Run reserve_table?",
                """{
  "place": "Willow Garden",
  "time": "18:30",
  "guests": 4
}""",
            ) {
                asking = false
            }
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    slots.Run(1L)
                    if (row)
                        McpSlot(
                            slots,
                            "table",
                            1L,
                            "Tables",
                            { _, _ -> },
                            {
                                loads++
                                McpAppPage(html = "Hi")
                            },
                        ) { _, _ ->
                            McpPanel("find_tables", 260, { _, _ -> }) { modifier ->
                                Action("Reserve table", "reserve", modifier, look = Look.FILLED) {
                                    asking = true
                                }
                            }
                        }
                    if (asking) slots.Ask(question)
                }
            }
        }
        compose.awaitNodes(hasTestTag("mcp-full"))
        compose.onNodeWithTag("mcp-full").performClick()
        compose.onNodeWithTag("mcp-close").assertIsDisplayed()
        compose.runOnIdle { row = false }
        compose.onNodeWithTag("mcp-close").assertIsDisplayed()
        compose.runOnIdle { row = true }
        compose.waitForIdle()
        assertEquals(1, loads)
        compose.onNodeWithTag("mcp-close").performClick()
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("reserve").performClick()
        compose.awaitNodes(hasTestTag("mcp-allow"))
        compose.mainClock.advanceTimeBy(200)
        compose.onNodeWithTag("mcp-allow").assertIsNotEnabled()
        compose.mainClock.advanceTimeBy(500)
        compose.mainClock.autoAdvance = true
        compose.onNodeWithTag("mcp-allow").assertIsEnabled()
        compose.onNodeWithTag("mcp-cancel").performClick()
        compose.onNodeWithTag("mcp-allow").assertDoesNotExist()
    }

    @Test
    fun eachAppWaitsUntilItsQuestionIsShown() {
        val slots = McpSlots()
        var first by mutableStateOf(true)
        val one = McpQuestion("First", "One") { first = false }
        val two = McpQuestion("Second", "Two") {}
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    slots.Run(1L)
                    if (first) slots.Ask(one)
                    slots.Ask(two)
                }
            }
        }
        compose.awaitNodes(hasText("One"))
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithText("Two").assertDoesNotExist()
        compose.onNodeWithTag("mcp-allow").assertIsEnabled()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("mcp-cancel").performClick()
        compose.awaitNodes(hasText("Two"))
        compose.mainClock.advanceTimeBy(200)
        compose.onNodeWithTag("mcp-allow").assertIsNotEnabled()
        compose.mainClock.advanceTimeBy(500)
        compose.mainClock.autoAdvance = true
        compose.onNodeWithTag("mcp-allow").assertIsEnabled()
    }

    @Test
    fun onlyVisibleAppsRunAndTheyReloadOnReturn() {
        val slots = McpSlots()
        val loads = mutableListOf<Int>()
        val live = mutableSetOf<Int>()
        compose.runOnUiThread {
            compose.activity.setContent {
                slots.Run(1L)
                Column(Modifier.height(240.dp).verticalScroll(rememberScrollState())) {
                    repeat(3) { index ->
                        Spacer(Modifier.height(1.dp).testTag("start-$index"))
                        McpSlot(
                            slots,
                            "$index",
                            1L,
                            "App $index",
                            { _, _ -> },
                            {
                                loads.add(index)
                                McpAppPage(html = "<p>Hi</p>")
                            },
                        ) { _, _ ->
                            DisposableEffect(index) {
                                live.add(index)
                                onDispose { live.remove(index) }
                            }
                            Inline { Spacer(Modifier.height(240.dp)) }
                        }
                        Spacer(Modifier.height(20.dp).testTag("end-$index"))
                    }
                }
            }
        }
        fun checkLive(index: Int) {
            compose.mainClock.advanceTimeBy(250)
            compose.runOnIdle { assertEquals(setOf(index), live) }
        }
        checkLive(0)
        compose.onNodeWithTag("end-2").performScrollTo()
        checkLive(2)
        compose.onNodeWithTag("start-0").performScrollTo()
        checkLive(0)
        assertEquals(listOf(0, 1, 2, 1, 0), loads)
    }

    @Test
    fun waitingAppCanReplaceTheLeastRecentlyUsedApp() {
        val slots = McpSlots()
        var size by mutableIntStateOf(80)
        val changes = mutableListOf<Pair<Float, Float>>()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    slots.Run(1L)
                    Column {
                        Spacer(Modifier.height(32.dp))
                        repeat(4) { i ->
                            McpSlot(
                                slots,
                                "$i",
                                1L,
                                "Tool $i",
                                { delta, from -> if (i == 0) changes.add(delta to from) },
                                { McpAppPage(html = "Hi") },
                            ) { _, _ ->
                                Inline { Text("App $i", Modifier.height(size.dp)) }
                            }
                        }
                    }
                }
            }
        }
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithText("App 0").performTouchInput { click() }
        compose.runOnIdle {
            changes.clear()
            size = 100
        }
        compose.waitForIdle()
        assertEquals(listOf(40f to 64f), changes)
        compose.onNodeWithText("Open").performClick()
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithText("App 3").assertExists()
        compose.onNodeWithText("App 0").assertExists()
        compose.onNodeWithText("App 1").assertDoesNotExist()
    }

    @Test
    fun reconnectReplacesTheFullScreenHost() {
        val slots = McpSlots()
        var number by mutableLongStateOf(1L)
        var row by mutableStateOf(true)
        val loads = mutableListOf<Long>()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    slots.Run(number)
                    val line = number
                    if (row)
                        key(line) {
                            McpSlot(
                                slots,
                                "table",
                                line,
                                "Tables",
                                { _, _ -> },
                                {
                                    loads.add(line)
                                    McpAppPage(html = "Hi")
                                },
                            ) { _, _ ->
                                McpPanel("Tables", 240, { _, _ -> }) { Text("Line $line", it) }
                            }
                        }
                }
            }
        }
        compose.awaitNodes(hasTestTag("mcp-full"))
        compose.onNodeWithTag("mcp-full").performClick()
        compose.onNodeWithTag("mcp-close").assertIsDisplayed()
        compose.runOnIdle { row = false }
        compose.onNodeWithTag("mcp-close").assertIsDisplayed()
        compose.runOnIdle { number++ }
        compose.onNodeWithTag("mcp-close").assertDoesNotExist()
        compose.runOnIdle { row = true }
        compose.awaitNodes(hasText("Line 2"))
        compose.runOnIdle { assertEquals(listOf(1L, 2L), loads) }
        compose.onNodeWithTag("mcp-close").assertDoesNotExist()
    }
}
