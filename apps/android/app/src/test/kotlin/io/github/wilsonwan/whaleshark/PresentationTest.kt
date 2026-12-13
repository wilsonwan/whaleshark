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
    fun connectionStatesAndWarnings() =
        with(ColorTokens) {
            val address = Address("box.ts.net", 22)
            val changed = NeedsPersonReason.HostKeyChanged(address, "stored", "offered")
            val cases =
                mapOf(
                    MachineState.Idle to Status("Not connected", textMuted),
                    MachineState.Connecting(true) to Status("Connecting…", statusWorking),
                    connected to Status("Connected · 1.2.3", statusDone),
                    MachineState.Reconnecting(3001, "down\nagain") to
                        Status("Reconnecting in 3 s · down again", statusWorking),
                    MachineState.NotInstalled(NotInstalledReason.Missing, 0) to
                        Status("Whaleshark is not installed", statusError),
                    MachineState.NotInstalled(NotInstalledReason.Old, 0) to
                        Status("The server needs an update", statusError),
                    MachineState.NotRunning(0) to Status("The server is not running", statusError),
                    MachineState.Incompatible(connected.app, 3) to
                        Status("Needs an update: the server speaks protocol 3", statusError),
                    MachineState.Failed("box.ts.net could not be found.", 0) to
                        Status("box.ts.net could not be found.", statusError),
                )
            for ((state, status) in cases) assertEquals(status, state.status(1000))
            for ((reason, words) in
                mapOf(
                    NeedsPersonReason.HostKeyUnknown(address) to "unknown host key",
                    changed to "changed host key",
                    NeedsPersonReason.SignInNeeded to "sign-in needed",
                    NeedsPersonReason.AuthRejected to "sign-in rejected",
                    NeedsPersonReason.KeyUnreadable to "phone key unreadable",
                )) assertEquals(
                Status("Needs you · $words", statusApprBadgeFg),
                MachineState.NeedsPerson(reason).status(0),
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
            "\u2068New session\u2069, Unknown project, agent, Working",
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
}
