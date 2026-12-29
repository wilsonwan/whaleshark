package io.github.wilsonwan.whaleshark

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
