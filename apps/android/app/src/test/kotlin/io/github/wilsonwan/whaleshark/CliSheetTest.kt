package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.protocol.CliConversation
import io.github.wilsonwan.whaleshark.protocol.CliListing
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class CliSheetTest : ShellFixture() {
    @Test
    fun availableWithoutAProject() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        fake.features += "cli-conversations"
        fake.answers("sessions.cli") {
            buildJsonObject {
                put("missing", false)
                putJsonArray("conversations") {}
            }
        }
        openList(fake, empty = true)
        tap("new-session")
        tap("continue-cli")
        flush()
        compose.onNodeWithText("No conversations found.").assertExists()
    }

    private val first = "00000000-0000-4000-8000-000000000001"
    private val second = "00000000-0000-4000-8000-000000000002"
    private val take = "sessions.continueCli"

    private fun entryId(index: Int) = java.util.UUID(0x4000, Long.MIN_VALUE + index + 3).toString()

    private suspend fun TestScope.start(
        active: Boolean = false,
        extra: Int = 0,
        empty: Boolean = false,
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                if (empty) emptyList()
                else
                    listOf(
                        FakeMachine.project(name = "Garden", path = "/home/sky/garden"),
                        FakeMachine.session("s1"),
                    ),
            )
        fake.features += "cli-conversations"
        fake.answers("sessions.cli") {
            buildJsonObject {
                put("home", "/home/sky")
                put("missing", false)
                putJsonArray("conversations") {
                    fun row(
                        id: String,
                        title: String,
                        name: String,
                        folder: String,
                        minutes: Long,
                    ) = addJsonObject {
                        put("id", id)
                        put("title", title)
                        put("agent", "fake")
                        put("name", name)
                        put("folder", folder)
                        put("updated", System.currentTimeMillis() - minutes * 60000)
                        put("active", active)
                    }
                    row(first, "Plan the spring planting", "Finch", "/home/sky/garden", 12)
                    row(second, "Sort the field notes", "Wren", "/home/sky", 145)
                    repeat(extra) { i ->
                        row(
                            entryId(i),
                            "Entry $i",
                            "Wren",
                            "/home/sky",
                            146L + i,
                        )
                    }
                }
            }
        }
        fake.answers(take) { buildJsonObject { put("session", "s1") } }
        openList(fake, empty)
        if (!empty) tap("new-session")
        flush()
        return fake
    }

    private fun TestScope.showList() {
        tap("continue-cli")
        flush()
    }

    @Test
    fun oldServerHasNoAction() = runTest {
        val fake = openList()
        tap("new-session")
        tag("start-composer").assertExists()
        tag("continue-cli").assertDoesNotExist()
        assertTrue(fake.params("sessions.cli").isEmpty())
        fake.drop()
        fake.features += "cli-conversations"
        fake.connect()
        flush()
        tag("continue-cli").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun wideComposerKeepsRetryWithoutProjects() = runTest {
        val fake = start(empty = true)
        showList()
        val held = fake.hold(take)
        tap("cli-$first")
        flush()
        fake.drop()
        flush()
        tag("cli-retry").assertIsNotEnabled()
        fake.connect()
        flush()
        tag("cli-retry").assertIsEnabled()
        tap("cli-retry")
        flush()
        fake.change(FakeMachine.project())
        fake.change(FakeMachine.session("s1"))
        flush()
        held.complete(Unit)
        loaded("conversation")
        assertEquals(List(2) { buildJsonObject { put("id", first) } }, fake.params(take))
    }

    @Test
    fun disconnectBeforeTapKeepsBothListingAndSelectionRetryable() = runTest {
        val fake = start()
        val picker = CliPicker(checkNotNull(shell.machines.value!!.single().sessions), null)
        fake.drop()
        picker.request()
        fake.connect()
        flush()
        assertNotNull(picker.failure)
        assertTrue(picker.canRetry)
        picker.retry()
        flush()
        val row = checkNotNull(picker.listing).conversations.first()
        fake.drop()
        picker.request(CliSelection(row))
        fake.connect()
        flush()
        assertNotNull(picker.failure)
        assertTrue(picker.canRetry)
        assertTrue(fake.params(take).isEmpty())
        picker.retry()
        flush()
        assertEquals("s1", picker.destination)
        assertEquals(JsonPrimitive(first), fake.params(take).single()["id"])
    }

    @Test
    fun longFolderScrollsOutOfTheWayInLandscape() = runTest {
        val fake = start()
        fake.change(FakeMachine.project(path = "/home/sky" + "/garden".repeat(80)))
        flush()
        showList()
        RuntimeEnvironment.setQualifiers("w840dp-h320dp-land")
        compose.activityRule.scenario.recreate()
        flush()
        tag("cli-search").performTextReplacement("Finch")
        flush()
        tag("cli-only").assert(hasAnyAncestor(hasScrollToIndexAction()))
        compose
            .onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog()))
            .performScrollToKey(first)
        tag("cli-$first").assertIsDisplayed()
    }

    @Test
    fun filteredListKeepsItsPositionAcrossRotation() = runTest {
        start(extra = 2000)
        showList()
        tag("cli-search").performTextReplacement("entry 1")
        flush()
        compose.onNodeWithText("Entry 1999").assertDoesNotExist()
        compose
            .onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog()))
            .performScrollToKey(entryId(1001))
        compose.onNodeWithText("Entry 1001").assertIsDisplayed()
        RuntimeEnvironment.setQualifiers("w840dp-h400dp-land")
        compose.activityRule.scenario.recreate()
        flush()
        compose.onNodeWithText("Entry 1001").assertIsDisplayed()
        tag("cli-search").performTextReplacement("entry 1999")
        flush()
        compose.onNodeWithText("Entry 1999").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w400dp-h840dp")
    fun searchAndFolderSurviveRotation() = runTest {
        val fake = start()
        showList()
        tag("cli-$first")
            .assertHasClickAction()
            .assert(hasText("Plan the spring planting"))
            .assert(hasText("Finch · ~/garden"))
        assertEquals(
            "Continue conversation",
            tag("cli-$first").fetchSemanticsNode().config[SemanticsActions.OnClick].label,
        )
        tag("cli-$second").assert(hasText("Wren · ~"))
        assertTrue(
            tag("cli-$first").getBoundsInRoot().top < tag("cli-$second").getBoundsInRoot().top
        )
        tag("cli-search").performTextReplacement("WREN")
        flush()
        tag("cli-$first").assertDoesNotExist()
        tap("cli-only")
        flush()
        compose.onNodeWithText("No matches.").assertExists()
        RuntimeEnvironment.setQualifiers("w840dp-h400dp-land")
        compose.activityRule.scenario.recreate()
        flush()
        tag("cli-search").assertTextContains("WREN")
        tag("cli-only").assertIsOn()
        tag("cli-search").performTextReplacement("~/garden")
        flush()
        tag("cli-$first").assertExists()
        tag("cli-$second").assertDoesNotExist()
        assertEquals(1, fake.params("sessions.cli").size)
    }

    @Test
    fun warningThenTrustKeepsConfirmation() = runTest {
        val fake = start(active = true)
        showList()
        fake.failNext(take, "conflict", "Still open.")
        tap("cli-$second")
        flush()
        tap("cli-back")
        assertEquals(buildJsonObject { put("id", second) }, fake.params(take).single())
        fake.failNext(take, "conflict", "Still open.")
        tap("cli-$second")
        flush()
        fake.failNext(take, "trust_required", "Choose trust.")
        tap("cli-confirm")
        flush()
        assertEquals(JsonPrimitive("/home/sky"), fake.params("projects.add").single()["path"])
        tap("trust-new")
        flush()
        loaded("conversation")
        assertEquals(4, fake.params(take).size)
        for (params in fake.params(take).drop(2)) {
            assertEquals(JsonPrimitive(true), params["confirmed"])
            assertEquals(JsonPrimitive(second), params["id"])
        }
    }

    @Test
    fun closedSinceListingOpensWithoutWarning() = runTest {
        val fake = start(active = true)
        showList()
        tap("cli-$first")
        flush()
        assertEquals(buildJsonObject { put("id", first) }, fake.params(take).single())
        loaded("conversation")
    }

    @Test
    fun lockedConversationCanBeRetriedWithoutAnotherWarning() = runTest {
        val fake = start(extra = 100)
        val id = entryId(80)
        showList()
        val held = "Another program has this conversation open. Close it there and try again."
        fake.failNext(take, "conflict", held)
        compose
            .onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog()))
            .performScrollToKey(id)
        tap("cli-$id")
        flush()
        compose.onNodeWithText(held).assertIsDisplayed()
        tag("cli-retry").assertIsDisplayed()
        tag("cli-confirm").assertDoesNotExist()
        tap("cli-retry")
        flush()
        loaded("conversation")
        assertEquals(JsonPrimitive(id), fake.params(take).last()["id"])
        assertEquals(JsonPrimitive(true), fake.params(take).last()["confirmed"])
    }

    @Test
    fun reconnectAfterTrustWaitsForRetry() = runTest {
        val fake = start(active = true)
        showList()
        fake.failNext(take, "conflict", "Still open.")
        tap("cli-$first")
        flush()
        fake.failNext(take, "trust_required", "Choose trust.")
        tap("cli-confirm")
        flush()
        val held = fake.hold("projects.setTrust")
        fake.holdDirectory = true
        tap("trust-new")
        flush()
        assertEquals(1, fake.params("projects.setTrust").size)
        fake.drop()
        flush()
        fake.holdDirectory = false
        fake.connect()
        flush()
        assertEquals(2, fake.params(take).size)
        tap("cli-retry")
        flush()
        held.complete(Unit)
        loaded("conversation")
        assertEquals(3, fake.params(take).size)
        assertEquals(fake.params(take)[1], fake.params(take).last())
    }

    @Test
    fun disconnectBeforeSendingKeepsTheConfirmedChoice() = runTest {
        for (unsent in listOf(take, "projects.add")) {
            val fake = FakeMachine(backgroundScope)
            fake.features += "cli-conversations"
            fake.connect()
            fake.answers(take) { buildJsonObject { put("session", "s") } }
            if (unsent == "projects.add") fake.failNext(take, "trust_required", "Choose trust.")
            val link =
                object : MachineLink by fake {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        if (method == unsent && fake.state.value === initial) {
                            fake.drop()
                            throw NotConnectedException()
                        }
                        return fake.callOn(connection, method, params)
                    }

                    val initial = fake.state.value
                }
            val machine =
                MachineSessions(
                    link,
                    "office",
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                )
            val picker = CliPicker(machine, null)
            val row = CliConversation(first, "fake", "Finch", "/garden", "Spring", 1, true)
            picker.listing = CliListing(listOf(row), null, false)
            picker.request(CliSelection(row, true))
            testScheduler.runCurrent()
            fake.connect()
            testScheduler.runCurrent()
            assertTrue(unsent, picker.canRetry)
            picker.retry()
            testScheduler.runCurrent()
            assertEquals("s", picker.destination)
            assertEquals(JsonPrimitive(first), fake.params(take).last()["id"])
            assertEquals(JsonPrimitive(true), fake.params(take).last()["confirmed"])
        }
    }

    @Test
    fun lostFolderReplyKeepsConfirmationForRetry() = runTest {
        val fake = start(active = true)
        showList()
        fake.failNext(take, "conflict", "Still open.")
        tap("cli-$second")
        flush()
        fake.failNext(take, "trust_required", "Choose trust.")
        val held = fake.hold("projects.add")
        tap("cli-confirm")
        flush()
        assertEquals(1, fake.params("projects.add").size)
        fake.drop()
        flush()
        fake.connect()
        flush()
        assertEquals(2, fake.params(take).size)
        fake.failNext(take, "trust_required", "Choose trust.")
        tap("cli-retry")
        flush()
        held.complete(Unit)
        tap("trust-new")
        flush()
        loaded("conversation")
        assertEquals(1, fake.params("projects.add").size)
        val confirmed = buildJsonObject {
            put("id", second)
            put("confirmed", true)
        }
        assertEquals(List(3) { confirmed }, fake.params(take).drop(1))
    }

    @Test
    fun retryListingThenLateWarningAndGone() = runTest {
        val fake = start()
        val held = fake.hold("sessions.cli")
        fake.failNext("sessions.cli", "failed", "Could not read the list.")
        showList()
        compose.onNodeWithText("Looking for conversations…").assertExists()
        held.complete(Unit)
        flush()
        tap("cli-retry")
        flush()
        fake.failNext(take, "conflict", "Still open.")
        tap("cli-$first")
        flush()
        fake.failNext(take, "not_found", "This conversation is gone.")
        tap("cli-confirm")
        flush()
        compose.onNodeWithText("This conversation is gone.").assertExists()
        tag("cli-$first").assertDoesNotExist()
        tag("cli-$second").assertExists()
    }

    @Test
    fun lostReplyRetriesOnlyOnRequestWithTheSameId() = runTest {
        val fake = start()
        showList()
        val held = fake.hold(take)
        tap("cli-$first")
        flush()
        tag("cli-$first").assertIsNotEnabled()
        compose.activityRule.scenario.recreate()
        flush()
        tag("cli-$first").assertIsNotEnabled()
        fake.drop()
        flush()
        compose.onNodeWithText("Connection lost.", substring = true).assertExists()
        fake.connect()
        flush()
        assertEquals(1, fake.params(take).size)
        tap("cli-retry")
        flush()
        held.complete(Unit)
        loaded("conversation")
        assertEquals(List(2) { buildJsonObject { put("id", first) } }, fake.params(take))
    }

    @Test
    fun dismissDropsTheLateSession() = runTest {
        val fake = start()
        showList()
        val held = fake.hold(take)
        tap("cli-$first")
        flush()
        dismissSheet("Continue from the command line")
        held.complete(Unit)
        flush()
        tag("start-composer").assertExists()
        tag("conversation").assertDoesNotExist()
    }
}
