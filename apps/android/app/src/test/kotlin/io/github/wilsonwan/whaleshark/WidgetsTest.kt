package io.github.wilsonwan.whaleshark

import android.appwidget.AppWidgetManager
import android.os.Looper
import android.view.View
import android.widget.TextView
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private fun live(machine: String, id: String, needsYou: Boolean = false) =
    LiveSession(
        NoticeDestination(machine, id),
        "Title $id",
        "notes",
        machine,
        if (needsYou) "Needs you" else "Working",
        needsYou,
    )

class WidgetDataTest {
    @Test
    fun freshSessionsReplaceTheirConnectionsAndOthersAreKeptUntilRemoved() {
        val known = Known(listOf(live("a", "1"), live("b", "2")), at = 5, live = true)
        val merged =
            mergeSessions(
                known,
                mapOf("a" to listOf(live("a", "3"), live("a", "4", true))),
                setOf("a", "b"),
                9,
            )
        assertEquals(listOf("4", "3", "2"), merged.items.map { it.target.id })
        assertEquals(9, merged.at)
        assertTrue(merged.live)
        val offline = mergeSessions(merged, emptyMap(), setOf("a"), 20)
        assertEquals(listOf("4", "3"), offline.items.map { it.target.id })
        assertEquals(9, offline.at)
        assertFalse(offline.live)
        val many =
            mergeSessions(Known(), mapOf("a" to (1..40).map { live("a", "$it") }), setOf("a"), 1)
        assertEquals(MOST_WIDGET_ROWS, many.items.size)
    }

    @Test
    fun timesSayWhetherTheyAreLiveAndWhenLimitsStartOver() {
        val zone = ZoneId.systemDefault()
        fun at(day: Int, hour: Int) =
            LocalDateTime.of(2026, 12, day, hour, 0).atZone(zone).toInstant().toEpochMilli()
        val time = { ms: Long -> java.time.Instant.ofEpochMilli(ms).atZone(zone).hour.toString() }
        assertEquals("Updated 9", asOf(at(16, 9), true, at(16, 10), time))
        assertEquals("Offline · last known 15 Dec, 9", asOf(at(15, 9), false, at(16, 10), time))
        assertEquals("Resets 14", resetWords(at(16, 14), at(16, 10), time))
        assertEquals("Resets Fri 14", resetWords(at(18, 14), at(16, 10), time))
        assertEquals("Resets 30 Dec 14", resetWords(at(30, 14), at(16, 10), time))
        assertEquals("", resetWords(at(16, 9), at(16, 10), time))
        assertEquals("60%", percent(60.0))
        assertEquals("9.5%", percent(9.5))
        assertEquals("12.3%", percent(12.34))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class WidgetViewsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private fun text(view: View, id: Int) = view.findViewById<TextView>(id).text.toString()

    @Test
    fun theStoreKeepsWhatWasShownAndIgnoresADamagedFile() {
        val file = File(app.cacheDir, "widgets-store")
        val store = WidgetStore(file)
        assertEquals(WidgetState(), store.read())
        val state =
            WidgetState(
                Known(listOf(live("a", "1", true)), 7, true),
                Known(
                    listOf(
                        WidgetLimit("codex", "Codex · 5h", 12.5, 99),
                        WidgetLimit("pi", "Pi", null, null),
                    ),
                    8,
                    false,
                ),
            )
        store.write(state)
        assertEquals(state, store.read())
        file.writeText("{not json")
        assertEquals(WidgetState(), store.read())
        file.writeText("x".repeat(300 * 1024))
        assertEquals(WidgetState(), store.read())
    }

    @Test
    fun theSessionsWidgetCountsWhatRunsAndSaysWhenItWasRead() {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        val widgets = Widgets(app, hides = { false })
        assertFalse(widgets.limitsShown)
        assertEquals("Open Whaleshark to load this", text(manager.getViewFor(id), R.id.widget_when))
        widgets.render(WidgetState())
        assertEquals("", text(manager.getViewFor(id), R.id.widget_empty))
        widgets.write(
            WidgetState(
                Known(
                    listOf(live("a", "1"), live("a", "2", true)),
                    System.currentTimeMillis(),
                    false,
                )
            )
        )
        val view = manager.getViewFor(id)
        assertEquals("1 running · 1 needs you", text(view, R.id.widget_title))
        assertTrue(text(view, R.id.widget_when).startsWith("Offline · last known "))
    }

    @Test
    fun theLimitsWidgetTitlesItself() {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        Widgets(app)
            .write(
                WidgetState(
                    limits = Known(listOf(WidgetLimit("pi", "Pi · 5h", 40.0, null)), 1, true)
                )
            )
        val view = manager.getViewFor(id)
        assertEquals("Usage limits", text(view, R.id.widget_title))
        assertTrue(text(view, R.id.widget_when).startsWith("Updated "))
    }
}

class WidgetFeedTest : ShellFixture() {
    private val store
        get() = WidgetStore(File(app.noBackupFilesDir, "widgets"))

    @Test
    fun aWidgetPlacedAfterTheAppWasOpenShowsWhatItLastKnew() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        fun awaitStore(ready: (WidgetState) -> Boolean) =
            compose.waitUntil(10000) {
                testScheduler.runCurrent()
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
                ready(store.read())
            }
        awaitStore { it.sessions.live }
        fake.drop()
        awaitStore { !it.sessions.live }
        assertTrue(store.read().sessions.at > 0)
        assertTrue(fake.params("usage.limits").isEmpty())
    }

    @Test
    fun runningSessionsAndLimitsReachThePlacedWidgets() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        manager.createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), FakeMachine.session("s2")),
            )
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "claudecode",
                        "max",
                        fake.usage.window("five", "5h", 18_000_000, 40.0, null),
                    )
                )
            }
        }
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        val base = FakeMachine.session("s1")
        val data = base.getValue("data").jsonObject + mapOf("state" to JsonPrimitive("working"))
        fake.change(JsonObject(base + ("data" to JsonObject(data))))
        app.widgets.wanted()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            store.read().let { it.sessions.live && it.limits.items.isNotEmpty() }
        }
        val state = store.read()
        assertEquals(listOf(NoticeDestination("m", "s1")), state.sessions.items.map { it.target })
        assertEquals(
            listOf(WidgetLimit("claudecode", "Claude Code · 5h", 60.0, null)),
            state.limits.items,
        )
    }
}
