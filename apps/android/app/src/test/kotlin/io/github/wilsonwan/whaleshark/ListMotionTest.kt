@file:OptIn(InternalComposeTracingApi::class)

package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

private const val COUNT = 300

class ListMotionTest : ShellFixture() {
    private val composed = mutableMapOf<String, Int>()

    @After
    fun stop() {
        Composer.setTracer(null)
    }

    private fun trace() =
        Composer.setTracer(
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    val name = info.substringBefore(' ').substringAfterLast('.')
                    if (info.startsWith("io.github.wilsonwan")) composed.merge(name, 1, Int::plus)
                }

                override fun traceEventEnd() = Unit
            }
        )

    private fun show() {
        val sessions =
            (1..COUNT).map { "s$it" to session(SessionState.DONE, it.toLong(), title = "Row $it") }
        val source =
            HomeSource(
                "m",
                "office",
                MachineIcon.LAPTOP,
                connected as MachineState,
                snapshot(
                    "project" to EntityData.Project("app", "path", null),
                    *sessions.toTypedArray(),
                ),
            )
        val refresh = mutableStateOf(false)
        val activity = compose.activity
        trace()
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    HomePane(
                        Frame(Place.SESSIONS, null, rememberSideSheet(), false) {},
                        listOf(source),
                        HomeFilter(),
                        rememberHomeView(),
                        null,
                        HomeActions(
                            { _, _, _ -> },
                            rowMenu(listOf(source), 60000L) { _, _, _ -> },
                            {},
                            {},
                            {},
                            null,
                            refresh = Refresh(refresh.value) { refresh.value = true },
                        ),
                        currentTime = { 60000L },
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    /** Moves the finger by [step] on each of [frames] frames. */
    private fun drag(step: Float, frames: Int) {
        val list = tag("sessions")
        list.performTouchInput { down(center) }
        composed.clear()
        repeat(frames) {
            list.performTouchInput { moveBy(Offset(0f, step.dp.toPx())) }
            compose.mainClock.advanceTimeByFrame()
        }
    }

    private fun assertOnlyNewRows(most: Int) {
        val rows = composed["SessionItem"] ?: 0
        assertTrue("$composed", rows <= most)
        for (part in
            listOf(
                "HomePane",
                "TabPage",
                "PageGround",
                "Header",
                "PullArea",
                "SearchChips",
            )) assertNull(
            "$part in $composed",
            composed[part],
        )
    }

    @Test
    fun scrollingComposesOnlyRowsThatComeIn() {
        show()
        assertTrue("$composed", composed.getValue("SessionItem") in 1..30)
        drag(-3f, 15)
        assertOnlyNewRows(3)
        tag("sessions").performTouchInput { up() }
        drag(-12f, 40)
        assertOnlyNewRows(12)
    }

    @Test
    fun aPullComposesNoRow() {
        show()
        drag(5f, 20)
        compose.onNodeWithTag("refresh-ring").assertExists()
        assertOnlyNewRows(0)
        tag("sessions").performTouchInput { up() }
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithTag("refresh-ring").assertContentDescriptionEquals("Refreshing")
    }
}
