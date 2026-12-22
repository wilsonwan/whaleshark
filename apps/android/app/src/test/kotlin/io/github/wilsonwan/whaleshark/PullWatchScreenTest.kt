package io.github.wilsonwan.whaleshark

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PullWatchScreenTest : ShellFixture() {
    private val get = "pullRequests.get"
    private val watch = "pullRequests.watch"

    private fun keyboard() {
        compose.runOnIdle { compose.activity.window.decorView.requestFocusFromTouch() }
    }

    private fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    @Test
    fun bothMenuEntrancesStoredRepositoryAndFocus() = runTest {
        val fake = openList()
        val reading = fake.forge.example(get)
        val stored =
            reading.getValue("repository").jsonObject.changed { put("owner", "raw\u202Ename") }
        fake.forge.enqueue(
            get,
            reading.changed {
                put("linkedRepository", stored)
                put("watch", JsonNull)
            },
        )
        fake.change(linkedRow("s1"))
        settle()
        tag("session-s1").assert(hasContentDescription(", #42", substring = true))
        assertTrue(fake.params(get).isEmpty())
        val gate = fake.hold(get)
        tag("session-s1").performTouchInput { longClick() }
        settle()
        tag("menu-watch").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        compose.onNodeWithText("rawhidden character U+202Ename/widget").assertExists()
        tag("menu-watch").assertIsOff().assertIsEnabled().performClick()
        settle()
        val call = fake.params(watch).single()
        assertEquals(stored, call["repository"])
        assertEquals(JsonPrimitive("s1"), call["session"])
        assertEquals(JsonPrimitive(42), call["number"])
        assertEquals(JsonPrimitive(true), call["on"])
        tag("menu-watch").assertIsOn()
        keyboard()
        tap("cancel-row")
        tag("session-s1").assertIsFocused()
        fake.change(linkedRow("s1", watch = fake.forge.example(watch).getValue("watch")))
        testScheduler.advanceTimeBy(351)
        settle()
        tag("session-s1").assert(hasContentDescription("#42, watched", substring = true))
        more("s1")
        settle()
        tag("menu-watch").assertIsOn().performClick()
        settle()
        assertEquals(JsonPrimitive(false), fake.params(watch).last()["on"])
        tap("cancel-row")
        tag("session-s1").assertIsFocused()
        assertEquals(2, fake.params(get).size)
    }

    @Test
    fun eligibilityReadFailuresStaleReadAndOffline() = runTest {
        val fake = openList()
        for (row in
            listOf(
                linkedRow("s1", watch = null),
                linkedRow("s1", state = "closed"),
                linkedRow("s1", state = "merged"),
                linkedRow("s1", number = 2147483648L),
            )) {
            fake.change(row)
            settle()
            more("s1")
            tag("menu-watch").assertDoesNotExist()
            tap("cancel-row")
        }
        assertTrue(fake.params(get).isEmpty())
        fake.change(linkedRow("s1", watch = fake.forge.example(watch, 3).getValue("watch")))
        settle()
        tag("session-s1").assert(hasContentDescription("#42, watch paused", substring = true))
        fake.failNext(get, "unknown_method", "Old server.")
        more("s1")
        settle()
        tag("menu-watch").assertIsOn().assertIsNotEnabled()
        compose.onNodeWithText("Old server. Update the server.").assertExists()
        tap("cancel-row")
        val held = fake.hold(get)
        more("s1")
        settle()
        fake.change(linkedRow("s1", number = 43))
        settle()
        held.complete(Unit)
        settle()
        tag("menu-watch").assertContentDescriptionEquals("Watch PR #43").assertIsNotEnabled()
        tap("cancel-row")
        fake.drop()
        settle()
        more("s1")
        tag("menu-watch").assertIsNotEnabled()
        compose.onNodeWithText("Not connected to office.").assertExists()
        assertTrue(fake.params(watch).isEmpty())
    }

    @Test
    fun conflictRefreshesOnlyTheMenuReadingAndKeepsTheRefusal() = runTest {
        val fake = openList()
        fake.change(linkedRow("s1"))
        settle()
        more("s1")
        settle()
        fake.failNext(watch, "forge_conflict", "Changed.")
        tap("menu-watch")
        settle()
        settle()
        compose.onNodeWithText("Could not change watching for #42. Changed.").assertExists()
        assertEquals(2, fake.params(get).size)
        assertEquals(1, fake.params(watch).size)
        tap("cancel-row")
        compose.onNodeWithText("Could not change watching for #42. Changed.").assertExists()
        tap("dismiss-watch")
        compose.onNodeWithText("Could not change watching for #42. Changed.").assertDoesNotExist()
    }

    private suspend fun TestScope.detail(
        ids: List<String>,
        rows: List<JsonObject>,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + rows)
        fake.forge.linked = ids
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        openForgeProject("p")
        settle()
        tap("forge-row-42")
        settle()
        awaitTag("forge-title")
        if (ids.isNotEmpty()) tag("forge-detail").performScrollToNode(hasTestTag("forge-linked"))
        return fake
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun linkedOnlyNamesKeysRotationAndFreshState() = runTest {
        val title = "\u202E" + "🐋".repeat(200)
        val fake =
            detail(
                listOf("s", "b", "gone", "archived", "old", "wrong"),
                listOf(
                    linkedRow(title = title),
                    linkedRow("b"),
                    linkedRow("same-number"),
                    linkedRow("old", watch = null),
                    linkedRow("wrong", number = 43),
                    linkedRow("archived").sessionData { put("archivedAt", 1) },
                ),
            )
        settle()
        tag("watch-s")
            .assertContentDescriptionEquals(
                "Watch PR #42 for hidden character U+202E" + "🐋".repeat(199)
            )
        for (id in listOf("same-number", "gone", "archived", "wrong", "old")) tag("watch-$id")
            .assertDoesNotExist()
        assertTrue(fake.params("sessions.get").isNotEmpty())
        val gate = fake.hold(watch)
        keyboard()
        val control = tag("watch-b")
        control
            .assertContentDescriptionEquals("Watch PR #42 for New session")
            .performScrollTo()
            .performSemanticsAction(SemanticsActions.RequestFocus)
        control.assertIsFocused().performKeyInput {
            keyDown(Key.Spacebar)
            advanceEventTime(800)
            keyUp(Key.Spacebar)
        }
        settle()
        control.assertIsNotEnabled()
        tag("watch-s").assertIsEnabled()
        compose.activityRule.scenario.recreate()
        settle()
        awaitTag("watch-b")
        tag("watch-b").assertIsNotEnabled()
        val sent = fake.params(watch).single()
        assertEquals(JsonPrimitive("b"), sent["session"])
        assertEquals(fake.forge.example("pullRequest")["repository"], sent["repository"])
        fake.change(linkedRow("b", watch = fake.forge.example(watch, 3).getValue("watch")))
        gate.complete(Unit)
        settle()
        tag("watch-b")
            .assertIsOn()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Paused: gh is not signed in on office.",
                )
            )
        fake.change(
            linkedRow("b", state = "merged", watch = fake.forge.example(watch, 6).getValue("watch"))
        )
        settle()
        tag("watch-b").assertDoesNotExist()
        compose.onNodeWithText("New session. Stopped: merged.").assertExists()
        assertEquals(1, fake.params(watch).size)
    }

    @Test
    fun anyLinkedPullCanBeWatchedNotOnlyTheMainOne() = runTest {
        val fake =
            detail(listOf("s", "b"), listOf(linkedRow(number = 7), linkedRow("b", number = 7))) {
                val place =
                    forge.example("pullRequest").getValue("repository").jsonObject.changed {
                        put("host", "github.com")
                    }
                val main = ScriptedLinks.pull(7, repository = place)
                sessionLinks(
                    ScriptedLinks(listOf(main, ScriptedLinks.pull(42, repository = place)))
                )
                sessionLinks(ScriptedLinks(listOf(main)), "b")
            }
        settle()
        tag("watch-b").assertDoesNotExist()
        tag("watch-s").assertIsOff().assertIsEnabled().performClick()
        settle()
        assertEquals(JsonPrimitive(42), fake.params(watch).single()["number"])
        tag("watch-s").assertIsOn()
        fake.failNext(watch, "forge_conflict", "Changed.")
        tag("watch-s").performClick()
        settle()
        compose.onNodeWithText("Could not change watching for #42. Changed.").assertExists()
        tag("watch-s").assertIsOn()
    }

    @Test
    fun rotationKeepsSuccessfulReplyWithoutDirectoryEvent() = runTest {
        val fake = detail(listOf("s"), listOf(linkedRow()))
        val gate = fake.hold(watch)
        tap("watch-s")
        settle()
        compose.activityRule.scenario.recreate()
        settle()
        awaitTag("watch-s")
        tag("watch-s").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag("watch-s").assertIsOn()
        assertEquals(1, fake.params(watch).size)
    }

    @Test
    fun sameNumberRelinkCannotWriteToPreviousRepository() = runTest {
        val fake = detail(listOf("s"), listOf(linkedRow()))
        val reading = fake.forge.example(get)
        val other =
            reading.getValue("linkedRepository").jsonObject.changed { put("owner", "elsewhere") }
        fake.forge.enqueue(get, reading.changed { put("linkedRepository", other) })
        val gate = fake.hold(get)
        fake.change(linkedRow())
        settle()
        tag("watch-s").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag("watch-s").assertIsNotEnabled()
        assertEquals(1, fake.params(get).size)
        assertTrue(fake.params(watch).isEmpty())
        fake.change(linkedRow(title = "Back"))
        settle()
        tag("watch-s").assertIsEnabled().performClick()
        settle()
        assertEquals(reading["linkedRepository"], fake.params(watch).single()["repository"])
    }

    @Test
    fun menuRestartsAfterProjectRename() = runTest {
        val fake = openList()
        fake.change(linkedRow("s1"))
        settle()
        more("s1")
        settle()
        fake.change(FakeMachine.project(name = "Renamed"))
        settle()
        tag("menu-watch").assertIsEnabled()
        assertEquals(2, fake.params(get).size)
    }

    @Test
    fun menuRefreshesAfterRowChangeDuringConflict() = runTest {
        val fake = openList()
        fake.change(linkedRow("s1"))
        settle()
        more("s1")
        settle()
        val gate = fake.hold(watch)
        fake.failNext(watch, "forge_conflict", "Changed.")
        tap("menu-watch")
        settle()
        fake.change(linkedRow("s1", title = "Changed"))
        settle()
        assertEquals(2, fake.params(get).size)
        gate.complete(Unit)
        settle()
        settle()
        assertEquals(3, fake.params(get).size)
        compose.onNodeWithText("Could not change watching for #42. Changed.").assertExists()
    }

    @Test
    fun detailRefreshesAfterRowChangeDuringClosure() = runTest {
        val fake = detail(listOf("s"), listOf(linkedRow()))
        val gate = fake.hold(watch)
        fake.failNext(watch, "pull_request_closed", "Closed.")
        tap("watch-s")
        settle()
        fake.change(linkedRow(title = "Changed"))
        settle()
        gate.complete(Unit)
        settle()
        settle()
        assertEquals(2, fake.params("forge.pullRequest").size)
        compose.onNodeWithText("Could not change watching for #42. Closed.").assertExists()
    }

    @Test
    @Config(qualifiers = "en-rUS")
    fun rateLimitUsesPhoneClockSetting() = runTest {
        val time =
            java.time.LocalDate.now()
                .atTime(14, 5)
                .atZone(java.time.ZoneId.systemDefault())
                .toInstant()
                .toEpochMilli()
        val paused = buildJsonObject {
            put("state", "paused")
            put("reason", "rate-limited")
            put("until", time)
            put("wakes", 0)
        }
        val setting = android.provider.Settings.System.TIME_12_24
        val resolver = app.contentResolver
        val previous = android.provider.Settings.System.getString(resolver, setting)
        try {
            android.provider.Settings.System.putString(resolver, setting, "24")
            detail(listOf("s"), listOf(linkedRow(watch = paused)))
            fun note() =
                tag("watch-s")
                    .fetchSemanticsNode()
                    .config[SemanticsProperties.StateDescription]
                    .replace('\u202f', ' ')
            assertEquals("Paused: GitHub's rate limit is used up until 14:05.", note())
            android.provider.Settings.System.putString(resolver, setting, "12")
            compose.activityRule.scenario.recreate()
            settle()
            awaitTag("forge-detail")
            tag("forge-detail").performScrollToNode(hasTestTag("watch-s"))
            assertEquals("Paused: GitHub's rate limit is used up until 2:05 PM.", note())
        } finally {
            android.provider.Settings.System.putString(resolver, setting, previous)
        }
    }

    @Test
    fun tenLinksUnknownStateAndDoubleTap() = runTest {
        val ids = (1..10).map { "id-$it" }
        val fake = detail(ids, ids.map { linkedRow(it) })
        for (id in ids) tag("watch-$id").assertIsOff()
        tag("watch-id-1").performScrollTo().performTouchInput { doubleClick() }
        settle()
        tag("watch-id-1").assertIsOn().assertIsNotEnabled()
        assertEquals(1, fake.params(watch).size)
        val unknown = buildJsonObject {
            put("state", "new")
            put("wakes", 0)
        }
        fake.change(linkedRow("id-2", watch = unknown))
        settle()
        tag("watch-id-2")
            .assertIsOff()
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Watching is in a state this app does not know.",
                )
            )
    }
}

class PullWakeHistoryTest : ConversationFixture() {
    @Test
    fun liveAndFetchedWakeKeepHistoricalNumber() = runTest {
        fun wake(i: Int, id: String) =
            row(i).changed {
                put("automatic", "watch")
                put("automaticId", id)
            }
        val fake = open(70, { if (it == 1) wake(it, "12") else row(it) })
        await(hasText("message 70"))
        fake.publish("s", wake(71, "2147483647"))
        settle()
        await(hasContentDescription("From watching #2147483647: message 71"))
        compose.onNodeWithTag("wake-author-2147483647", useUnmergedTree = true).assertExists()
        fake.publish("s", wake(72, "x.y"))
        settle()
        await(hasContentDescription("From watching a pull request: message 72"))
        compose.onNodeWithTag("wake-author-null", useUnmergedTree = true).assertIsDisplayed()
        fake.change(linkedRow(number = 99))
        settle()
        timeline.performScrollToKey("u21")
        settle()
        timeline.performScrollToKey("u1")
        await(hasContentDescription("From watching #12: message 1"))
        compose.onNodeWithTag("wake-author-12", useUnmergedTree = true).assertExists()
        assertTrue(fake.params("timeline.fetch").isNotEmpty())
    }

    @Test
    fun historicalIdMustBeCanonical() {
        for (id in
            listOf(null, "", "0", "01", "-1", "a", "2147483648", "10000000000")) assertEquals(
            "From watching a pull request",
            ItemContent.User("text", automatic = "watch", automaticId = id).watchAuthor(),
        )
        for (kind in listOf(null, "limit-reset", "schedule", "job-ended")) assertNull(
            ItemContent.User("text", automatic = kind, automaticId = "12").watchAuthor()
        )
        assertEquals(
            "From watching #1",
            ItemContent.User("text", automatic = "watch", automaticId = "1").watchAuthor(),
        )
    }
}
