package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Assert.*
import org.junit.Test

class HomePaneTest : ShellFixture() {
    private val sources = mutableStateOf(emptyList<HomeSource>())
    private val filter = mutableStateOf(HomeFilter())
    private val events = mutableListOf<String>()
    private var now = 60000L

    private val project = "project" to EntityData.Project("app", "path", null)

    private fun source(
        id: String,
        vararg entities: Pair<String, EntityData>,
        state: MachineState = connected,
    ) =
        HomeSource(
            id,
            id,
            MachineIcon.LAPTOP,
            state,
            snapshot(*entities),
            trouble = trouble(id, state),
        )

    private fun show(vararg all: HomeSource) {
        sources.value = all.toList()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    val sheet = rememberSideSheet()
                    HomePane(
                        Frame(Place.SESSIONS, null, sheet, false) {},
                        sources.value,
                        filter.value,
                        rememberHomeView(),
                        null,
                        HomeActions(
                            { connection, session -> events += "open $connection $session" },
                            { filter.value = it },
                            { events += "archives $it" },
                            { events += "add $it" },
                            Starter(Draft(), null, false, { events += "start $it" }) {},
                        ),
                        currentTime = { now },
                    )
                }
            }
        }
    }

    private fun shown() =
        compose
            .onAllNodes(hasAnyAncestor(hasTestTag("sessions")) and hasClickAction())
            .fetchSemanticsNodes()
            .sortedBy { it.positionInRoot.y }
            .mapNotNull { it.config.getOrNull(SemanticsProperties.TestTag) }
            .filter { it.startsWith("session-") }

    @Test
    fun oneListHoldsEveryConnectionAndNamesThemOnlyWhenThereAreSeveral() {
        val here = source("studio", project, "s" to session(SessionState.DONE, 10, title = "Old"))
        show(here)
        val one = compose.onNodeWithContentDescription("\u2068Old\u2069, app, agent, Done")
        one.assertIsDisplayed()
        compose.onNodeWithText("studio", useUnmergedTree = true).assertDoesNotExist()
        sources.value =
            listOf(here, source("attic", project, "s" to session(SessionState.WORKING, 20)))
        one.assertDoesNotExist()
        compose
            .onNodeWithContentDescription("\u2068New session\u2069, app, agent, Working, on attic")
            .performClick()
        compose
            .onNodeWithContentDescription("\u2068Old\u2069, app, agent, Done, on studio")
            .performClick()
        assertEquals(listOf("open attic s", "open studio s"), events)
        assertControls()
    }

    @Test
    fun aConnectionInTroubleKeepsItsSessions() {
        val away = MachineState.Reconnecting(0, "offline")
        val row = "s" to session(SessionState.WORKING, 10, title = "Last")
        show(source("studio", project), source("attic", project, row, state = away))
        compose
            .onNodeWithContentDescription(
                "\u2068Last\u2069, app, agent, Working, on attic, not up to date"
            )
            .assertIsDisplayed()
        compose.onNodeWithText("Was: Working", useUnmergedTree = true).assertExists()
    }

    @Test
    fun needsYouCountsTheVisibleRowsAndKeepsStaleRequestsDistinct() {
        val here =
            source(
                "studio",
                project,
                "s" to session(SessionState.NEEDS_YOU, 10, "question", "Publish"),
            )
        val away =
            source(
                "attic",
                project,
                "s" to session(SessionState.NEEDS_YOU, 20, "approval", "Deploy"),
                state = MachineState.Idle,
            )
        show(here, away)
        val count = compose.onNodeWithTag("waiting-count", useUnmergedTree = true)
        count.assertTextEquals("2")
        compose.onNodeWithText("Question", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Was: Approval", useUnmergedTree = true).assertIsDisplayed()
        tap("search")
        tag("session-search").performTextInput("publish")
        count.assertTextEquals("1")
        tag("session-search").performTextReplacement("missing")
        count.assertDoesNotExist()
    }

    @Test
    fun theSearchLooksAtEveryConnectionAndSaysWhenNothingMatches() {
        show(
            source(
                "studio",
                project,
                "a" to session(SessionState.DONE, 30, title = "Retry uploads"),
                "b" to session(SessionState.NEEDS_YOU, 20, title = "Release notes"),
            ),
            source("attic", project, "c" to session(SessionState.DONE, 10, title = "Upload icons")),
        )
        tap("search")
        tag("session-search").assertIsFocused().performTextInput("upload")
        assertEquals(listOf("session-a", "session-c"), shown())
        compose.onNodeWithText("Needs you").assertDoesNotExist()
        tag("session-search").performTextReplacement("garden")
        assertEquals(emptyList<String>(), shown())
        compose
            .onNodeWithText("No session title has “garden” in it", substring = true)
            .assertIsDisplayed()
        tap("session-search-close")
        tag("session-search").assertDoesNotExist()
        assertEquals(listOf("session-b", "session-a", "session-c"), shown())
    }

    @Test
    fun filtersAreChipsThatCanBeRemoved() {
        show(
            source(
                "studio",
                project,
                "other" to EntityData.Project("site", "path", null),
                "a" to session(SessionState.DONE, 30),
                "b" to session(SessionState.NEEDS_YOU, 20).copy(project = "other"),
            ),
            source("attic", project, "c" to session(SessionState.NEEDS_YOU, 10)),
        )
        assertEquals(listOf("session-b", "session-c", "session-a"), shown())
        compose.onNodeWithText("Needs you").assertIsDisplayed()
        compose.onNodeWithText("Recent").assertIsDisplayed()
        tag("chip-connection").assertDoesNotExist()
        tap("filter")
        tap("filter-studio")
        assertEquals(listOf("session-b", "session-a"), shown())
        tap("filter")
        tag("filter-options").performScrollToNode(hasTestTag("project-other"))
        tap("project-other")
        assertEquals(listOf("session-b"), shown())
        tag("chip-project").assertContentDescriptionEquals("Remove filter: site")
        assertControls()
        tap("chip-project")
        assertEquals(listOf("session-b", "session-a"), shown())
        tap("chip-connection")
        assertEquals(listOf("session-b", "session-c", "session-a"), shown())
    }

    @Test
    fun theListFollowsTimeAndTheDirectory() {
        show(source("saved"))
        compose.onNodeWithText("Add a project on saved to start a session.").assertIsDisplayed()
        tap("first-project")
        assertEquals(listOf("add saved"), events)
        fun change(snoozed: Long?) {
            sources.value =
                listOf(
                    source(
                        "saved",
                        project,
                        "s" to session(SessionState.DONE).copy(snoozedUntil = snoozed),
                    )
                )
        }
        change(null)
        tag("session-s").assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertExists()
        now += 60000L
        compose.mainClock.advanceTimeBy(60000)
        compose.onNodeWithText("2m", useUnmergedTree = true).assertExists()
        compose.runOnIdle { change(now + 1000) }
        tag("session-s").assertDoesNotExist()
        tag("snoozed").assertTextEquals("Snoozed (1)").assertHeightIsAtLeast(48.dp).performClick()
        tag("session-s").assertIsDisplayed()
        now += 1000
        compose.mainClock.advanceTimeBy(1000)
        tag("snoozed").assertDoesNotExist()
        tag("session-s").assertIsDisplayed()
        now -= 1000
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        tag("snoozed").assertExists()
    }

    @Test
    fun aNewSessionShowsAboveAListThatWasAtItsTop() {
        fun rows(count: Int) = (1..count).map { "s$it" to session(SessionState.DONE, it.toLong()) }
        show(source("saved", project, *rows(40).toTypedArray()))
        tag("session-s40").assertIsDisplayed()
        sources.value = listOf(source("saved", project, *rows(41).toTypedArray()))
        tag("session-s41").assertIsDisplayed()
        tag("sessions").performScrollToKey("saved/s20")
        sources.value = listOf(source("saved", project, *rows(42).toTypedArray()))
        tag("session-s20").assertIsDisplayed()
        tag("session-s42").assertDoesNotExist()
    }
}
