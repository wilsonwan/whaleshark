package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*

/** The chat of the project "shop", in which threads and the coordinator ask for something. */
abstract class MissionCardFixture : ProjectChatFixture() {
    internal val sessions
        get() = shell.machines.value!!.single().sessions!!

    protected fun choice(label: String, description: String? = null) = label to description

    protected fun question(
        text: String,
        vararg options: Pair<String, String?>,
        multiple: Boolean = false,
        written: Boolean = true,
        header: String? = null,
    ) = buildJsonObject {
        put("text", text)
        put("header", header)
        put("multiple", multiple)
        put("written", written)
        putJsonArray("options") {
            for ((label, description) in options) addJsonObject {
                put("label", label)
                put("description", description)
            }
        }
    }

    protected fun questions(vararg all: JsonObject) = buildJsonObject {
        put("kind", "question")
        put("questions", JsonArray(all.toList()))
    }

    protected val tea =
        questions(question("Tea or coffee?", choice("Tea", "With milk"), choice("Coffee")))

    protected val command = buildJsonObject {
        put("kind", "approval")
        put("title", "Run a command")
        put("reason", null as String?)
        putJsonObject("subject") {
            put("kind", "command")
            put("command", "pnpm deploy:preview")
        }
        putJsonArray("choices") {
            for (label in listOf("Allow", "Deny")) addJsonObject {
                put("id", label.lowercase())
                put("label", label)
                put("allows", label == "Allow")
            }
        }
    }

    protected val trust = buildJsonObject {
        put("kind", "trust")
        put("folder", "/demo")
        put("why", null as String?)
    }

    protected val secret = buildJsonObject {
        put("kind", "secret")
        put("label", "Registry token")
        put("reason", "Read a package")
    }

    /** What a session that waits says in the directory. */
    protected fun waiting(
        name: String,
        part: String?,
        request: String,
        details: JsonObject,
        seq: Int,
        at: Long,
        parent: String? = null,
    ) =
        member(name, part, "needs-you").sessionData {
            if (parent != null) {
                put("parent", parent)
                put("mission", JsonNull)
            }
            putJsonObject("request") {
                put("id", request)
                put("kind", details.getValue("kind"))
                put("seq", seq)
                put("at", at)
            }
        }

    protected suspend fun FakeMachine.asks(
        name: String,
        part: String?,
        details: JsonObject,
        seq: Int = 100,
        at: Long = now + 60_000,
        parent: String? = null,
    ) {
        val request = "r-$name-$seq"
        publish(name, record(request, details, seq, at))
        change(waiting(name, part, request, details, seq, at, parent))
    }

    /** Ends the question of the session [name] without an answer. */
    protected suspend fun FakeMachine.withdraws(name: String, details: JsonObject, seq: Int = 100) {
        val asked = record("r-$name-$seq", details, seq, now + 60_000)
        val ended =
            asked + ("outcome" to JsonPrimitive("cancelled")) + ("rev" to JsonPrimitive(seq + 1))
        publish(name, JsonObject(ended))
        change(member(name, null))
    }

    private fun record(request: String, details: JsonObject, seq: Int, at: Long) = buildJsonObject {
        put("kind", "request")
        put("id", "q-$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", at)
        put("request", request)
        put("outcome", "open")
        put("details", details)
    }

    /** What the person does on another device. */
    protected suspend fun FakeMachine.elsewhere(name: String, answer: JsonObject, seq: Int = 100) {
        call(
            "sessions.answer",
            buildJsonObject {
                put("session", name)
                put("request", "r-$name-$seq")
                put("answer", answer)
            },
        )
    }

    protected fun chosen(vararg labels: String) = buildJsonObject {
        put("kind", "question")
        putJsonArray("answers") {
            addJsonObject {
                putJsonArray("chosen") { labels.forEach(::add) }
                put("written", null as String?)
            }
        }
    }

    protected val dismissed = buildJsonObject {
        put("kind", "question")
        put("answers", JsonNull)
    }

    /** The answers that were sent to the session [name] so far. */
    protected fun FakeMachine.answers(name: String) =
        calls
            .filter { it.method == "sessions.answer" }
            .map { it.params.jsonObject }
            .filter { it["session"] == JsonPrimitive(name) }
            .map { it.getValue("answer").jsonObject }

    protected fun FakeMachine.said() =
        calls.filter { it.method == "missions.answer" }.map { it.params.jsonObject }

    protected suspend fun FakeMachine.wants(vararg asks: JsonObject, waiting: Int = 0) =
        change(
            missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts =
                    listOf(
                        ScriptedMissions.part("cart", cart.second, "working", session = "one"),
                        ScriptedMissions.part("pay", pay.second, "working", session = "two"),
                        ScriptedMissions.part("mail", mail.second, "next"),
                    ),
                asks = asks.toList(),
                needsYou = asks.size + waiting,
            )
        )

    protected fun card(name: String, seq: Int = 100) = "card-$name-r-$name-$seq"

    protected fun askCard(name: String) = "card-ask-${id(name)}"

    /** Finds what has the [tag] in the card [card]. */
    protected fun inCard(card: String, tag: String) =
        compose.onNode(hasTestTag(tag) and hasAnyAncestor(hasTestTag(card)))

    /** Lets the cards stand still for long enough to be pressed. */
    protected fun TestScope.rest() {
        settle()
        pass(700)
        compose.mainClock.advanceTimeBy(700)
        settle()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    protected fun TestScope.pass(millis: Long) = testScheduler.advanceTimeBy(millis)

    /** Runs [block] while the time of the page passes only in [frames]. */
    protected suspend fun slowly(block: suspend () -> Unit) {
        compose.mainClock.autoAdvance = false
        try {
            block()
        } finally {
            compose.mainClock.autoAdvance = true
        }
    }

    protected fun TestScope.frames(count: Int) =
        repeat(count) {
            settle()
            compose.mainClock.advanceTimeByFrame()
        }

    protected fun TestScope.press(card: String, tag: String) {
        inCard(card, tag).performClick()
        settle()
        compose.mainClock.advanceTimeBy(200)
        settle()
    }

    protected fun inCardText(card: String, text: String) =
        compose
            .onAllNodes(
                hasText(text, substring = true) and hasAnyAncestor(hasTestTag(card)),
                useUnmergedTree = true,
            )
            .fetchSemanticsNodes()
            .isNotEmpty()

    protected fun heardOf(card: String, tag: String): String =
        inCard(card, tag)
            .fetchSemanticsNode()
            .config[SemanticsProperties.ContentDescription]
            .single()

    protected fun stateOf(card: String, tag: String): String? =
        inCard(card, tag)
            .fetchSemanticsNode()
            .config
            .getOrNull(SemanticsProperties.StateDescription)

    /** An answer of the coordinator that names the threads. */
    protected fun lists(seq: Int, vararg threads: Pair<String, String>) =
        say(
            seq,
            threads.joinToString(prefix = "These are open: ") { (name, title) ->
                "[$title](thread:${id(name)})"
            },
        )

    protected fun talk(count: Int, from: Int = 1) =
        (from until from + count).map {
            if (it % 10 == 1) ask(it, "Go on with $it") else say(it, "Message $it")
        }
}
