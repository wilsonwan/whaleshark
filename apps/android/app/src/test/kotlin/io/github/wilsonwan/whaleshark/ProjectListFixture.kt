package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties.ContentDescription
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.robolectric.annotation.Config

internal const val AN_HOUR = 60 * 60_000L

/** The list of projects with the shop, the garden and the letters, the last active one first. */
@Config(qualifiers = "w400dp-h900dp")
abstract class ProjectListFixture : ShellFixture() {
    protected val now = System.currentTimeMillis()

    protected fun row(name: String) = "project-${ScriptedMissions.id(name)}"

    protected fun TestScope.settle() = repeat(4) { flush() }

    protected fun chat(
        name: String,
        at: Long,
        part: String? = null,
        data: JsonObjectBuilder.() -> Unit = {},
    ) =
        FakeMachine.session(if (part == null) "chat-$name" else "$name-$part").sessionData {
            put("lastActivity", at)
            putJsonObject("mission") {
                put("id", ScriptedMissions.id(name))
                put("part", part?.let(ScriptedMissions::id))
            }
            data()
        }

    protected fun FakeMachine.project(
        name: String,
        title: String,
        needsYou: Int = 0,
        archivedAt: Long? = null,
        chat: String? = "chat-$name",
        icon: String = "",
        color: String? = null,
        notify: String? = "coordinator-and-needs-you",
    ) =
        missions(
            missions.add(
                name,
                title,
                icon,
                session = chat,
                needsYou = needsYou,
                archivedAt = archivedAt,
                color = color,
                notify = notify,
            )
        )

    protected fun FakeMachine.three() {
        project("shop", "The new shop", needsYou = 2)
        project("garden", "Garden for the street")
        project("letters", "Letters to the city")
    }

    protected fun FakeMachine.withArchived() {
        three()
        project("old", "The old shop", archivedAt = now - 5 * AN_HOUR)
        project("older", "An older shop", archivedAt = now - 9 * AN_HOUR)
    }

    protected suspend fun TestScope.open(
        go: Boolean = true,
        said: Map<String, List<JsonObject>> = emptyMap(),
        prepare: suspend FakeMachine.() -> Unit = { three() },
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    chat("shop", now - AN_HOUR),
                    chat("garden", now - 2 * AN_HOUR),
                    chat("letters", now - 3 * AN_HOUR),
                ),
                said,
            )
        fake.features += MISSION_NOTICES
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        if (go) press("place-MISSIONS")
        return fake
    }

    protected fun TestScope.press(name: String) {
        loaded(name)
        tap(name)
        settle()
    }

    protected suspend fun TestScope.change(fake: FakeMachine, entity: JsonObject) {
        fake.change(entity)
        settle()
    }

    protected fun top(name: String) = tag(name).fetchSemanticsNode().boundsInRoot.top

    protected fun order(vararg names: String) {
        val shown = names.sortedBy { top(row(it)) }
        assertEquals(names.toList(), shown)
    }

    protected fun heard(name: String) =
        tag(row(name)).fetchSemanticsNode().config[ContentDescription].single()

    /** Moves the row by [share] of its width, slowly enough not to be a fling. */
    protected fun TestScope.swipe(name: String, share: Float) {
        tag(row(name)).performTouchInput {
            down(center)
            repeat(20) { moveBy(Offset(width * share / 20, 0f), 32) }
            advanceEventTime(200)
            up()
        }
        settle()
    }

    protected fun TestScope.hold(name: String) {
        tag(row(name)).performTouchInput { longClick() }
        settle()
    }
}
