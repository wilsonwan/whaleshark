package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val RAW = "529 overloaded_error"
private const val WHY = "The agent stopped: its service is too busy right now."

private fun end(seq: Int, more: JsonObjectBuilder.() -> Unit = { put("why", WHY) }) =
    buildJsonObject {
        put("kind", "turn-end")
        put("id", "end$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", 2)
        put("outcome", "failed")
        put("error", RAW)
        more()
    }

class FailedEndTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private suspend fun TestScope.failed(
        end: JsonObject = end(2),
        prepare: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake = open(2, { if (it == 1) row(1) else end }, prepare)
        settle()
        return fake
    }

    private val reply = buildJsonObject {
        put("id", "a2")
        put("kind", "agent")
        put("seq", 2)
        put("rev", 2)
        put("author", "Agent")
        put("time", 1)
        put("model", JsonNull)
        put("streaming", false)
        put("text", "I start")
    }

    private suspend fun TestScope.limited(resetsAt: Long?, vararg offered: String): FakeMachine {
        val limit = buildJsonObject { put("resetsAt", resetsAt) }
        val fake =
            failed(end(2) { put("limit", limit) }) {
                drop()
                features = listOf(*offered)
                connect()
            }
        settle()
        return fake
    }

    @Test
    fun aFailedTurnSaysWhyAndSendsItsMessageAgain() = runTest {
        val fake = failed()
        compose.onNodeWithText(WHY).assertIsDisplayed()
        compose.onNodeWithText(RAW).assertDoesNotExist()
        tag("signed-out-details").performClick()
        compose.onNodeWithText(RAW).assertIsDisplayed()
        tag("go-on").assertDoesNotExist()
        tag("try-again").assertTextEquals("Try again").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("text", "message 1")
                put("again", true)
            },
            fake.params("sessions.send").single(),
        )
    }

    @Test
    fun aFailureThatNothingExplainsStillReadsAsASentence() = runTest {
        failed(end(2) {})
        compose.onNodeWithText(UNKNOWN_FAILURE).assertIsDisplayed()
        tag("signed-out-details").assertExists()
    }

    @Test
    fun aTurnInWhichTheAgentWorkedIsToldToContinue() = runTest {
        val fake = open(2, { if (it == 1) row(1) else reply })
        fake.publish("s", end(3))
        settle()
        tag("try-again").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("text", GO_ON_TEXT)
            },
            fake.params("sessions.send").single(),
        )
    }

    @Test
    fun anEndThatTheConversationWentOnFromOnlySaysWhy() = runTest {
        val fake = failed()
        fake.publish("s", row(3))
        settle()
        compose.onNodeWithText(WHY).assertExists()
        tag("try-again").assertDoesNotExist()
        fake.publish("s", end(4))
        settle()
        tag("try-again").assertExists()
        fake.archive("s")
        settle()
        tag("try-again").assertDoesNotExist()
    }

    @Test
    fun aSubagentCanRetryButCannotGoOnWhenTheLimitEnds() = runTest {
        val fake = limited(System.currentTimeMillis() + 3_600_000, GO_ON)
        fake.change(FakeMachine.session("s").sessionData { put("parent", "top") })
        settle()
        tag("try-again").assertIsEnabled()
        tag("go-on").assertDoesNotExist()
    }

    @Test
    fun aUsageLimitOffersToGoOnThenAndTakesItBack() = runTest {
        val fake = limited(System.currentTimeMillis() + 3_600_000, GO_ON)
        compose.onNodeWithText("The usage limit is reached. It ends", true).assertIsDisplayed()
        tag("try-again").assertExists()
        tag("go-on").performClick()
        settle()
        tag("go-on").assertDoesNotExist()
        compose.onNodeWithText("This session goes on by itself then.", true).assertIsDisplayed()
        tag("go-on-undo").performClick()
        settle()
        tag("go-on").assertExists()
        assertEquals(
            listOf(true, false),
            fake.params("sessions.goOn").map { it.getValue("on").jsonPrimitive.boolean },
        )
    }

    @Test
    fun reopeningAfterResetStillLetsYouUndoTheScheduledTurn() = runTest {
        val resetsAt = System.currentTimeMillis() - 20_000
        val fake = limited(resetsAt, GO_ON)
        visible.value = false
        settle()
        fake.change(
            FakeMachine.session("s").sessionData {
                putJsonObject("limitWait") {
                    put("resetsAt", resetsAt)
                    put("action", "continue")
                }
            }
        )
        visible.value = true
        settle()
        compose.onNodeWithText("This session will go on by itself.", true).assertIsDisplayed()
        tag("go-on-undo").performClick()
        settle()
        assertFalse(fake.params("sessions.goOn").single().getValue("on").jsonPrimitive.boolean)
        tag("go-on-undo").assertDoesNotExist()
        tag("go-on").assertDoesNotExist()
        text("The usage limit that stopped the agent has ended.").assertIsDisplayed()
    }

    @Test
    fun anOlderServerOffersOnlyToTryAgainAfterALimit() = runTest {
        limited(System.currentTimeMillis() + 3_600_000)
        tag("try-again").assertExists()
        tag("go-on").assertDoesNotExist()
    }

    @Test
    fun aLimitThatHasEndedOrHasNoTimeOffersOnlyToTryAgain() = runTest {
        limited(1, GO_ON)
        compose.onNodeWithText("The usage limit that stopped the agent has ended.").assertExists()
        tag("try-again").assertExists()
        tag("go-on").assertDoesNotExist()
    }

    @Test
    fun theWordsOfALimitNameTheDayWhenItIsNotToday() {
        val now = Instant.parse("2026-03-18T12:00:00Z").toEpochMilli()
        fun words(at: Long?) = limitWords(at, now, ZoneOffset.UTC) { "13:00" }
        assertEquals("The usage limit is reached. It ends at 13:00.", words(now + 3_600_000))
        assertEquals(
            "The usage limit is reached. It ends on Thu 19 Mar at 13:00.",
            words(now + 25 * 3_600_000),
        )
        assertEquals("The usage limit that stopped the agent has ended.", words(now))
        assertEquals(
            "The usage limit is reached. The agent did not say when it ends.",
            words(null),
        )
    }

    @Test
    fun theFailedEndLooksPastNoticesAndLeavesOtherEndsAlone() {
        fun item(seq: Long, content: ItemContent) =
            TimelineItem("i$seq", seq, seq, 0, content, encodedBytes = 0)
        val failure = ItemContent.TurnEnd(TurnOutcome.FAILED, RAW)
        fun found(vararg contents: ItemContent, detached: Boolean = false) =
            TimelineSnapshot(
                    items = contents.mapIndexed { index, it -> item(index + 1L, it) },
                    detached = detached,
                )
                .failedEnd()
        val message = ItemContent.User("first")
        assertEquals("i2", found(message, failure, ItemContent.Notice("Late"))?.id)
        val line = ItemContent.Threads("sent", listOf(ThreadMention("a", null, "Basket")))
        assertEquals("i2", found(message, failure, line)?.id)
        assertEquals(message, found(message, failure)?.message)
        val woken = ItemContent.Notice("The build ended", startsTurn = true)
        assertNull(checkNotNull(found(message, woken, failure)).message)
        assertNull(found(message, failure, woken))
        assertNull(found(message, failure, detached = true))
        assertNull(found(message, failure, message))
        assertNull(found(failure))
        assertNull(found(message, failure.copy(untrusted = true)))
        assertNull(found(message, failure.copy(signedOut = ItemContent.SignedOut(null))))
        assertNull(found(message, ItemContent.TurnEnd(TurnOutcome.STOPPED, null)))
    }

    @Test
    fun choosingAnotherPlaceWaitsForAYesWhenHistoryDiffers() = runTest {
        val fake = failed {
            drop()
            features = listOf(PROJECT_RELOCATION)
            folders[null] = folderResult("/new")
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            answers("projects.relocate") { params ->
                val confirmed = params["confirm"]?.jsonPrimitive?.content == "checked"
                buildJsonObject {
                    put("warning", if (confirmed) "" else "Different history")
                    put("confirm", if (confirmed) "" else "checked")
                    putJsonArray("missing") {
                        if (confirmed) addJsonObject { put("folder", "/lost") }
                    }
                }
            }
            connect()
        }
        tag("relocate").performClick()
        settle()
        tag("place-use").performClick()
        settle()
        compose.onNodeWithText("Different history").assertExists()
        assertEquals(
            "/new",
            fake.params("projects.relocate").single()["path"]?.jsonPrimitive?.content,
        )
        tag("relocate-confirm").performClick()
        settle()
        compose.onNodeWithText("Worktrees not found: /lost").assertExists()
        tag("relocate").assertDoesNotExist()
    }

    private suspend fun FakeMachine.withRecovery() {
        drop()
        features = listOf(PROJECT_RELOCATION, SESSION_FOLDER_RECOVERY)
        folders[null] = folderResult()
        answers("projects.missing") { buildJsonObject { put("missing", true) } }
        answers("sessions.continueWithoutFolder") { buildJsonObject { put("project", "private") } }
        connect()
    }

    private fun twice(name: String) {
        val press = tag(name).fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { repeat(2) { assertTrue(press()) } }
    }

    private suspend fun TestScope.otherSession(fake: FakeMachine): FolderRecovery {
        fake.change(FakeMachine.session("other"))
        settle()
        val other =
            sessions.composerFor("other", checkNotNull(sessions.composer).epoch).folderRecovery
        other.observe(
            checkNotNull(sessions.connection),
            FailedEnd("another", ItemContent.User("Later")),
        )
        settle()
        assertTrue(other.missing)
        return other
    }

    @Test
    fun theRenamedFolderAppliesToBothSessionsOnlyAfterConfirmation() = runTest {
        val fake = failed {
            withRecovery()
            answers("projects.relocate") { params ->
                val yes = params["confirm"] == JsonPrimitive("match")
                buildJsonObject {
                    put("warning", if (yes) "" else "Different history")
                    put("confirm", if (yes) "" else "match")
                    putJsonArray("missing") {}
                }
            }
        }
        val other = otherSession(fake)
        text("/demo").assertExists()
        tag("try-again").assertDoesNotExist()
        tag("relocate").performClick()
        settle()
        text("This choice applies to every session using this folder.").assertExists()
        tag("place").assertTextContains("/home").performClick().performKeyInput {
            pressKey(Key.Escape)
        }
        settle()
        tag("relocate").assertIsFocused().performClick()
        settle()
        tag("place").performClick().performTextReplacement("/renamed")
        tag("place").performKeyInput { pressKey(Key.Enter) }
        settle()
        compose.onNodeWithText("Different history", substring = true).assertExists()
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("path", "/renamed")
            },
            fake.params("projects.relocate").single(),
        )
        assertTrue(other.missing)
        tag("confirm").performClick()
        settle()
        assertEquals(JsonPrimitive("match"), fake.params("projects.relocate").last()["confirm"])
        fake.change(FakeMachine.project(path = "/renamed"))
        settle()
        assertFalse(other.missing)
        assertEquals("Later", other.repeat?.text)
        tag("folder-recovery").assertDoesNotExist()
        tag("send").assertTextEquals("Resume")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aCheckOnAnotherClientRestoresBothSessionsWithoutSending() = runTest {
        val fake = failed { withRecovery() }
        val other = otherSession(fake)
        fake.change(FakeMachine.project(folderMissing = true))
        settle()
        tag("folder-recovery").assertExists()
        assertTrue(other.missing)
        fake.change(FakeMachine.project(folderMissing = false))
        settle()
        tag("folder-recovery").assertDoesNotExist()
        tag("send").assertTextEquals("Resume")
        assertFalse(other.missing)
        assertEquals("Later", other.repeat?.text)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun anEmptyFolderChangesOnlyThisSessionAndADoubleTapResumesOnce() = runTest {
        val fake = failed { withRecovery() }
        val other = otherSession(fake)
        val controls = checkNotNull(sessions.composer)
        compose.runOnIdle { controls.draft = Draft("Afterwards") }
        tag("send").assertIsNotEnabled()
        tag("continue-without-folder").performClick()
        text(
                "Only this session will use a new empty folder. Its conversation will stay here. No files will move."
            )
            .assertExists()
        tag("cancel").performClick()
        settle()
        assertTrue(fake.params("sessions.continueWithoutFolder").isEmpty())
        tag("continue-without-folder").assertIsFocused().performClick()
        fake.failNext("sessions.continueWithoutFolder", "invalid", "The folder is back.")
        tag("confirm").performClick()
        settle()
        text("The folder is back.").assertExists()
        assertEquals("Afterwards", controls.draft.text)
        tag("continue-without-folder").performClick()
        val gate = fake.hold("sessions.continueWithoutFolder")
        twice("confirm")
        settle()
        tag("check-folder").assertIsNotEnabled()
        tag("relocate").assertIsNotEnabled()
        val calls = fake.params("sessions.continueWithoutFolder")
        assertEquals(2, calls.size)
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("project", "p")
            },
            calls.last(),
        )
        gate.complete(Unit)
        fake.change(FakeMachine.project("private", "Private", "/new", withoutFolder = true))
        fake.change(FakeMachine.session("s", "private"))
        settle()
        compose.onNodeWithText("No folder", substring = true).assertExists()
        assertTrue(other.missing)
        assertTrue(fake.params("sessions.send").isEmpty())
        tag("send").assertTextEquals("Resume")
        twice("send")
        settle()
        assertEquals(JsonPrimitive("message 1"), fake.params("sessions.send").single()["text"])
        assertEquals("Afterwards", controls.draft.text)
    }

    @Test
    fun checkingAgainAnswersEveryPressAndUnblocksOnlyWhenTheFolderReturns() = runTest {
        val fake = failed { withRecovery() }
        val other = otherSession(fake)
        val gate = fake.hold("projects.missing")
        twice("check-folder")
        settle()
        text("Checking the folder…").assertExists()
        tag("continue-without-folder").assertIsNotEnabled()
        tag("check-folder").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        text("The folder is still missing.").assertExists()
        fake.failNext("projects.missing", "internal", "Cannot read the disk.")
        tag("check-folder").performClick()
        settle()
        text("Could not check the folder. Cannot read the disk.").assertExists()
        fake.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        tag("check-folder").performClick()
        settle()
        val calls = fake.params("projects.missing")
        assertEquals(5, calls.size)
        assertTrue(calls.all { it == buildJsonObject { put("project", "p") } })
        assertFalse(other.missing)
        assertEquals("Later", other.repeat?.text)
        tag("folder-recovery").assertDoesNotExist()
        tag("try-again").assertDoesNotExist()
        tag("send").assertTextEquals("Resume")
        tag("message").performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        tag("message").assertTextContains("")
        tag("send").assertIsEnabled().performClick()
        settle()
        assertEquals(JsonPrimitive("message 1"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun theOpenSessionStillShowsTheFolderFailureInItsListRow() = runTest {
        around = { content ->
            val directory = sessions.shownDirectory()
            val source =
                HomeSource(
                    "test",
                    "Desk",
                    MachineIcon.LAPTOP,
                    sessions.connection,
                    directory,
                    sessions,
                )
            Column {
                SessionItem(
                    directory.sessions().single { it.id == "s" },
                    source,
                    now = 100,
                    selected = true,
                    showConnection = false,
                    menu = remember { mutableStateOf<RowMenu?>(null) },
                ) {}
                content()
            }
        }
        val fake = failed { withRecovery() }
        tag("session-s").assertContentDescriptionContains("Folder missing", substring = true)
        fake.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        tag("check-folder").performClick()
        settle()
        tag("session-s").assert(!hasContentDescription("Folder missing", substring = true))
    }

    @Test
    fun aRejectedFirstMessageHasARecoveryCardEvenWithNoTimeline() = runTest {
        val fake =
            open(0) {
                withRecovery()
                failNext("sessions.send", "not_found", "Folder not found.")
            }
        settle()
        tag("message").performClick().performTextInput("Draw the path")
        tag("send").performClick()
        settle()
        tag("folder-recovery").assertExists()
        tag("message").assertTextContains("Draw the path")
        tag("send").assertIsNotEnabled()
        tag("message").performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertEquals(1, fake.params("sessions.send").size)
        tag("message").performTextReplacement("Draw the path")
        compose.runOnIdle { focusManager.clearFocus() }
        fake.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        tag("check-folder").performClick()
        settle()
        tag("folder-recovery").assertDoesNotExist()
        tag("send").assertTextEquals("Resume")
        tag("message").performClick().performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.CtrlLeft)
        }
        settle()
        tag("message").assertTextContains("Draw the path")
        assertEquals(1, fake.params("sessions.send").size)
        twice("send")
        settle()
        val calls = fake.params("sessions.send")
        assertEquals(2, calls.size)
        assertEquals(JsonPrimitive("Draw the path"), calls.last()["text"])
        assertFalse("again" in calls.last())
    }

    @Test
    fun workAlreadyStartedIsNeverOfferedForReplay() = runTest {
        val fake =
            open(
                3,
                {
                    when (it) {
                        1 -> row(1)
                        2 -> reply
                        else -> end(3)
                    }
                },
            ) {
                withRecovery()
            }
        settle()
        tag("try-again").assertDoesNotExist()
        fake.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        tag("check-folder").performClick()
        settle()
        tag("send").assertContentDescriptionEquals("Send")
        tag("try-again").performClick()
        settle()
        assertEquals(JsonPrimitive(GO_ON_TEXT), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun anUnrelatedFailureOnANewServerKeepsTheOrdinaryRetry() = runTest {
        val fake = failed {
            withRecovery()
            answers("projects.missing") { buildJsonObject { put("missing", false) } }
        }
        tag("folder-recovery").assertDoesNotExist()
        tag("try-again").assertIsEnabled().performClick()
        settle()
        assertEquals(JsonPrimitive("message 1"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun olderServersNeverGetFolderChecks() = runTest {
        val fake = failed {
            drop()
            features = emptyList()
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            connect()
        }
        tag("relocate").assertDoesNotExist()
        assertTrue(fake.params("projects.missing").isEmpty())
        assertTrue(fake.params("projects.relocate").isEmpty())
    }
}
