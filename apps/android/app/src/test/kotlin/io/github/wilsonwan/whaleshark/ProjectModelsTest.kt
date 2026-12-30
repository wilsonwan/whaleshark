package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ProjectModelsTest : ProjectChatFixture() {
    private fun part(name: String, state: String = "working") =
        part(name, "Thread $name", state, session = name)

    private fun threadOf(name: String, model: String? = "a", agent: String = "fake") =
        FakeMachine.session(name, agent = agent).sessionData {
            put("title", "Session $name")
            put("lastActivity", now)
            put("model", model)
            put("thinkingLevel", "high")
            putJsonObject("mission") {
                put("id", id("shop"))
                put("part", id(name))
            }
        }

    private suspend fun TestScope.models(
        vararg threads: JsonObject,
        parts: List<JsonObject> = listOf(part("t1"), part("t2")),
    ): FakeMachine {
        val fake =
            open(threads = emptyList()) {
                features += MISSION_EDITS
                agents = catalogue(capable("fake", "models"))
                models["fake"] =
                    listing(model("a", "low", "high", default = true), model("b", "low", "high"))
                missions(missions.add("shop", "New shop", session = "chat", parts = parts))
                for (thread in threads) change(thread)
            }
        openChat()
        go("title-press")
        tag("settings-list").performScrollToNode(hasTestTag("settings-threads"))
        settle()
        return fake
    }

    private fun FakeMachine.order() =
        calls.map { it.method }.filter { it == "missions.update" || it == "sessions.setModel" }

    private fun FakeMachine.set() =
        params("sessions.setModel").map { it.getValue("session").jsonPrimitive.content }

    @Test
    fun withoutOpenThreadsNothingIsAsked() = runTest {
        val fake =
            models(
                threadOf("t1"),
                parts = listOf(part("t1", "done"), part("t2")),
            )
        fake.change(threadOf("t1").sessionData { put("archivedAt", now) })
        settle()
        go("settings-threads", "all-models", "model-id-b")
        gone("question-go")
        assertEquals(listOf("missions.update"), fake.order())
        assertEquals(
            JsonPrimitive("b"),
            fake.params("missions.update").single()["worker"]!!.jsonObject["model"],
        )
    }

    @Test
    fun theCurrentAgentDefaultCanBeChosenAgain() = runTest {
        val fake = models()
        go("settings-threads")
        gone("model-default")
        go("all-models", "model-id-b")
        tag("settings-threads").assertTextContains("Name b", substring = true)
        go("settings-threads", "model-default")
        val calls = fake.params("missions.update")
        assertEquals(2, calls.size)
        val sent = calls.last()
        assertEquals(JsonNull, sent.getValue("worker").jsonObject["model"])
        assertEquals(calls.first()["worker"], sent.getValue("ifUnchanged").jsonObject["worker"])
        gone("question-go")
    }

    @Test
    fun resolvedThreadsAndSubagentsAreLeftAloneEvenWhenTheyAreRunning() = runTest {
        val fake =
            models(
                threadOf("t1").sessionData { put("state", "working") },
                threadOf("t2").sessionData { put("parent", "t1") },
                threadOf("t3", model = "b").sessionData { put("thinkingLevel", JsonNull) },
                parts = listOf(part("t1", "done"), part("t2"), part("t3"), part("t4")),
            )
        go("settings-threads", "all-models", "model-id-b")
        gone("question-go")
        assertEquals(listOf("missions.update"), fake.order())
    }

    @Test
    fun theChoiceIncludesListedThreadsOutsideThePlanAndSkipsOnesThatJustEnded() = runTest {
        val fake =
            models(
                threadOf("t1"),
                threadOf("t2"),
                threadOf("t3").sessionData { put("state", "working") },
            )
        fake.change(thread("t3", "Outside the plan", "working", "t3"))
        settle()
        go("settings-threads", "all-models", "model-id-b")
        compose.onNodeWithText("for the 3 open threads too?", substring = true).assertExists()
        fake.change(thread("t1", "Ended", "resolved", "t1"))
        fake.change(threadOf("t2", agent = "other"))
        settle()
        go("question-go")
        assertEquals(listOf("t3"), fake.set())
        assertTrue(fake.params("sessions.stop").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun onlyFourThreadsChangeAtOnceAndOnlyAfterTheProjectHasAcceptedTheChoice() = runTest {
        val names = (1..6).map { "t$it" }
        val fake =
            models(*names.map { threadOf(it) }.toTypedArray(), parts = names.map { part(it) })
        val project = fake.hold("missions.update")
        val first = List(4) { fake.hold("sessions.setModel") }
        go("settings-threads", "all-models", "model-id-b", "question-go")
        assertTrue(fake.set().isEmpty())
        project.complete(Unit)
        settle()
        assertEquals(4, fake.set().size)
        first.forEach { it.complete(Unit) }
        settle()
        assertEquals(names.sorted(), fake.set().sorted())
        tag("threads-changed").assertTextEquals("Changed for 6 threads")
    }

    @Test
    fun onlyNewThreadsHasTheFocus() = runTest {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        compose.activityRule.scenario.recreate()
        val fake = models(threadOf("t1"), threadOf("t2"))
        go("settings-threads", "all-models", "model-id-b")
        tag("question-stay").assertIsFocused()
        go("question-stay")
        assertEquals(listOf("missions.update"), fake.order())
        gone("threads-changed")
    }

    @Test
    fun backMeansOnlyNewThreads() = runTest {
        val fake = models(threadOf("t1"), threadOf("t2"))
        go("settings-threads", "all-models", "model-id-b")
        tag("question-go").assertExists()
        dialogBack()
        settle()
        gone("question-go")
        assertEquals(listOf("missions.update"), fake.order())
    }

    @Test
    fun openThreadsGetItAfterTheProjectAndOnesOfAnotherAgentStay() = runTest {
        val fake =
            models(
                threadOf("t1"),
                threadOf("t2"),
                threadOf("t3", agent = "other"),
                parts = listOf(part("t1"), part("t2"), part("t3")),
            )
        go("settings-threads", "all-models", "model-id-b")
        compose.onNodeWithText("for the 2 open threads too?", substring = true).assertExists()
        compose
            .onNodeWithText("1 thread with another agent stays as it is.", substring = true)
            .assertExists()
        go("question-go")
        assertEquals("missions.update", fake.order().first())
        assertEquals(setOf("t1", "t2"), fake.set().toSet())
        assertEquals(JsonPrimitive("b"), fake.params("sessions.setModel").first()["model"])
        tag("threads-changed").assertTextEquals("Changed for 2 threads")
    }

    @Test
    fun aRefusedProjectLeavesTheThreadsAlone() = runTest {
        val fake = models(threadOf("t1"), threadOf("t2"))
        fake.failNext("missions.update", "internal", "The disk is full.")
        go("settings-threads", "all-models", "model-id-b", "question-go")
        assertTrue(fake.set().isEmpty())
        compose.onNodeWithText("The disk is full.", substring = true).assertExists()
    }

    @Test
    fun oneThatFailsIsNamedAndOnlyItIsTriedAgain() = runTest {
        val fake = models(threadOf("t1"), threadOf("t2"))
        fake.failNext("sessions.setModel", "internal", "It is busy.")
        go("settings-threads", "all-models", "model-id-b", "question-go")
        val failed = fake.set().first()
        tag("threads-changed").assertTextEquals("Changed for 1 thread")
        compose.onNodeWithText("Thread $failed: It is busy.", substring = true).assertExists()
        val before = fake.set().size
        go("threads-again")
        assertEquals(listOf(failed), fake.set().drop(before))
        gone("threads-failed")
        tag("threads-changed").assertTextEquals("Changed for 2 threads")
    }

    @Test
    fun aThreadThatEndedBeforeRetryIsNotChanged() = runTest {
        val fake = models(threadOf("t1"))
        fake.failNext("sessions.setModel", "internal", "It is busy.")
        go("settings-threads", "all-models", "model-id-b", "question-go")
        tag("threads-again").assertExists()
        fake.change(thread("t1", "Done", "resolved", "t1"))
        settle()
        go("threads-again")
        assertEquals(listOf("t1"), fake.set())
        gone("threads-failed")
    }

    @Test
    fun retryDoesNotSendAnOldChoiceAfterTheProjectChangedElsewhere() = runTest {
        val fake = models(threadOf("t1"))
        fake.failNext("sessions.setModel", "internal", "It is busy.")
        go("settings-threads", "all-models", "model-id-b", "question-go")
        fake.change(
            fake.missions.add("shop", "New shop", session = "chat", parts = listOf(part("t1")))
        )
        settle()
        go("threads-again")
        assertEquals(listOf("t1"), fake.set())
        compose.onNodeWithText("Changed elsewhere. This is the present value.").assertExists()
    }

    @Test
    fun theCoordinatorDoesNotShowAProblemFromAnEarlierMessage() = runTest {
        models()
        val controls = checkNotNull(shell.machines.value?.single()?.sessions?.composer)
        compose.runOnIdle { controls.failure = "The message was not sent." }
        tag("settings-list").performScrollToNode(hasTestTag("settings-coordinator"))
        settle()
        gone("setting-problem")
    }

    @Test
    fun theCoordinatorChangesAsUnderItsMessageBox() = runTest {
        val fake = models()
        tag("settings-list").performScrollToNode(hasTestTag("settings-coordinator"))
        go("settings-coordinator", "all-models", "model-id-b")
        val sent = fake.params("sessions.setModel").single()
        assertEquals(JsonPrimitive("chat"), sent["session"])
        assertEquals(JsonPrimitive("b"), sent["model"])
        gone("question-go")
    }

    @Test
    fun theCoordinatorShowsTheLastChoiceWhileTheFirstOneIsStillSaving() = runTest {
        val fake = models()
        val first = fake.hold("sessions.setModel")
        tag("settings-list").performScrollToNode(hasTestTag("settings-coordinator"))
        go("settings-coordinator", "all-models", "model-id-b")
        tag("settings-coordinator").assertTextContains("Name b", substring = true)
        go("settings-coordinator", "model-default")
        tag("settings-coordinator").assertTextContains("Name a", substring = true)
        assertEquals(1, fake.set().size)
        first.complete(Unit)
        settle()
        assertEquals(
            listOf(JsonPrimitive("b"), JsonNull),
            fake.params("sessions.setModel").map { it.getValue("model") },
        )
        gone("setting-problem")
    }

    @Test
    fun aRefusedModelPutsTheCoordinatorBackAndSaysWhy() = runTest {
        val fake = models()
        fake.failNext("sessions.setModel", "internal", "The model is unavailable.")
        tag("settings-list").performScrollToNode(hasTestTag("settings-coordinator"))
        go("settings-coordinator", "all-models", "model-id-b")
        tag("settings-coordinator").assertTextContains("Name a", substring = true)
        tag("setting-problem").assert(hasAnyDescendant(hasText("The model is unavailable.")))
        go("settings-coordinator", "all-models", "model-id-b")
        gone("setting-problem")
        tag("settings-coordinator").assertTextContains("Name b", substring = true)
    }

    @Test
    fun whatTheServerToldAboutTheModelIsAQuietLine() = runTest {
        val words = "The model was changed to Small One, high."
        fun notice(seq: Int, text: String) = buildJsonObject {
            put("kind", "notice")
            put("id", "n$seq")
            put("seq", seq)
            put("rev", seq)
            put("time", now + seq * 1000)
            put("text", text)
        }
        open(listOf(ask(1, "Begin"), notice(2, words), notice(3, "The disk is almost full.")))
        openChat()
        tag("model-line").assertTextEquals(words)
        compose.onAllNodesWithText("Message from", substring = true).assertCountEquals(1)
    }
}
