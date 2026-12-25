package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.AccessOutcome
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** Why a computer could not be connected. */
sealed interface Problem {
    /** [message] says more to the person, when there is more to say. */
    data class Unreachable(val message: String? = null) : Problem

    data object OtherKey : Problem

    /** This phone could not keep the connection. [message] says why. */
    data class NotSaved(val message: String) : Problem

    /** The device that answered is not connected to it. */
    data object NotConnected : Problem

    /** It was to let this device in, and did not. */
    data object NotLetIn : Problem
}

data class ProblemAt(val computer: String, val problem: Problem)

enum class Ending {
    CONNECTED,
    /** Nothing is left to ask for. The problems say why. */
    PROBLEMS,
    REFUSED,
    /** The person saw another number on the other device, or none. */
    NOT_SAME,
    EXPIRED,
    /** The connections that carried the request are gone. */
    LOST,
    NOT_CONNECTED,
    OLD_SERVERS,
    /** This phone's key cannot be read. */
    NO_KEY,
}

sealed interface ConnectStep {
    data object Trying : ConnectStep

    data object Connecting : ConnectStep

    /** The [number] is there once another device answers the exchange. */
    data class Asking(val number: String? = null) : ConnectStep

    /**
     * A server says that this device was let in. Only the person can tell whether that came from
     * the device they pressed it on, so nothing is trusted before they compared the number here
     * too.
     */
    data class Comparing(val number: String) : ConnectStep

    data class Ended(val end: Ending) : ConnectStep
}

data class ConnectState(
    val step: ConnectStep,
    /** The names of the computers that are not connected yet and are asked for. */
    val waiting: List<String>,
    val connected: List<ListedComputer> = emptyList(),
    val problems: List<ProblemAt> = emptyList(),
)

sealed interface JoinResult {
    /** [connection] is the app's id of it. */
    data class Joined(val connection: String) : JoinResult

    data object NoAccess : JoinResult

    data object OtherKey : JoinResult

    data class Unreachable(val message: String? = null) : JoinResult

    data class NotSaved(val message: String) : JoinResult
}

/** What this device asks with, and how it gets in. */
interface Entrance {
    /** Base64 of the public key and the name, or null when there is no key. */
    suspend fun device(): Device?

    /**
     * Connects with this device's own key. Without [letIn] it only uses host keys that this device
     * knew before. With it, the person compared a number that covers those of [computer].
     */
    suspend fun join(computer: ListedComputer, letIn: Boolean): JoinResult

    data class Device(val name: String, val key: String)
}

/**
 * Connects to [computers] of the list: at once to one that this device knows and gets in at, and to
 * any other by asking the devices that are connected there, so that the person compares a number on
 * both first. Use it on one thread, which [outside] runs on too.
 */
class Connecting
internal constructor(
    val computers: List<ListedComputer>,
    private val links: ComputerLinks,
    private val entrance: Entrance,
    private val outside: CoroutineScope,
    private val now: () -> Long,
    private val joined: (connection: String, ListedComputer) -> Unit,
) {
    private val scope =
        CoroutineScope(outside.coroutineContext + SupervisorJob(outside.coroutineContext.job))
    private var left = computers
    private val mutableState =
        MutableStateFlow(ConnectState(ConnectStep.Trying, computers.map { it.name }))
    val state: StateFlow<ConnectState> = mutableState.asStateFlow()

    /** Whether the person was shown that another device is asked. */
    var hasAsked = false
        private set

    private var request: Request? = null

    init {
        scope.launch { begin() }
    }

    /** The person's answer while [ConnectStep.Comparing]. */
    fun compared(same: Boolean) {
        request?.compared(same)
    }

    fun close() {
        request?.stop()
        scope.cancel()
    }

    private fun show(step: ConnectStep, change: ConnectState.() -> ConnectState = { this }) {
        mutableState.value = state.value.change().copy(step = step, waiting = left.map { it.name })
    }

    private fun end(change: ConnectState.() -> ConnectState) {
        val problems = state.value.change().problems
        show(
            ConnectStep.Ended(if (problems.isEmpty()) Ending.CONNECTED else Ending.PROBLEMS),
            change,
        )
    }

    private suspend fun join(
        among: List<ListedComputer>,
        letIn: Boolean,
    ): ConnectState.() -> ConnectState {
        val results = among.map { scope.async { it to entrance.join(it, letIn) } }.awaitAll()
        val connected = mutableListOf<ListedComputer>()
        val problems = mutableListOf<ProblemAt>()
        for ((computer, result) in results) {
            val problem =
                when (result) {
                    is JoinResult.Joined -> null
                    JoinResult.NoAccess -> if (letIn) Problem.NotLetIn else continue
                    JoinResult.OtherKey -> Problem.OtherKey
                    is JoinResult.Unreachable -> Problem.Unreachable(result.message)
                    is JoinResult.NotSaved -> Problem.NotSaved(result.message)
                }
            if (problem != null) problems += ProblemAt(computer.name, problem)
            if (result is JoinResult.Joined) {
                connected += computer
                joined(result.connection, computer)
            }
            left = left - computer
        }
        return { copy(connected = this.connected + connected, problems = this.problems + problems) }
    }

    private suspend fun begin() {
        val change = join(left, letIn = false)
        if (left.isEmpty()) return end(change)
        hasAsked = true
        show(ConnectStep.Asking(), change)
        val device = entrance.device() ?: return show(ConnectStep.Ended(Ending.NO_KEY))
        request = Request(left, device).also { it.start() }
    }

    private inner class Request(
        private val asked: List<ListedComputer>,
        device: Entrance.Device,
    ) {
        private val opening =
            AccessOpening(
                Access.random(),
                device.key,
                device.name,
                asked.map { AccessOpening.Asked(it.id, it.hostKeys) },
            )
        private val commitment = opening.commitment()

        /** The id of the request at each connection, or null until its server gave one. */
        private val carriers = linkedMapOf<ComputerLink, String?>()
        private var heardEarly = emptyList<Pair<ComputerLink, Access.Heard>>()
        private var value: String? = null
        private var over = false
        private var answer: ((Boolean) -> Unit)? = null
        private var stops = emptyList<() -> Unit>()
        private var stopComparing: () -> Unit = {}

        private val deadline = now() + Access.lifetime.inWholeMilliseconds
        private val askingTimer = scope.launch {
            delay(Access.lifetime)
            finish(Ending.EXPIRED)
        }

        private fun hasEnded(): Boolean {
            if (!over && now() >= deadline) finish(Ending.EXPIRED)
            return over
        }

        fun start() {
            stops = listOf(links.onChange(::look), links.onAsked(::hear))
            val initial = links.all()
            for (link in initial) carriers[link] = null
            for (link in initial) carry(link)
            look()
        }

        fun compared(same: Boolean) {
            answer?.invoke(same)
        }

        fun stop(except: ComputerLink? = null) {
            stopComparing()
            if (over) return
            over = true
            askingTimer.cancel()
            stops.forEach { it() }
            for ((link, id) in carriers.toList()) if (id != null && link !== except)
                takeBack(link, id)
        }

        /** It outlives this attempt, which is over when the person closes it. */
        private fun takeBack(link: ComputerLink, id: String) {
            outside.launch { link.request(Access.cancel(id)) }
        }

        private fun look() {
            if (hasEnded()) return
            val open = links.all()
            carriers.keys.retainAll { it in open }
            if (carriers.isNotEmpty()) return
            val end =
                when {
                    open.isNotEmpty() || value != null -> Ending.LOST
                    links.hasOld() -> Ending.OLD_SERVERS
                    else -> Ending.NOT_CONNECTED
                }
            finish(end)
        }

        private fun finish(end: Ending) {
            stop()
            show(ConnectStep.Ended(end))
        }

        private fun carry(link: ComputerLink) {
            outside.launch {
                if (hasEnded() || link !in carriers) return@launch
                val id = link.request(Access.ask(commitment, asked.map { it.id }))
                if (id == null) {
                    carriers -= link
                    return@launch look()
                }
                if (hasEnded()) return@launch takeBack(link, id)
                if (link !in carriers) return@launch
                carriers[link] = id
                value?.let { open(link, it) }
                val (waited, others) = heardEarly.partition { it.first === link }
                heardEarly = others
                for ((_, heard) in waited) hear(link, heard)
            }
        }

        private fun open(link: ComputerLink, value: String) {
            val id = carriers[link] ?: return
            scope.launch { link.request(Access.open(id, value, opening)) }
        }

        private fun hear(link: ComputerLink, heard: Access.Heard) {
            if (hasEnded() || link !in carriers) return
            val id = carriers[link]
            if (id == null) {
                heardEarly = heardEarly + (link to heard)
                return
            }
            if (id != heard.request) return
            when (heard) {
                is Access.Heard.Offered -> {
                    if (value != null) return
                    value = heard.value
                    show(ConnectStep.Asking(opening.number(heard.value)))
                    for (carrier in carriers.keys.toList()) open(carrier, heard.value)
                }
                is Access.Heard.Ended -> ended(link, heard.outcome)
            }
        }

        private fun ended(link: ComputerLink, outcome: AccessOutcome) {
            val letIn = outcome.letIn
            val number = (state.value.step as? ConnectStep.Asking)?.number
            if (letIn == true && number == null) return
            if (letIn == null) {
                carriers -= link
                if (carriers.isEmpty()) finish(Ending.EXPIRED)
                return
            }
            stop(link)
            fun isTold(id: String, reason: String) =
                outcome.problems.any {
                    it.id == id && it.reason == reason
                }
            val named =
                asked
                    .filter {
                        it.id !in outcome.done && (letIn || isTold(it.id, AccessOutcome.OTHER_KEY))
                    }
                    .map {
                        ProblemAt(
                            it.name,
                            when {
                                isTold(it.id, AccessOutcome.OTHER_KEY) -> Problem.OtherKey
                                isTold(it.id, AccessOutcome.FAILED) -> Problem.NotLetIn
                                else -> Problem.NotConnected
                            },
                        )
                    }
            val change: ConnectState.() -> ConnectState = { copy(problems = problems + named) }
            if (!letIn) {
                val end = if (named.isEmpty()) Ending.REFUSED else Ending.PROBLEMS
                return show(ConnectStep.Ended(end), change)
            }
            val opened = asked.filter { it.id in outcome.done }
            left = opened
            if (opened.isEmpty() || number == null) return end(change)
            compare(link) { same ->
                if (!same) return@compare show(ConnectStep.Ended(Ending.NOT_SAME))
                show(ConnectStep.Connecting)
                scope.launch { end(join(opened, letIn = true)) }
            }
            show(ConnectStep.Comparing(number), change)
        }

        private fun compare(link: ComputerLink, then: (Boolean) -> Unit) {
            fun giveUp(end: Ending) {
                stopComparing()
                show(ConnectStep.Ended(end))
            }
            val timer: Job = scope.launch {
                delay(Access.lifetime)
                giveUp(Ending.EXPIRED)
            }
            val stopLinks = links.onChange { if (link !in links.all()) giveUp(Ending.LOST) }
            stopComparing = {
                stopComparing = {}
                answer = null
                stopLinks()
                timer.cancel()
            }
            answer = { same ->
                stopComparing()
                then(same)
            }
        }
    }
}
