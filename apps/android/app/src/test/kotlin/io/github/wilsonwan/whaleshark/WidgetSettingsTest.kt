package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Intent
import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

private const val PLACED = 7

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class WidgetSettingsTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val kept
        get() = WidgetChoiceStore(File(app.noBackupFilesDir, "widget-choices")).read()

    private var choice by mutableStateOf(WidgetChoice())

    private fun place(widget: Class<out AppWidgetProvider>): Int {
        val info = AppWidgetProviderInfo()
        info.provider = ComponentName(app, widget)
        shadowOf(AppWidgetManager.getInstance(app)).addBoundWidget(PLACED, info)
        return PLACED
    }

    private fun settings(widget: Int) =
        Intent(app, WidgetSettingsActivity::class.java)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)

    private fun open(id: Int) = ActivityScenario.launch<WidgetSettingsActivity>(settings(id))

    private fun awaitKept(condition: (Map<Int, WidgetChoice>) -> Boolean) =
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idle()
            condition(kept)
        }

    private fun tap(tag: String) {
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag(tag).performScrollTo().performClick()
    }

    @Test
    fun aFailedSaveRestoresTheSwitchAndAllowsAnotherTry() {
        val blocked = File(app.noBackupFilesDir, "widget-choices.new")
        assertTrue(blocked.mkdir())
        open(place(SessionsWidget::class.java)).use {
            val tag = "widget-rows-FINISHED"
            tap(tag)
            compose.waitUntil(5000) {
                shadowOf(Looper.getMainLooper()).idle()
                ShadowToast.getTextOfLatestToast() == "Could not save widget settings."
            }
            compose.onNodeWithTag(tag).assertIsOff()
            assertTrue(kept.isEmpty())
            assertTrue(blocked.delete())
            tap(tag)
            awaitKept { WidgetRows.FINISHED in it[PLACED]?.rows.orEmpty() }
            compose.onNodeWithTag(tag).assertIsOn()
        }
    }

    @Test
    fun aChoiceIsKeptForThisWidgetAtOnce() {
        val id = place(SessionsWidget::class.java)
        open(id).use {
            tap("widget-rows-FINISHED")
            awaitKept { it.isNotEmpty() }
            assertEquals(
                mapOf(
                    id to
                        WidgetChoice(
                            setOf(WidgetRows.PINNED, WidgetRows.RUNNING, WidgetRows.FINISHED)
                        )
                ),
                kept,
            )
            compose.onNodeWithTag("widget-rows-NEEDS_YOU").assertIsOff()
        }
    }

    @Test
    fun theLastComputerCanBeEnabledIfItWasLeftOut() {
        open(place(SessionsWidget::class.java)).use { scenario ->
            var computers by mutableStateOf(listOf("a" to "studio", "b" to "laptop"))
            scenario.onActivity {
                it.setContent {
                    WhalesharkTheme { SessionsWidgetPage(computers, choice, {}) { choice = it } }
                }
            }
            tap("widget-computer-b")
            compose.runOnIdle { assertEquals(setOf("b"), choice.withoutComputers) }
            tap("widget-computer-b")
            compose.runOnIdle { assertEquals(emptySet<String>(), choice.withoutComputers) }
            tap("widget-computer-b")
            compose.runOnIdle { computers = computers.drop(1) }
            compose.onNodeWithTag("widget-computer-b").assertIsOff()
            tap("widget-computer-b")
            compose.runOnIdle { assertEquals(emptySet<String>(), choice.withoutComputers) }
            compose.onNodeWithText("Computers").assertDoesNotExist()
        }
    }

    @Test
    fun anAgentLeftOutStaysInTheListAlsoWhenItReportsNothing() {
        open(place(LimitsWidget::class.java)).use { scenario ->
            var agents by mutableStateOf(listOf("codex", "codex"))
            scenario.onActivity {
                it.setContent {
                    WhalesharkTheme { UsageWidgetPage(agents, choice, {}) { choice = it } }
                }
            }
            tap("widget-agent-codex")
            compose.runOnIdle {
                assertEquals(setOf("codex"), choice.withoutAgents)
                agents = emptyList()
            }
            compose.onNodeWithTag("widget-agent-codex").assertIsOff()
        }
    }

    @Test
    fun aPlacedWidgetStaysWithoutAnyChoiceAndAnUnknownOneIsLeftAlone() {
        val id = place(SessionsWidget::class.java)
        fun created(widget: Int) =
            Robolectric.buildActivity(WidgetSettingsActivity::class.java, settings(widget))
                .create()
                .get()
        val unknown = created(PLACED + 1)
        assertTrue(unknown.isFinishing)
        assertEquals(Activity.RESULT_CANCELED, shadowOf(unknown).resultCode)
        val placed = created(id)
        assertFalse(placed.isFinishing)
        assertEquals(Activity.RESULT_OK, shadowOf(placed).resultCode)
        assertEquals(
            id,
            shadowOf(placed).resultIntent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0),
        )
    }
}
