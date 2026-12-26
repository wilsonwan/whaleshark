package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val SENTENCE =
    "You are not signed in to Fixture. Sign in to Fixture, then send the message again."
private const val OWN_WORDS = "No key for the made-up model."

private fun end(seq: Int = 2, words: String? = OWN_WORDS, signedOut: Boolean = true) =
    buildJsonObject {
        put("kind", "turn-end")
        put("id", "end$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", 2)
        put("outcome", "failed")
        put("error", SENTENCE)
        if (signedOut) putJsonObject("signedOut") { put("words", words) }
    }

@Config(shadows = [ShadowNativeHardwareRenderer::class])
class SignedOutEndTest : ConversationFixture() {
    private val file = buildJsonObject {
        put("id", "file-1")
        put("name", "plan.png")
        put("size", 12)
        put("mediaType", "image/png")
        put("kind", "image")
    }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private suspend fun TestScope.failed(
        agents: JsonObject = setupAgents("signed-out", steps = true, id = "fake"),
        end: JsonObject = end(),
        prepare: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val message = row(1).changed { putJsonArray("attachments") { add(file) } }
        val fake =
            open(2, { if (it == 1) message else end }) {
                this.agents = agents
                prepare()
            }
        settle()
        return fake
    }

    private fun assertFilled(name: String, other: String) {
        val filled = tag(name).captureToImage().edgeColor()
        val outlined = tag(other).captureToImage().edgeColor()
        assertNotEquals(filled, outlined)
    }

    private fun ImageBitmap.edgeColor() =
        IntArray(1).also { readPixels(it, width / 2, 12, 1, 1) }.single()

    @Test
    fun signingInComesBackToTheConversationAndTheMessageIsSentAgainAsItWas() = runTest {
        val fake = failed { setupStart = setupRun(agent = "fake") }
        compose.onNodeWithContentDescription("Failed\n$SENTENCE").assertIsDisplayed()
        tag("signed-out-sign-in").assertTextEquals("Sign in").assertIsEnabled()
        assertFilled("signed-out-sign-in", "send-again")
        tag("signed-out-sign-in").performClick()
        settle()
        tag("agent-setup").assertExists()
        tag("conversation").assertDoesNotExist()
        assertEquals(
            JsonPrimitive("fake"),
            fake.params("agents.setupStart").single().getValue("agent"),
        )
        fake.agents = setupAgents("ready", steps = true, id = "fake")
        fake.setupChange(
            setupRun(agent = "fake", state = "succeeded").changed {
                put("exitCode", 0)
                put("check", "ready")
            }
        )
        settle()
        settle()
        tag("agent-setup").assertDoesNotExist()
        tag("conversation").assertExists()
        tag("signed-out-sign-in").assertDoesNotExist()
        compose.runOnIdle { checkNotNull(sessions.composer).draft = Draft("not sent yet") }
        tag("send-again").assertIsEnabled().performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("text", "message 1")
                putJsonArray("attachments") { add("file-1") }
                put("again", true)
            },
            fake.params("sessions.send").single(),
        )
        tag("send-again").assertDoesNotExist()
        assertEquals("not sent yet", sessions.composer?.draft?.text)
    }

    @Test
    fun aCancelledSignInComesBackToTheConversation() = runTest {
        failed(setupAgents("signed-out", id = "fake"))
        tag("signed-out-sign-in").performClick()
        settle()
        tag("setup-cancel").performClick()
        settle()
        tag("agent-setup").assertDoesNotExist()
        tag("signed-out-sign-in").assertIsDisplayed()
    }

    @Test
    fun anInstalledAgentOffersSignInAndAReadyOneOnlyToSendAgain() = runTest {
        val fake = failed(setupAgents("ready", id = "fake", signInUnknown = true))
        assertFilled("signed-out-sign-in", "send-again")
        fake.agents = setupAgents("ready", id = "fake")
        compose.runOnIdle { sessions.agents.refresh(checkNotNull(sessions.connection), true) }
        val before = tag("send-again").captureToImage().edgeColor()
        settle()
        tag("signed-out-sign-in").assertDoesNotExist()
        assertNotEquals(before, tag("send-again").captureToImage().edgeColor())
    }

    @Test
    fun theOwnWordsOfTheAgentAreClosedAtFirst() = runTest {
        failed()
        compose.onNodeWithText(OWN_WORDS).assertDoesNotExist()
        tag("signed-out-details").assertTextEquals("Details").performClick()
        compose.onNodeWithText(OWN_WORDS).assertIsDisplayed()
        tag("signed-out-details").performClick()
        compose.onNodeWithText(OWN_WORDS).assertDoesNotExist()
    }

    @Test
    fun withoutOwnWordsThereAreNoDetails() = runTest {
        failed(end = end(words = null))
        tag("send-again").assertExists()
        tag("signed-out-details").assertDoesNotExist()
    }

    @Test
    fun aMessageThatCannotBeSentAgainSaysWhy() = runTest {
        val fake = failed()
        fake.failNext("sessions.send", "not_found", "The attachment is gone.")
        tag("send-again").performClick()
        settle()
        compose.onNodeWithText("The attachment is gone.").assertIsDisplayed()
        tag("send-again").assertIsEnabled()
    }

    @Test
    fun nothingIsOfferedOnceTheConversationWentOnOrIsArchived() = runTest {
        val fake = failed()
        fake.publish("s", row(3))
        settle()
        tag("send-again").assertDoesNotExist()
        tag("signed-out-details").assertExists()
        fake.publish("s", end(4))
        settle()
        tag("send-again").assertExists()
        fake.archive("s")
        settle()
        tag("send-again").assertDoesNotExist()
        tag("signed-out-sign-in").assertDoesNotExist()
    }

    @Test
    fun theMessageIsTheLastOneBeforeTheEnd() {
        fun item(seq: Long, content: ItemContent) =
            TimelineItem("i$seq", seq, seq, 0, content, encodedBytes = 0)
        val failure = ItemContent.TurnEnd(TurnOutcome.FAILED, SENTENCE, ItemContent.SignedOut(null))
        val items =
            listOf(
                item(1, ItemContent.User("first")),
                item(2, ItemContent.User("second")),
                item(3, failure),
            )
        val found = TimelineSnapshot(items = items).mendableEnd()
        assertEquals("i3" to "second", found?.id to found?.message?.text)
        val cleanup = item(4, ItemContent.Notice("The background command ended."))
        val after = TimelineSnapshot(items = items + cleanup).mendableEnd()
        assertEquals("i3" to "second", after?.id to after?.message?.text)
        assertEquals(failure, after?.end)
        val approval =
            RequestDetails.Approval(
                "Run a command",
                null,
                ApprovalSubject.Command("pnpm test"),
                listOf(
                    ApprovalChoice("once", "Allow once", true),
                    ApprovalChoice("no", "Deny", false),
                ),
            )
        val request = ItemContent.Request("r", approval, RequestOutcome.OPEN, null, null, null)
        for (before in listOf(true, false)) {
            fun timeline(approval: ItemContent.Request) =
                TimelineSnapshot(
                    items =
                        items.take(2) +
                            if (before) listOf(item(3, approval), item(4, failure))
                            else listOf(item(3, failure), item(4, approval))
                )
            assertNull(timeline(request).mendableEnd())
            val recovered = timeline(request.copy(outcome = RequestOutcome.CANCELLED)).mendableEnd()
            assertEquals(if (before) "i4" else "i3", recovered?.id)
            assertEquals("second", recovered?.message?.text)
        }
        assertNull(TimelineSnapshot(items = items, detached = true).mendableEnd())
        assertNull(TimelineSnapshot(items = items.dropLast(1)).mendableEnd())
        assertNull(TimelineSnapshot(items = items.drop(2)).mendableEnd())
        val began = item(4, ItemContent.Notice("Ended", startsTurn = true))
        assertNull(TimelineSnapshot(items = items + began).mendableEnd())
        assertNull(TimelineSnapshot(items = items + began + item(5, failure)).mendableEnd())
        assertNull(
            TimelineSnapshot(items = items.dropLast(1) + item(3, failure.copy(signedOut = null)))
                .mendableEnd()
        )
    }
}

class SignedOutAgentPageTest : ShellFixture() {
    @Test
    fun anAgentWithoutASignInLeadsToItsPage() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf(
                    "s1" to
                        listOf(
                            buildJsonObject {
                                put("kind", "user")
                                put("id", "u1")
                                put("seq", 1)
                                put("rev", 1)
                                put("time", 1)
                                put("text", "hello")
                            },
                            end(),
                        )
                ),
                setupAgents("signed-out", sign = false, id = "fake"),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        tap("session-s1")
        loaded("signed-out-agent")
        tag("signed-out-sign-in").assertDoesNotExist()
        tag("signed-out-agent").assertTextEquals("Open Agents").performClick()
        loaded("agent-page")
    }
}
