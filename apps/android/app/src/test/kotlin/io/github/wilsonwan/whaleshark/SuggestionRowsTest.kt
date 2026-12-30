package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.ThreadElsewhere
import io.github.wilsonwan.whaleshark.protocol.ThreadSuggestion
import org.junit.Assert.assertEquals
import org.junit.Test

/** How a suggested thread stands on a card, from what the directory and the project say of it. */
class SuggestionRowsTest {
    private fun thread(
        state: MissionThreadState,
        session: String? = null,
        suggestion: ThreadSuggestion? = ThreadSuggestion("here"),
    ) =
        EntityData.MissionThread(
            "shop",
            "The cart",
            state,
            1,
            session,
            "",
            "coordinator",
            null,
            null,
            1,
            suggestion,
        )

    private fun part(state: PartState, session: String? = null) =
        MissionPart("a", "The cart", state, "", session, emptyList(), 1)

    private fun EntityData.MissionThread?.stands(
        starts: Boolean = false,
        part: MissionPart? = null,
        read: Boolean = false,
        later: LaterCards = LaterCards(),
    ) = suggestionStand(this, starts, part, read, "a", "here", later)

    @Test
    fun theDirectorySaysHowAThreadStands() {
        val suggested = thread(MissionThreadState.SUGGESTED)
        val failed =
            thread(
                MissionThreadState.SUGGESTED,
                suggestion = ThreadSuggestion("here", failed = true),
            )
        val starting =
            thread(
                MissionThreadState.QUEUED,
                suggestion = ThreadSuggestion("here", starting = true),
            )
        assertEquals(SuggestionStand.SUGGESTED, suggested.stands())
        assertEquals(SuggestionStand.FAILED, failed.stands())
        assertEquals("tried again", SuggestionStand.STARTING, failed.stands(starts = true))
        assertEquals(SuggestionStand.STARTING, starting.stands())
        assertEquals(SuggestionStand.IN_LINE, thread(MissionThreadState.QUEUED).stands())
        assertEquals(SuggestionStand.PUT_AWAY, thread(MissionThreadState.ARCHIVED).stands())
        assertEquals(SuggestionStand.RESOLVED, thread(MissionThreadState.RESOLVED).stands())
        for (state in MissionThreadState.entries) assertEquals(
            SuggestionStand.STARTED,
            thread(state, "one", null).stands(starts = true),
        )
    }

    @Test
    fun theProjectSaysItForAThreadThatTheDirectoryLacks() {
        val none: EntityData.MissionThread? = null
        assertEquals(SuggestionStand.UNKNOWN, none.stands())
        assertEquals(SuggestionStand.GONE, none.stands(read = true))
        assertEquals(SuggestionStand.SUGGESTED, none.stands(part = part(PartState.NEXT)))
        assertEquals(SuggestionStand.STARTED, none.stands(part = part(PartState.WORKING, "one")))
        assertEquals(
            "the plan already lists the session while the directory is catching up",
            SuggestionStand.STARTED,
            thread(MissionThreadState.SUGGESTED)
                .stands(starts = true, part = part(PartState.WORKING, "one")),
        )
        assertEquals(SuggestionStand.RESOLVED, none.stands(part = part(PartState.DONE)))
    }

    @Test
    fun aThreadOnAnotherComputerHasStarted() {
        val desk = ThreadElsewhere("desk", "Desk", null)
        val none: EntityData.MissionThread? = null
        for (state in MissionThreadState.entries) assertEquals(
            SuggestionStand.STARTED,
            thread(state, suggestion = null).copy(on = desk).stands(),
        )
        assertEquals(
            SuggestionStand.STARTED,
            none.stands(part = part(PartState.WORKING).copy(on = desk)),
        )
    }

    @Test
    fun aNewerCardHasTheThread() {
        val elsewhere = thread(MissionThreadState.SUGGESTED, suggestion = ThreadSuggestion("newer"))
        val taken = LaterCards(setOf("a"))
        assertEquals(SuggestionStand.TAKEN, thread(MissionThreadState.QUEUED).stands(later = taken))
        assertEquals(
            "also one that started from the newer card",
            SuggestionStand.TAKEN,
            thread(MissionThreadState.WORKING, "one", null).stands(later = taken),
        )
        assertEquals(
            "the page holds all messages, so the item of the newer card is on its way",
            SuggestionStand.SUGGESTED,
            elsewhere.stands(),
        )
        assertEquals(
            SuggestionStand.TAKEN,
            elsewhere.stands(later = LaterCards(mayMiss = true)),
        )
        assertEquals(
            SuggestionStand.SUGGESTED,
            thread(MissionThreadState.SUGGESTED).stands(later = LaterCards(mayMiss = true)),
        )
    }
}
