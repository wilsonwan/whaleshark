package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*

private val abouts =
    mapOf(
        "cart" to "Keeps what the person wants to buy.",
        "pay" to "Takes cards and invoices.",
        "mail" to "Says when the order comes.",
    )

/**
 * The chat of the project "shop", in which the coordinator suggests the cart, the page and the
 * mail.
 */
abstract class SuggestionFixture : ProjectChatFixture() {
    protected val all = arrayOf(cart, pay, mail)

    protected val everything = listOf(MISSION_SUGGESTIONS, MISSION_THREAD_EDITS, MISSION_PAUSE)

    /** The item that suggests the [threads], with a line about each. */
    protected fun suggests(
        seq: Int,
        vararg threads: Pair<String, String>,
        at: Long = now + seq * 1000,
    ): JsonObject {
        val item = line(seq, "suggested", *threads, at = at)
        val told =
            item.getValue("threads").jsonArray.zip(threads) { thread, (name, _) ->
                JsonObject(thread.jsonObject + ("about" to JsonPrimitive(abouts[name].orEmpty())))
            }
        return JsonObject(item + ("threads" to JsonArray(told)))
    }

    /** The thread [of] as the directory lists it, on the card of the item [card]. */
    protected fun listed(
        of: Pair<String, String>,
        state: String = "suggested",
        session: String? = null,
        card: Int = 3,
        starting: Boolean = false,
        why: String? = null,
        about: String = abouts[of.first].orEmpty(),
    ) =
        thread(of.first, of.second, state, session).sessionData {
            put("about", if (session != null) "" else why ?: about)
            if (state == "suggested" || state == "queued") {
                putJsonObject("suggestion") {
                    put("card", "l$card")
                    if (starting) put("starting", true)
                    if (why != null) put("failed", true)
                }
            }
        }

    protected fun planned(of: Pair<String, String>, task: String = "Build ${of.second}.") =
        part(of.first, of.second, "next", detail = task)

    protected fun FakeMachine.suggestions(
        vararg parts: JsonObject = arrayOf(planned(cart), planned(pay), planned(mail)),
        archivedAt: Long? = null,
        pausedAt: Long? = null,
        offers: List<String> = everything,
    ) {
        missions(
            missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts = parts.toList(),
                archivedAt = archivedAt,
                pausedAt = pausedAt,
            )
        )
        features = features + offers
    }

    /** Opens the project with what was said in it, and with the [threads] of the directory. */
    protected suspend fun TestScope.shop(
        timeline: List<JsonObject> =
            listOf(ask(1, "Plan it."), say(2, "Here is a plan."), suggests(3, *all)),
        threads: List<JsonObject> = all.map { listed(it) },
        prepare: suspend FakeMachine.() -> Unit = { suggestions() },
    ) = open(timeline, threads, prepare = prepare)

    protected fun row(name: String) = tag("suggestion-${id(name)}")

    protected fun said(name: String): String =
        row(name).fetchSemanticsNode().config[SemanticsProperties.ContentDescription].single()

    protected fun outcome(): String? =
        compose
            .onAllNodesWithTag("suggestion-outcome")
            .fetchSemanticsNodes()
            .singleOrNull()
            ?.config
            ?.getOrNull(SemanticsProperties.ContentDescription)
            ?.single()

    protected fun start(name: String) = "start-${id(name)}"

    protected fun TestScope.press(name: String) {
        tag(name).performClick()
        settle()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    protected fun TestScope.pass(millis: Long) {
        testScheduler.advanceTimeBy(millis)
        settle()
    }

    protected fun FakeMachine.sent(method: String) =
        calls.filter { it.method == "missions.$method" }.map { it.params.jsonObject }

    /** The names of the threads of each call that started some. */
    protected fun FakeMachine.starts() =
        sent("startThreads").map { call ->
            call.getValue("threads").jsonArray.map { it.jsonPrimitive.content.trimEnd('_') }
        }

    protected fun has(text: String) =
        compose
            .onAllNodes(hasText(text, substring = true), useUnmergedTree = true)
            .fetchSemanticsNodes()
            .isNotEmpty()
}
