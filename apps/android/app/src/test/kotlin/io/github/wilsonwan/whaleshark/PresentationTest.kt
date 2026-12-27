package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

internal val connected =
    MachineState.Connected(AppInfo("server", "1.2.3"), emptyList(), emptyList())

internal fun session(state: SessionState, at: Long = 0, kind: String? = null, title: String = "") =
    EntityData.Session(
        "project",
        "agent",
        title,
        state,
        0,
        at,
        kind?.let { SessionRequest("id", it, 100, 1) },
        null,
        null,
    )

internal fun snapshot(vararg items: Pair<String, EntityData>) =
    DirectorySnapshot(
        Cursor("epoch", 1),
        items.map { (id, data) -> Entity(id, 1, data) }.associateBy { it.key },
    )

class PresentationTest {
    @Test
    fun theMenuCountsConnectionsUnlessOneNeedsAttention() {
        fun source(name: String, state: MachineState) =
            HomeSource(name, name, MachineIcon.LAPTOP, state, snapshot())
        val six = (1..6).map { source("office $it", connected) }
        val mars = source("mars", MachineState.Idle)
        assertEquals("No connections yet", connectionSummary(emptyList(), emptyMap()))
        assertEquals("6 of 7 connected", connectionSummary(six + mars, emptyMap()))
        val waiting = mars.copy(state = MachineState.NeedsPerson(NeedsPersonReason.KeyNotKnown))
        assertEquals("mars needs you", connectionSummary(six + waiting, emptyMap()))
        assertEquals("mars needs you", connectionSummary(listOf(waiting), emptyMap()))
        assertEquals(
            "6 of 7 connected",
            connectionSummary(six + waiting.copy(installs = true), emptyMap()),
        )
    }

    @Test
    fun connectionStatesAndWarnings() =
        with(ColorTokens) {
            val address = Address("box.ts.net", 22)
            val changed = NeedsPersonReason.HostKeyChanged(address, "stored", "offered")
            val cases =
                mapOf(
                    MachineState.Idle to Status("Not connected", textMuted),
                    MachineState.Connecting(true) to Status("Connecting…", statusWorking),
                    MachineState.Connecting(false, starting = true) to
                        Status("The server is starting…", statusWorking),
                    connected to Status("Connected · 1.2.3", statusDone),
                    connected.copy(throughHub = true) to
                        Status("Connected through the hub · 1.2.3", statusDone),
                    MachineState.Reconnecting(3001, "down\nagain") to
                        Status("Cannot be reached", statusError),
                    MachineState.NotInstalled(NotInstalledReason.Missing, 0) to
                        Status("Whaleshark is not installed", statusApprBadgeFg),
                    MachineState.NotInstalled(NotInstalledReason.Old, 0) to
                        Status("The server needs an update", statusApprBadgeFg),
                    MachineState.NotRunning(0) to Status("The server is not running", statusError),
                    MachineState.Incompatible(connected.app, 3) to
                        Status("This app needs an update", statusApprBadgeFg),
                    MachineState.Failed("box.ts.net could not be found.", 0) to
                        Status("Cannot be reached", statusError),
                )
            for ((state, status) in cases) assertEquals(status, state.status())
            for ((reason, words) in
                mapOf(
                    NeedsPersonReason.HostKeyUnknown(address) to "Has a host key to check",
                    changed to "The host key changed",
                    NeedsPersonReason.SignInNeeded to "Needs you to sign in",
                    NeedsPersonReason.AuthRejected to "Did not accept the sign-in",
                    NeedsPersonReason.KeyNotKnown to "Does not know this phone yet",
                    NeedsPersonReason.KeyUnreadable to "This phone's key cannot be read",
                )) assertEquals(
                Status(words, statusApprBadgeFg),
                MachineState.NeedsPerson(reason).status(),
            )
            assertEquals(listOf(changed), MachineState.NeedsPerson(changed).warnings())
            val both = listOf(changed, changed.copy(address = Address("fallback", 22)))
            assertEquals(both, connected.copy(changedHostKeys = both).warnings())
        }

    @Test
    fun sessionStatesAndRequestKinds() =
        with(ColorTokens) {
            val expected =
                mapOf(
                    SessionState.WORKING to Status("Working", statusWorking),
                    SessionState.ERROR to Status("Error", statusError),
                    SessionState.DONE to Status("Done", statusDone),
                    SessionState.IDLE to Status("Idle", textMuted),
                    SessionState.STOPPED to Status("Stopped", textMuted),
                    SessionState.NEEDS_YOU to Status("Needs you", statusApprBadgeFg),
                )
            for (state in SessionState.entries) assertEquals(
                expected[state],
                session(state).status(),
            )
            for ((kind, word) in
                mapOf(
                    "approval" to "Approval",
                    "question" to "Question",
                    "trust" to "Trust",
                    "other" to "Request",
                )) {
                val row = SessionRow("s", session(SessionState.NEEDS_YOU, 1, kind), "app")
                assertEquals(Status("Needs you: $word", statusApprBadgeFg), row.status)
                assertEquals(100L, row.at)
            }
        }

    @Test
    fun aRowSaysTheLineOfTheServerAndOtherwiseWhatTheAppKnows() {
        fun row(session: EntityData.Session) = SessionRow("s", session, "app")
        val told = SessionLine(SessionLineKind.REQUEST, "Wants to run\ngit push")
        val waiting = session(SessionState.NEEDS_YOU, kind = "approval")
        assertEquals("Wants to run git push", row(waiting.copy(line = told)).sentence)
        assertEquals(
            "\u2068New session\u2069, app, agent, Needs you: Approval, Wants to run\ngit push",
            row(waiting.copy(line = told)).label("agent"),
        )
        for ((kind, words) in
            mapOf(
                "approval" to "Asks for an approval",
                "question" to "Has a question for you",
                "trust" to "Asks if you trust the folder",
                "secret" to "Asks for a secret",
                "other" to "Needs you",
                null to "Needs you",
            )) assertEquals(words, row(session(SessionState.NEEDS_YOU, kind = kind)).sentence)
        assertEquals("Failed", row(session(SessionState.ERROR)).sentence)
        val working = session(SessionState.WORKING)
        assertNull(row(working).sentence)
        assertEquals(
            "In the background: a build",
            row(working.copy(hold = SessionHold("a build", 1))).sentence,
        )
        for (quiet in
            listOf(SessionState.DONE, SessionState.IDLE, SessionState.STOPPED)) assertNull(
            row(session(quiet)).sentence
        )
    }

    @Test
    fun aRowHasOneMark() {
        fun mark(state: SessionState, unread: Boolean = false) =
            SessionRow("s", session(state).copy(unread = unread), "app").mark
        assertEquals(RowMark.NEEDS_YOU, mark(SessionState.NEEDS_YOU, true))
        assertEquals(RowMark.WORKING, mark(SessionState.WORKING, true))
        assertEquals(RowMark.NEW, mark(SessionState.ERROR, true))
        assertEquals(RowMark.TIME, mark(SessionState.DONE))
    }

    @Test
    fun orderedByActivityThenId() {
        val title = "😀".repeat(200)
        val directory =
            snapshot(
                "old" to session(SessionState.DONE, 1, "question"),
                "b" to session(SessionState.NEEDS_YOU, 2, "approval", title + "extra"),
                "a" to session(SessionState.WORKING, 2).copy(project = "gone"),
                "project" to EntityData.Project("work", "path", null),
            )
        val rows = directory.sessions()
        assertEquals(listOf("a", "b", "old"), rows.map { it.id })
        assertEquals(
            "\u2068New session\u2069, Unknown folder, agent, Working",
            rows.first().label("agent"),
        )
        assertEquals(
            "\u2068$title\u2069, work, Human name, Needs you: Approval",
            rows[1].label("Human name"),
        )
        assertEquals(1L, rows.last().at)
    }

    @Test
    fun shortTimes() {
        val now = Instant.parse("2026-03-19T08:00:00Z").toEpochMilli()
        for ((minutes, text) in
            mapOf(
                -1 to "now",
                0 to "now",
                5 to "5m",
                180 to "3h",
                2880 to "2d",
                10080 to "12 Mar",
                525600 to "19 Mar 2025",
            )) {
            assertEquals(text, ago(now - minutes * 60000L, now, ZoneOffset.UTC))
        }
    }

    @Test
    fun daysInWords() {
        val now = Instant.parse("2026-03-19T08:00:00Z").toEpochMilli()
        for ((hours, text) in
            mapOf(
                -1 to "today",
                7 to "today",
                9 to "yesterday",
                72 to "3 days ago",
                7 * 24 to "last week",
                14 * 24 to "5 Mar",
                365 * 24 to "19 Mar 2025",
            )) {
            assertEquals(text, daysAgo(now - hours * 3_600_000L, now, ZoneOffset.UTC))
        }
    }
}
