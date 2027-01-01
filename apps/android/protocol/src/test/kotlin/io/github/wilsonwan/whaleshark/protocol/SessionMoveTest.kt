package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class SessionMoveTest {
    private val methods = ExportedExamples.table("methods")
    private val offer = methods.obj("sessions.expectMove").objects("result").first()
    private val params = methods.obj("sessions.expectMove").objects("params").first()
    private val computer = params.str("computer")
    private val session = params.str("session")
    private val ticket = offer.str("ticket")

    @Test
    fun proposalsAreOptionalAndAcceptanceRequiresTheComputer() {
        val id = "ae2f90ac-1772-4d05-839c-b6208e9c2442"
        val wanted = MoveChoice("codex", null, null, PermissionMode.ASK)
        assertEquals(
            JsonPrimitive(id),
            SessionMoves.decide(session, id, "accept", computer).params["id"],
        )
        assertThrows(IllegalArgumentException::class.java) {
            SessionMoves.decide(session, id, "accept")
        }
        assertNull(SessionMoves.start(session, computer, ticket, true).params["proposal"])
        assertEquals(
            JsonPrimitive(id),
            SessionMoves.start(session, computer, ticket, true, proposal = id).params["proposal"],
        )
        assertNull(SessionMoves.expect(computer, session, "p", wanted, true, 1).params["resume"])
        assertEquals(
            JsonPrimitive(true),
            SessionMoves.expect(computer, session, "p", wanted, true, 1, resume = true)
                .params["resume"],
        )
        val fields =
            Fields(
                kotlinx.serialization.json.JsonObject(
                    mapOf(
                        "reason" to JsonPrimitive("More space"),
                        "id" to JsonPrimitive(id),
                        "state" to JsonPrimitive("offered"),
                    )
                ),
                "proposal",
            )
        assertEquals(MoveProposal(id, "More space", null, "offered"), readMoveProposal(fields))
    }

    @Test
    fun aTicketIsForOneComputerAndOneSession() {
        val choice = MoveChoice("codex", null, null, PermissionMode.ASK)
        fun ask(bytes: Long, wanted: MoveChoice = choice) =
            SessionMoves.expect(computer, session, "p", wanted, false, bytes)
        val call = ask(MAX_SESSION_MOVE_BYTES)
        assertEquals(JsonNull, call.params.obj("wanted")["model"])
        assertEquals(choice, (call.method.result(offer) as MoveTicket).chosen)
        val enabled =
            choice.copy(agent = "claudecode", model = "large", fast = true, ultracode = true)
        val wanted = ask(1, enabled).params.obj("wanted")
        assertEquals(JsonPrimitive(true), wanted["fast"])
        assertEquals(JsonPrimitive(true), wanted["ultracode"])
        assertEquals(
            enabled,
            (call.method.result(offer.with("chosen", wanted)) as MoveTicket).chosen,
        )
        for (size in listOf(-1L, MAX_SESSION_MOVE_BYTES + 1)) assertThrows(
            IllegalArgumentException::class.java
        ) {
            ask(size)
        }
        for (bad in
            listOf(choice.copy(agent = "!"), choice.copy(thinkingLevel = "high"))) assertThrows(
            IllegalArgumentException::class.java
        ) {
            ask(1, bad)
        }
        for (bad in listOf(ticket.drop(1), ticket.uppercase(), "")) {
            assertThrows(IllegalArgumentException::class.java) {
                SessionMoves.start(session, computer, bad, true)
            }
            assertThrows(JsonReadException::class.java) {
                call.method.result(offer.with("ticket", bad))
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            SessionMoves.start(session, "bad", ticket, false)
        }
        assertThrows(IllegalArgumentException::class.java) { SessionMoves.reclaim("") }
    }

    @Test
    fun inspectionDistinguishesMissingBranchesFromZero() {
        val inspect = SessionMoves.inspect(session).method
        val ready = methods.obj(inspect.name).objects("result").first { it.str("state") == "ready" }
        assertNull((inspect.result(ready) as MovePreview).stays.branches)
        for (count in listOf(0L, 2L)) {
            val stays = ready.obj("stays").with("branches", JsonPrimitive(count))
            val preview = inspect.result(ready.with("stays", stays)) as MovePreview
            assertEquals(count, preview.stays.branches)
        }
    }

    @Test
    fun eachSideKnowsItsOwnRefusals() {
        val inspect = SessionMoves.inspect(session).method
        val expect = SessionMethods.readers.getValue("sessions.expectMove")
        val preview = methods.obj(inspect.name).objects("result")
        val problems =
            preview
                .map { inspect.result(it) }
                .filterIsInstance<MovePreview>()
                .mapNotNull { it.repository?.problem }
        assertEquals(2, problems.size)
        val offers = methods.obj(expect.name).objects("result")
        assertEquals(9, preview.map { inspect.result(it) }.filterIsInstance<MoveRefused>().size)
        assertEquals(5, offers.map { expect.result(it) }.filterIsInstance<MoveRefused>().size)
        assertThrows(JsonReadException::class.java) { inspect.result(offers[1]) }
        assertThrows(JsonReadException::class.java) {
            expect.result(preview.first { it.str("state") == "refused" })
        }
        assertThrows(JsonReadException::class.java) {
            inspect.result(preview.first().with("bytes", JsonPrimitive(-1)))
        }
    }

    @Test
    fun aReconnectedAppSeesTheStepAndTheNewSession() {
        val rows = methods.obj("sessions.get").objects("result")
        val moves = rows.mapNotNull {
            (SessionMethods.get.result(it).sessions.single().data as EntityData.Session).move
        }
        assertEquals(
            MoveStep.entries,
            moves.filterIsInstance<SessionMove.Progress>().map { it.step },
        )
        assertTrue(moves[3] is SessionMove.Unknown)
        assertEquals(MoveReason.SIZE, (moves[4] as SessionMove.Failed).reason)
        assertTrue(moves.last() is SessionMove.Done)
        val sending =
            rows
                .first { "sending" in it.toString() }
                .objects("sessions")
                .single()
                .obj("data")
                .obj("move")
        for (bytes in listOf(-1L, 10001L, MAX_SESSION_MOVE_BYTES + 1)) assertThrows(
            JsonReadException::class.java
        ) {
            readSessionMove(Fields(sending.with("bytes", JsonPrimitive(bytes)), "move"))
        }
    }

    @Test
    fun bothLinesKeepTheOtherSessionAndBadLinesRemainUnknown() {
        val items = itemExamples.filter { it.str("kind") == "session-move" }
        assertEquals(
            MoveDirection.entries,
            items.map { (it.item().content as ItemContent.SessionMove).direction },
        )
        for (raw in items) {
            val line = raw.item().content as ItemContent.SessionMove
            assertEquals(raw.str("session"), line.session)
            assertEquals(raw.str("computer"), line.computer.computer)
            assertEquals(raw.str("name"), line.computer.name)
            assertEquals(raw.flag("code"), line.code)
            for (key in listOf("name", "session", "computer", "direction", "code")) {
                val item = raw.with(key, "").item()
                assertEquals(ItemContent.Unknown, item.content)
            }
        }
    }
}
