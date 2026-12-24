package io.github.wilsonwan.whaleshark.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccessTest {
    private val events = ExportedExamples.table("events")
    private val methods = ExportedExamples.table("methods")

    private fun opening(example: kotlinx.serialization.json.JsonObject) =
        AccessOpening.read(Fields(example.obj("opening"), "opening"))

    @Test
    fun theExportedExchangesGiveTheSameCommitmentAndNumber() {
        val examples = ExportedExamples.root.objects("accessNumbers")
        assertEquals(6, examples.size)
        for (example in examples) {
            val opening = opening(example)
            val says = example.str("says")
            assertEquals(says, example.obj("opening"), opening.json())
            assertEquals(says, example.str("commitment"), opening.commitment())
            assertEquals(says, example.str("number"), opening.number(example.str("value")))
        }
    }

    @Test
    fun everythingInAnOpeningChangesItsCommitment() {
        val one = opening(ExportedExamples.root.objects("accessNumbers").first())
        val computer = one.computers.single()
        val all =
            listOf(
                one,
                one.copy(random = Access.random()),
                one.copy(key = Access.random()),
                one.copy(name = "Pixel 7"),
                one.copy(
                    computers = listOf(computer.copy(id = "00000000-0000-4000-8000-000000000000"))
                ),
                one.copy(
                    computers = listOf(computer.copy(hostKeys = listOf(ListedKey("ssh-rsa", "AA"))))
                ),
                one.copy(computers = listOf(computer, computer)),
            )
        assertEquals(all.size, all.map { it.commitment() }.toSet().size)
        assertNotEquals(Access.random(), Access.random())
        assertEquals(44, Access.random().length)
    }

    @Test
    fun theCallsAreAsInTheExamples() {
        val example = ExportedExamples.root.objects("accessNumbers").first()
        val opening = opening(example)
        val value = example.str("value")
        val ids = opening.computers.map { it.id }
        val request = methods.obj("access.open").objects("params").single().str("request")
        val answers =
            listOf(AccessOutcome(true, ids), AccessOutcome(false)).map {
                Access.answer(request, it)
            }
        val calls =
            listOf(
                Access.ask(opening.commitment(), ids),
                Access.open(request, value, opening),
                Access.cancel(request),
                Access.subscribe(),
                Access.offer(request, value),
                Access.agree(opening.commitment(), value),
            ) + answers
        for ((name, same) in calls.groupBy { it.method.name }) {
            val exported = methods.obj(name)
            assertEquals(name, exported.objects("params"), same.map { it.params })
            for (result in exported.objects("result")) same.first().method.result(result)
        }
    }

    @Test
    fun theEventsAreRead() {
        val waiting =
            events.objects(Access.CHANGED).map { Access.changed(Event(Access.CHANGED, it)) }
        assertEquals(listOf(0, 2), waiting.map { it?.size })
        assertNull(waiting[1]!![0].opened)
        assertEquals("Pixel 6", waiting[1]!![1].opened?.opening?.name)
        val offered = Event(Access.OFFERED, events.objects(Access.OFFERED).single())
        assertEquals(
            offered.data.str("value"),
            (Access.heard(offered) as Access.Heard.Offered).value,
        )
        val ends =
            events.objects(Access.ENDED).map {
                (Access.heard(Event(Access.ENDED, it)) as Access.Heard.Ended).outcome
            }
        assertEquals(listOf(true, false, null), ends.map { it.letIn })
        assertEquals(AccessOutcome.NOT_CONNECTED, ends.first().problems.single().reason)
        assertNull(Access.heard(Event(Access.CHANGED, offered.data)))
    }

    @Test
    fun lettingInGivesTheReasonOfAFailure() {
        val example = methods.obj("phones.letIn")
        val params = example.objects("params").last()
        val call = Phones.letIn(params.str("key"), params.str("name"), params.str("by"))
        assertEquals(params, call.params)
        assertEquals(
            listOf(null, "/home/sam/.ssh/authorized_keys is read-only."),
            example.objects("result").map { call.method.result(it).problem },
        )
    }
}
