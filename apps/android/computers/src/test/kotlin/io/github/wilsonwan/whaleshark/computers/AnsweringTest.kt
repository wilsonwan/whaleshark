package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.AccessOutcome
import io.github.wilsonwan.whaleshark.protocol.AccessRequest
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AnsweringTest {
    private val links = FakeLinks()
    private val carrier = links.add(lathe)
    private var now = 0L

    private class Asking(val opening: AccessOpening) {
        val request =
            AccessRequest(
                opening.name.lowercase().filter { it in "0123456789abcdef" }.padEnd(32, '0'),
                opening.commitment(),
                opening.computers.map { it.id },
            )
    }

    private fun asking(name: String, vararg computers: ListedComputer) =
        Asking(
            AccessOpening(
                Access.random(),
                Access.random(),
                name,
                computers.map { AccessOpening.Asked(it.id, it.hostKeys) },
            )
        )

    private fun test(body: suspend TestScope.(Answering) -> Unit) =
        runTest(UnconfinedTestDispatcher()) {
            body(Answering(links, backgroundScope, { "00000000000a" }) { now })
        }

    private fun show(requests: List<AccessRequest>) {
        carrier.requests = requests
        links.change()
    }

    /**
     * Shows a request as the server does: first closed, and opened once this app gave its value.
     */
    private fun reveal(asking: Asking, opening: AccessOpening = asking.opening): String {
        show(carrier.requests + asking.request)
        val offer = links.of("access.offer").last().params
        assertEquals(JsonPrimitive(asking.request.request), offer["request"])
        val value = offer.getValue("value").jsonPrimitive.content
        show(
            carrier.requests.map {
                if (it == asking.request) it.copy(opened = AccessRequest.Opened(value, opening))
                else it
            }
        )
        return value
    }

    private fun answered(asking: Asking, outcome: AccessOutcome) =
        assertEquals(
            listOf(Access.answer(asking.request.request, outcome).params),
            links.of("access.answer").map { it.params },
        )

    @Test
    fun onlyTheHubInTheCheckedRequestCanApproveItsKeyOnce() = test { answering ->
        val pixel = asking("Pixel", lathe)
        reveal(pixel)
        val card = answering.cards.value.single()
        assertEquals(listOf(lathe.id), card.targets)
        answering.approveAt(card.id, kiln.id) { error("Not asked") }
        answering.approveAt(card.id, lathe.id) {
            assertEquals(pixel.opening, it)
            null
        }
        answering.approveAt(card.id, lathe.id) { error("Already answered") }
        answered(pixel, AccessOutcome(true, listOf(lathe.id)))
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
    }

    @Test
    fun oneApprovalCoversTheCheckedMembersThatOptedIn() = test { answering ->
        links.add(kiln)
        links.add(press)
        val pixel = asking("Pixel", lathe, kiln, press)
        reveal(pixel)
        val card = answering.cards.value.single()
        var approvals = 0
        answering.approveAt(card.id, lathe.id, listOf(kiln.id)) {
            approvals++
            null
        }
        assertEquals(1, approvals)
        answered(
            pixel,
            AccessOutcome(
                true,
                listOf(lathe.id, kiln.id),
                listOf(AccessOutcome.Problem(press.id, AccessOutcome.NOT_CONNECTED)),
            ),
        )
        assertEquals(emptyList<Call>(), links.of("phones.letIn"))
    }

    @Test
    fun bothEndsGetTheSameNumberAndTheKeyIsLetInWhereThisPhoneIsConnected() = test { answering ->
        links.add(kiln)
        val pixel = asking("Pixel", kiln, press)
        val value = reveal(pixel)
        val card = answering.cards.value.single()
        assertEquals("Pixel", card.name)
        assertEquals(pixel.opening.number(value), card.number)
        assertEquals(listOf("Kiln"), card.computers)
        assertEquals(emptyList<Call>(), links.of("phones.letIn"))
        answering.answer(card.id, letIn = true)
        val letIn = links.of("phones.letIn").single()
        assertEquals("Kiln", letIn.computer)
        assertEquals(
            json("key" to pixel.opening.key, "name" to "Pixel", "by" to "00000000000a"),
            letIn.params,
        )
        answered(
            pixel,
            AccessOutcome(
                true,
                listOf(kiln.id),
                listOf(AccessOutcome.Problem(press.id, AccessOutcome.NOT_CONNECTED)),
            ),
        )
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
    }

    @Test
    fun sayingNoLetsNobodyIn() = test { answering ->
        val pixel = asking("Pixel", lathe)
        reveal(pixel)
        answering.answer(answering.cards.value.single().id, letIn = false)
        assertEquals(emptyList<Call>(), links.of("phones.letIn"))
        answered(pixel, AccessOutcome(false))
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
    }

    @Test
    fun takesNoPartForComputersItIsNotConnectedTo() = test { answering ->
        show(listOf(asking("Pixel", kiln).request))
        assertEquals(emptyList<Call>(), links.calls)
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
    }

    @Test
    fun showsNothingWhenTheOpeningIsNotWhatWasCommittedTo() = test { answering ->
        val pixel = asking("Pixel", lathe)
        reveal(pixel, pixel.opening.copy(key = Access.random()))
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
        reveal(asking("Bellows", lathe))
        assertEquals(listOf("Bellows"), answering.cards.value.map { it.name })
    }

    @Test
    fun leavesOutAComputerThatAgreedOnAnotherValue() = test { answering ->
        links.add(kiln).answers["access.agree"] = { json("value" to Access.random()) }
        val pixel = asking("Pixel", lathe, kiln)
        reveal(pixel)
        assertEquals(listOf("Lathe"), answering.cards.value.single().computers)
        assertEquals(2, links.of("access.agree").size)
    }

    @Test
    fun givesAnotherDeviceTimeToAgreeWithEveryComputer() = test {
        val standing = Access.random()
        carrier.answers["access.agree"] = { json("value" to standing) }
        links.add(kiln)
        show(listOf(asking("Pixel", lathe, kiln).request))
        assertEquals(1, links.of("access.agree").size)
        advanceTimeBy(2.seconds)
        assertEquals(2, links.of("access.agree").size)
    }

    @Test
    fun answersByItselfWhereTheHostKeysAreNotTheComputersOwn() = test { answering ->
        val pixel =
            asking("Pixel", lathe.copy(hostKeys = listOf(ListedKey("ssh-ed25519", "OTHER"))))
        reveal(pixel)
        val problems = listOf(AccessOutcome.Problem(lathe.id, AccessOutcome.OTHER_KEY))
        answered(pixel, AccessOutcome(false, problems = problems))
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
        assertEquals(emptyList<Call>(), links.of("phones.letIn"))
    }

    @Test
    fun saysWhatAComputerAnsweredWhenItDidNotLetTheDeviceIn() = test { answering ->
        val reason = "It already lets in 32 devices."
        carrier.answers["phones.letIn"] = { json("state" to "failed", "message" to reason) }
        val pixel = asking("Pixel", lathe)
        reveal(pixel)
        answering.answer(answering.cards.value.single().id, letIn = true)
        val problems = listOf(AccessOutcome.Problem(lathe.id, AccessOutcome.FAILED))
        answered(pixel, AccessOutcome(true, problems = problems))
        show(emptyList())
        val card = answering.cards.value.single()
        assertEquals(AccessCard.Step.FAILED, card.step)
        assertEquals(listOf(AccessCard.Failure("Lathe", reason)), card.problems)
        answering.dismiss(card.id)
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
    }

    @Test
    fun aCardGoesWithItsRequestAndAnAnswerAfterThatDoesNothing() = test { answering ->
        reveal(asking("Pixel", lathe))
        val id = answering.cards.value.single().id
        show(emptyList())
        assertEquals(emptyList<AccessCard>(), answering.cards.value)
        answering.answer(id, letIn = true)
        assertEquals(emptyList<Call>(), links.of("phones.letIn"))
    }

    @Test
    fun neverShowsNorTakesPartInMoreThanAFew() = test { answering ->
        for (index in 1..MAX_EXCHANGES) {
            reveal(asking("Device $index", lathe))
            assertEquals(minOf(index, MAX_CARDS), answering.cards.value.size)
        }
        show(carrier.requests + asking("Device 9", lathe).request)
        assertEquals(MAX_EXCHANGES, links.of("access.agree").size)
        now += Access.lifetime.inWholeMilliseconds + 1
        links.change()
        assertEquals(MAX_EXCHANGES + 1, links.of("access.agree").size)
    }
}
