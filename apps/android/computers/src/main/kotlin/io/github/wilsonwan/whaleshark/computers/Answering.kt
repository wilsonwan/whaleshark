package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.AccessOutcome
import io.github.wilsonwan.whaleshark.protocol.AccessRequest
import io.github.wilsonwan.whaleshark.protocol.Phones
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The most devices that show at once. Others wait until one of these is answered. */
const val MAX_CARDS = 3

/**
 * The most requests this app takes part in within [Access.lifetime]. It bounds how often a computer
 * in between could try for a certain number.
 */
const val MAX_EXCHANGES = 8

private val OTHER_DEVICE_AGREES_WITHIN = 1.seconds

/** A device that asks the person of this app to be let in. */
data class AccessCard(
    val id: String,
    val name: String,
    val number: String,
    /** The names of the computers this app can let it in at. */
    val computers: List<String>,
    val step: Step = Step.ASKED,
    /** Why a computer did not let it in, after the person said yes. */
    val problems: List<Failure> = emptyList(),
    val targets: List<String> = emptyList(),
) {
    enum class Step {
        ASKED,
        LETTING_IN,
        FAILED,
    }

    data class Failure(val computer: String, val message: String)
}

/**
 * Lets devices in at the computers this app is connected to, once the person said so. Use it on one
 * thread, which [scope] runs on too. [now] is in milliseconds and never goes back.
 */
class Answering
internal constructor(
    private val links: ComputerLinks,
    private val scope: CoroutineScope,
    private val app: () -> String,
    private val now: () -> Long,
) {
    private inner class Heard(val commitment: String, val computers: List<String>) {
        /** The id of the request at each connection that carries it. */
        var carriers = emptyMap<ComputerLink, String>()
        var opened: AccessRequest.Opened? = null

        /** The value that stands at each computer. */
        val standing = mutableMapOf<String, String>()
        val offered = mutableSetOf<ComputerLink>()
        val own = Access.random()
        var card: AccessCard? = null
        var opening: AccessOpening? = null
        var over = false
        var working = false
        var again = false

        val gone
            get() = over || heard[commitment] !== this
    }

    private val heard = linkedMapOf<String, Heard>()
    private var begun = emptyList<Long>()
    private val shown = MutableStateFlow(emptyList<AccessCard>())

    /** The oldest first. */
    val cards: StateFlow<List<AccessCard>> = shown.asStateFlow()

    private val stop = links.onChange(::look)

    private fun publish() {
        shown.value = heard.values.mapNotNull { it.card }.take(MAX_CARDS)
    }

    private fun mayBegin(): Boolean {
        begun = begun.filter { it > now() - Access.lifetime.inWholeMilliseconds }
        if (begun.size >= MAX_EXCHANGES) return false
        begun = begun + now()
        return true
    }

    private fun linkTo(id: String) = links.all().find { it.computer?.id == id }

    internal fun look() {
        val carried = linkedMapOf<String, LinkedHashMap<ComputerLink, AccessRequest>>()
        for (link in links.all()) for (request in link.requests) {
            carried.getOrPut(request.commitment) { linkedMapOf() }[link] = request
        }
        heard.values.removeAll { one ->
            one.commitment !in carried &&
                one.card?.step != AccessCard.Step.LETTING_IN &&
                one.card?.step != AccessCard.Step.FAILED
        }
        for ((commitment, by) in carried) {
            val computers = by.values.first().computers
            var one = heard[commitment]
            if (one == null) {
                if (computers.none { linkTo(it) != null } || !mayBegin()) continue
                one = Heard(commitment, computers).also { heard[commitment] = it }
            }
            one.carriers = by.mapValues { (_, request) -> request.request }
            if (one.opened == null) one.opened = by.values.firstNotNullOfOrNull { it.opened }
            work(one)
        }
        publish()
    }

    private fun work(one: Heard) {
        if (one.over || one.card != null) return
        if (one.working) {
            one.again = true
            return
        }
        one.working = true
        scope.launch {
            do {
                one.again = false
                takePart(one)
            } while (one.again && !one.over && one.card == null)
            one.working = false
        }
    }

    private suspend fun agree(one: Heard, id: String): String? {
        val agreed = linkTo(id)?.request(Access.agree(one.commitment, one.own)) ?: return null
        one.standing[id] = agreed
        return agreed
    }

    private suspend fun takePart(one: Heard) {
        val missing = one.computers.filter { linkTo(it) != null && it !in one.standing }.sorted()
        if (missing.isNotEmpty()) {
            val value = agree(one, missing.first())
            val others = missing.drop(1)
            if (value != null && value != one.own && others.isNotEmpty())
                delay(OTHER_DEVICE_AGREES_WITHIN)
            coroutineScope { others.map { async { agree(one, it) } }.awaitAll() }
            if (one.gone) return
        }
        one.opened?.let {
            return check(one, it)
        }
        val value = one.standing.values.firstOrNull() ?: return
        for ((link, request) in one.carriers) {
            if (one.offered.add(link)) scope.launch { link.request(Access.offer(request, value)) }
        }
    }

    private suspend fun check(one: Heard, opened: AccessRequest.Opened) {
        val (value, opening) = opened
        val asked = opening.computers.map { it.id }
        if (opening.commitment() != one.commitment || asked != one.computers) {
            one.over = true
            return
        }
        val covers = mutableListOf<String>()
        val others = mutableListOf<String>()
        for ((id, hostKeys) in opening.computers) {
            if (one.standing[id] != value) continue
            val own = linkTo(id)?.computer?.hostKeys ?: continue
            if (own.containsAll(hostKeys)) covers += id else others += id
        }
        if (covers.isEmpty()) {
            if (others.isEmpty()) return
            one.over = true
            val problems = others.map { AccessOutcome.Problem(it, AccessOutcome.OTHER_KEY) }
            return answerAll(one, AccessOutcome(false, problems = problems))
        }
        one.opening = opening
        one.card =
            AccessCard(
                one.commitment,
                opening.name,
                opening.number(value),
                covers.map { linkTo(it)?.computer?.name.orEmpty() },
                targets = covers,
            )
        publish()
    }

    private suspend fun answerAll(one: Heard, outcome: AccessOutcome) = coroutineScope {
        for ((link, request) in one.carriers) launch {
            link.request(Access.answer(request, outcome))
        }
    }

    /** [approve] returns a message for the person on failure. */
    fun approveAt(
        id: String,
        hub: String,
        members: List<String> = emptyList(),
        approve: suspend (AccessOpening) -> String?,
    ) {
        val card = heard[id]?.card ?: return
        if (hub !in card.targets || linkTo(hub) == null) return
        admit(id, listOf(hub), card.targets.filter { it in members && it != hub }) { _, opening ->
            approve(opening)
        }
    }

    /** The person's answer to the card [id]. */
    fun answer(id: String, letIn: Boolean) {
        val one = heard[id] ?: return
        val card = one.card?.takeIf { it.step == AccessCard.Step.ASKED } ?: return
        if (!letIn) {
            finish(one)
            publish()
            scope.launch { answerAll(one, AccessOutcome(false)) }
            return
        }
        admit(id, card.targets) { target, opening ->
            val result = linkTo(target)?.request(Phones.letIn(opening.key, opening.name, app()))
            if (result == null) "It is not connected now." else result.problem
        }
    }

    private fun admit(
        id: String,
        targets: List<String>,
        viaHub: List<String> = emptyList(),
        approve: suspend (String, AccessOpening) -> String?,
    ) {
        val one = heard[id] ?: return
        val card = one.card?.takeIf { it.step == AccessCard.Step.ASKED } ?: return
        val opening = one.opening ?: return
        one.card = card.copy(step = AccessCard.Step.LETTING_IN)
        publish()
        scope.launch {
            val failures =
                targets
                    .map { target ->
                        async {
                            val name = card.computers[card.targets.indexOf(target)]
                            approve(target, opening)?.let { target to AccessCard.Failure(name, it) }
                        }
                    }
                    .awaitAll()
                    .filterNotNull()
                    .toMap()
            val done = if (failures.isEmpty()) targets + viaHub else targets - failures.keys
            complete(one, card, done, failures)
        }
    }

    private suspend fun complete(
        one: Heard,
        card: AccessCard,
        done: List<String>,
        failures: Map<String, AccessCard.Failure>,
    ) {
        val problems =
            one.computers
                .filter { it !in done }
                .map {
                    AccessOutcome.Problem(
                        it,
                        if (it in failures) AccessOutcome.FAILED else AccessOutcome.NOT_CONNECTED,
                    )
                }
        answerAll(one, AccessOutcome(true, done, problems))
        if (failures.isEmpty()) finish(one)
        else
            one.card = card.copy(step = AccessCard.Step.FAILED, problems = failures.values.toList())
        publish()
    }

    private fun finish(one: Heard) {
        one.over = true
        one.card = null
    }

    /** Takes away a card that says what went wrong. */
    fun dismiss(id: String) {
        val one = heard[id]?.takeIf { it.card?.step == AccessCard.Step.FAILED } ?: return
        finish(one)
        look()
    }

    internal fun close() {
        stop()
        heard.clear()
        publish()
    }
}
