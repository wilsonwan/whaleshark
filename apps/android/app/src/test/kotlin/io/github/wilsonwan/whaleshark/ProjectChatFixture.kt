package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals

/** The project "shop" with the chat of its coordinator and the threads "cart", "pay" and "mail". */
abstract class ProjectChatFixture : ShellFixture() {
    /** The morning of today, so that messages of a few minutes are of one day. */
    protected val now: Long =
        LocalDate.now().atTime(10, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()

    protected fun id(name: String) = ScriptedMissions.id(name)

    protected fun TestScope.settle() =
        repeat(4) {
            flush()
            finishBackgroundWork()
            flush()
        }

    /**
     * The rows of a conversation and its formatted text are made on [Dispatchers.Default]. When all
     * its threads meet, each has ended what it did before.
     */
    private fun finishBackgroundWork() = runBlocking {
        val threads = maxOf(Runtime.getRuntime().availableProcessors(), 2)
        val meeting = CyclicBarrier(threads)
        repeat(threads) { launch(Dispatchers.Default) { meeting.await(10, TimeUnit.SECONDS) } }
    }

    protected fun TestScope.go(vararg tags: String) {
        for (name in tags) {
            loaded(name)
            tap(name)
            settle()
        }
    }

    protected fun member(name: String, part: String? = null, state: String = "idle") =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("state", state)
            put("lastActivity", now)
            putJsonObject("mission") {
                put("id", id("shop"))
                if (part != null) put("part", id(part))
            }
        }

    private fun item(
        kind: String,
        id: String,
        seq: Int,
        at: Long,
        block: JsonObjectBuilder.() -> Unit,
    ) = buildJsonObject {
        put("kind", kind)
        put("id", id)
        put("seq", seq)
        put("rev", seq)
        put("time", at)
        block()
    }

    protected fun ask(
        seq: Int,
        text: String,
        at: Long = now + seq * 1000,
        turn: Boolean = true,
        from: String? = null,
        more: JsonObjectBuilder.() -> Unit = {},
    ) =
        item("user", "u$seq", seq, at) {
            put("text", text)
            if (turn)
                putJsonObject("turn") {
                    put("model", JsonNull)
                    put("effort", JsonNull)
                }
            if (from != null) putJsonObject("from") { put("session", from) }
            more()
        }

    /** A message of the agent. Two that follow each other are of two models, so they stay two. */
    protected fun say(
        seq: Int,
        text: String,
        at: Long = now + seq * 1000,
        streaming: Boolean = false,
        rev: Int = seq,
    ) =
        JsonObject(
            item("agent", "a$seq", seq, at) {
                put("author", "Agent")
                put("model", "model-${seq % 2}")
                put("streaming", streaming)
                put("text", text)
            } + ("rev" to JsonPrimitive(rev))
        )

    protected fun step(seq: Int, at: Long = now + seq * 1000) =
        item("tool", "s$seq", seq, at) {
            put("author", "Agent")
            put("status", "done")
            put("duration", 1)
            putJsonObject("tool") {
                put("kind", "command")
                put("command", "pnpm test")
                put("output", "all passed")
                put("outputTruncated", false)
                put("exitCode", 0)
            }
        }

    /** The threads by their names, with the title of that time. */
    protected fun line(
        seq: Int,
        act: String,
        vararg threads: Pair<String, String>,
        session: String? = null,
        at: Long = now + seq * 1000,
    ) =
        item("threads", "l$seq", seq, at) {
            put("act", act)
            mentions(threads.toList(), session)
        }

    private fun JsonObjectBuilder.mentions(threads: List<Pair<String, String>>, session: String?) =
        putJsonArray("threads") {
            for ((name, title) in threads) addJsonObject {
                put("id", id(name))
                put("session", session)
                put("title", title)
            }
        }

    protected fun news(
        seq: Int,
        text: String,
        vararg threads: Pair<String, String>,
        reported: Int = threads.size,
        merged: Int = 0,
        decided: Int = 0,
        at: Long = now + seq * 1000,
    ) =
        ask(seq, text, at) {
            putJsonObject("news") {
                put("reported", reported)
                put("merged", merged)
                put("decided", decided)
                if (threads.isNotEmpty()) mentions(threads.toList(), null)
            }
        }

    protected val cart = "cart" to "The cart"
    protected val pay = "pay" to "The payment page"
    protected val mail = "mail" to "The mail after an order"

    protected fun FakeMachine.shop(
        archivedAt: Long? = null,
        parts: List<JsonObject> =
            listOf(
                part("cart", cart.second, "working", session = "one"),
                part("pay", pay.second, "working", session = "two"),
                part("mail", mail.second, "next"),
            ),
    ) =
        missions(
            missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts = parts,
                archivedAt = archivedAt,
            )
        )

    /** Each thread as the directory lists it. */
    protected suspend fun FakeMachine.lists(vararg threads: JsonObject) {
        for (thread in threads) change(thread)
    }

    protected suspend fun TestScope.open(
        timeline: List<JsonObject> = emptyList(),
        threads: List<JsonObject> =
            listOf(
                thread("cart", cart.second, "working", "one"),
                thread("pay", pay.second, "idle", "two"),
                thread("mail", mail.second, "suggested"),
            ),
        others: Map<String, List<JsonObject>> = emptyMap(),
        chat: JsonObject = member("chat"),
        prepare: suspend FakeMachine.() -> Unit = { shop() },
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("mine"),
                    chat,
                    member("one", "cart", "working"),
                    member("two", "pay"),
                ),
                mapOf("chat" to timeline) + others,
            )
        fake.prepare()
        fake.connect()
        fake.lists(*threads.toTypedArray())
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        return fake
    }

    protected fun TestScope.openChat() = go("place-MISSIONS", "project-${id("shop")}")

    /** Waits for what the app works out on another thread, such as the words of a long chat. */
    protected fun TestScope.awaits(condition: () -> Boolean) =
        compose.waitUntil(20_000) {
            testScheduler.runCurrent()
            condition()
        }

    protected fun shows(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    protected fun find(name: String): SemanticsNodeInteraction {
        tag("timeline").performScrollToNode(hasTestTag(name))
        return tag(name)
    }

    protected fun threadLine(name: String) = tag("thread-line-${id(name)}")

    protected fun heard(name: String): String =
        threadLine(name)
            .fetchSemanticsNode()
            .config[SemanticsProperties.ContentDescription]
            .single()

    protected fun gone(name: String) =
        assertEquals(0, compose.onAllNodesWithTag(name).fetchSemanticsNodes().size)

    protected fun top(name: String) = tag(name).fetchSemanticsNode().boundsInRoot.top

    protected fun FakeMachine.reads() = calls.count { it.method == "missions.get" }
}
