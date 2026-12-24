package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.HubRoute
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubAdmission
import io.github.wilsonwan.whaleshark.protocol.HubLink
import io.github.wilsonwan.whaleshark.protocol.HubMcp
import io.github.wilsonwan.whaleshark.protocol.HubState
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

private const val MAX_WAY = 8

/** How this phone reaches a computer: the address in use first, and the keys it pinned there. */
class WayThere(val addresses: List<Address>, val hostKeys: List<HostKey>)

/** A connection of this phone. */
class OwnComputer(
    val connection: String,
    /** The id of the server there. Null while the phone does not know it. */
    val computer: String?,
    val name: String,
    val server: MachineLink,
    val way: suspend () -> WayThere,
)

/** Why a computer could not join, and a command that helps. */
data class JoinProblem(val message: String, val command: String? = null)

/** What the open connections tell of the hub, by the computers' ids. */
data class HubPicture(
    val states: Map<String, HubState> = emptyMap(),
    /** The connected computers whose server knows no hub. */
    val old: Set<String> = emptySet(),
    /** The connected computers that can use MCP servers of a hub, and run them as the hub. */
    val withMcp: Set<String> = emptySet(),
    /** The connected computers that can be reached through a hub, and lead there as the hub. */
    val withReach: Set<String> = emptySet(),
    val joining: Set<String> = emptySet(),
    val problems: Map<String, JoinProblem> = emptyMap(),
    /** Where the hub leads this phone, or null while it does not. */
    val way: HubRoute? = null,
)

/**
 * Joins the computers this phone is connected to with the hub that is used on this phone. Use it on
 * one thread, which [scope] runs on too.
 */
class HubComputers(private val scope: CoroutineScope, private val choice: HubChoice) {
    private val open = linkedMapOf<String, Followed>()
    private val mutablePicture = MutableStateFlow(HubPicture())
    val picture: StateFlow<HubPicture> = mutablePicture.asStateFlow()
    private var joining = emptySet<String>()
    private var problems = emptyMap<String, JoinProblem>()

    /** The two connections that each computer was last joined over. */
    private val tried = mutableMapOf<String, Pair<MachineState, MachineState>>()

    /** The connection over which each computer was last asked to be reached through the hub. */
    private val askedToReach = mutableMapOf<String, MachineState>()

    init {
        scope.launch { choice.state.drop(1).collect { look() } }
        scope.launch { choice.inStep.drop(1).collect { look() } }
    }

    fun update(own: List<OwnComputer>) {
        val now = own.associateBy { it.connection }
        for ((id, one) in open.toMap()) {
            val next = now[id]
            if (next?.server !== one.own.server) {
                one.close()
                open -= id
            } else one.own = next
        }
        for ((id, one) in now) if (id !in open) open[id] = Followed(one).also { it.start() }
        look()
    }

    private fun talking() =
        open.values
            .filter { it.state != null && it.own.computer != null }
            .associateBy { checkNotNull(it.own.computer) }

    private fun publish() {
        mutablePicture.value =
            HubPicture(
                talking().mapValues { checkNotNull(it.value.state) },
                open.values.filter { it.old }.mapNotNull { it.own.computer }.toSet(),
                open.values.filter { it.hasMcp }.mapNotNull { it.own.computer }.toSet(),
                open.values.filter { it.hasReach }.mapNotNull { it.own.computer }.toSet(),
                joining,
                problems,
                way(),
            )
    }

    private fun way(): HubRoute? {
        val hub = choice.state.value.used ?: return null
        val reach = choice.state.value.reach
        val one = open.values.find { it.own.computer == hub }
        if (!reach.used || one == null) return null
        val leads = one.state?.reach?.takeIf { it.on }?.computers.orEmpty()
        return HubRoute(one.own.connection, leads - reach.leftOut, reach.leftOut + hub)
    }

    private fun look() {
        val talking = talking()
        cleaned(talking)
        val hub = choice.state.value.used
        if (hub == null) {
            problems = emptyMap()
            tried.clear()
        } else talking[hub]?.let { joinAll(it, hub, talking - hub) }
        reachAll(talking)
        publish()
    }

    /**
     * Switches it on at the hub and at every computer that has the settings as they are here, once
     * for each connection: a computer that ends it later does so because another device says so.
     */
    private fun reachAll(talking: Map<String, Followed>) {
        val hub = choice.state.value.used
        val reach = choice.state.value.reach
        if (hub == null || !reach.used) return askedToReach.clear()
        for ((computer, one) in talking) {
            val state = checkNotNull(one.state)
            val on = if (computer == hub) state.reach?.on else state.reachHere?.on
            if (!one.hasReach || state.hub != hub || on != false) continue
            if (computer in reach.leftOut || !choice.isSame(one.own.connection)) continue
            val connected = checkNotNull(one.connected)
            if (askedToReach.put(computer, connected) === connected) continue
            scope.launch { one.tell(Hub.reach(hub, on = true)) }
        }
    }

    private fun stopReaching(which: (computer: String) -> Boolean) {
        val hub = choice.state.value.used ?: return
        for ((computer, one) in talking()) if (
            which(computer) && one.hasReach && one.state?.hub == hub
        )
            scope.launch { one.tell(Hub.reach(hub, on = false)) }
    }

    /** Lets devices reach the computers through the hub that is used here, or ends that for all. */
    fun letReach(on: Boolean) {
        askedToReach.clear()
        choice.letReach(on)
        if (!on) stopReaching { true }
        look()
    }

    /** Leaves one computer out of that, or takes it in again. */
    fun leaveOut(computer: String, out: Boolean) {
        askedToReach -= computer
        choice.leaveOut(computer, out)
        if (out) stopReaching { it == computer }
        look()
    }

    /** A computer that heard of the change has cleaned up. */
    private fun cleaned(talking: Map<String, Followed>) {
        val earlier = choice.earlier
        choice.cleaned(talking.filterValues { earlier == null || it.state?.hub != earlier }.keys)
    }

    private fun joinAll(hub: Followed, id: String, others: Map<String, Followed>) {
        val state = checkNotNull(hub.state)
        val members = state.members ?: return
        choice.removed = state.removed
        for ((computer, one) in others) {
            val theirs = checkNotNull(one.state)
            if (theirs.hub != id || state.removed.any { it.computer == computer }) continue
            val link = theirs.link
            val joined = members.any { it.computer == computer && it.key == link?.key }
            if (joined && link?.state == HubLink.REACHED) {
                tried -= computer
                problems = problems - computer
                continue
            }
            val pair = checkNotNull(hub.connected) to checkNotNull(one.connected)
            if (computer in joining || tried[computer] == pair) continue
            tried[computer] = pair
            join(computer, again = false)
        }
    }

    /** Joins a computer now. [again] brings back one that the person had removed. */
    fun join(computer: String, again: Boolean) {
        if (computer in joining) return
        joining = joining + computer
        problems = problems - computer
        publish()
        scope.launch {
            val problem = tryToJoin(computer, again)
            joining = joining - computer
            if (problem != null) problems = problems + (computer to problem)
            look()
        }
    }

    private suspend fun tryToJoin(computer: String, again: Boolean): JoinProblem? {
        val id = choice.state.value.used ?: return null
        val hub = talking()[id] ?: return null
        val one = talking()[computer] ?: return null
        return try {
            val key = one.request(Hub.key(id))
            val name = NamedComputer(computer, Hub.nameOf(one.own.name))
            when (val admission = hub.request(Hub.admit(name, key, again))) {
                HubAdmission.Removed -> null
                is HubAdmission.Failed -> JoinProblem(admission.message, admission.command)
                is HubAdmission.Admitted -> {
                    val way = hub.own.way()
                    if (way.hostKeys.isEmpty()) return JoinProblem(NO_KEY)
                    one.request(Hub.join(id, admission.user, addresses(way, admission), keys(way)))
                    null
                }
            }
        } catch (_: NotConnectedException) {
            null
        } catch (_: ConnectionEndedException) {
            null
        } catch (e: CallException) {
            when (val failure = e.failure) {
                is CallFailure.Server -> JoinProblem(cutMessage(serverText(failure.error.message)))
                is CallFailure.Ended -> null
                else -> JoinProblem(UNREADABLE)
            }
        }
    }

    private fun addresses(way: WayThere, admission: HubAdmission.Admitted) =
        (way.addresses
                .filter { ListedAddress.isHost(it.host) }
                .map { ListedAddress(it.host, it.port) } + admission.addresses)
            .distinct()
            .take(MAX_WAY)

    private fun keys(way: WayThere) =
        way.hostKeys
            .map { ListedKey(it.type, Base64.getEncoder().encodeToString(it.blob)) }
            .distinct()
            .take(MAX_WAY)

    /** Makes the hub take nothing more from [computer]. */
    suspend fun remove(computer: NamedComputer): Boolean {
        val hub = choice.state.value.used?.let { talking()[it] } ?: return false
        return hub.tell(Hub.remove(computer))
    }

    /** Makes one change to the MCP servers of the hub, on the [computer] that has to know. */
    suspend fun <T> changeMcp(computer: String, call: SessionCall<T>): SessionResult<T> {
        val one = talking()[computer] ?: return SessionResult.Failure(AWAY)
        return try {
            SessionResult.Success(one.request(call))
        } catch (_: NotConnectedException) {
            SessionResult.Failure(AWAY)
        } catch (_: ConnectionEndedException) {
            SessionResult.Failure(LOST, replyLost = true)
        } catch (e: CallException) {
            when (val failure = e.failure) {
                is CallFailure.Server ->
                    SessionResult.Failure(
                        cutMessage(serverText(failure.error.message)),
                        failure.error.code,
                    )
                is CallFailure.Ended -> SessionResult.Failure(LOST, replyLost = true)
                else -> SessionResult.Failure(UNREADABLE)
            }
        }
    }

    /**
     * Makes [computer] the hub, in place of an earlier one, or turns the hub off for null. What a
     * person removed from the earlier hub stays away from the next one too.
     */
    suspend fun choose(computer: String?) {
        val before = choice.state.value.computer
        if (computer != null && computer == before) return choice.confirm()
        val next = computer?.let { talking()[it] }
        if (next != null)
            for (one in choice.removed) if (one.computer != computer) next.tell(Hub.remove(one))
        if (before != null) {
            val members = talking()[before]?.state?.members.orEmpty()
            val left = members.map { NamedComputer(it.computer, it.name) }
            val hub = NamedComputer(before, nameOf(before))
            choice.leave(before, listOf(hub) + if (computer == null) left else emptyList())
        }
        problems = emptyMap()
        tried.clear()
        askedToReach.clear()
        choice.choose(computer)
    }

    private fun nameOf(computer: String) =
        open.values.find { it.own.computer == computer }?.own?.name.orEmpty()

    private inner class Followed(var own: OwnComputer) {
        var connected: MachineState.Connected? = null
        var state: HubState? = null
        var old = false
        val hasMcp
            get() = connected?.features.orEmpty().contains(HubMcp.FEATURE)

        val hasReach
            get() = connected?.features.orEmpty().contains(Hub.REACH)

        private var jobs = emptyList<Job>()

        fun start() {
            jobs =
                listOf(
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        own.server.events.collect(::receive)
                    },
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        own.server.state.collect(::follow)
                    },
                )
        }

        fun close() = jobs.forEach { it.cancel() }

        private fun follow(now: MachineState) {
            val next = now as? MachineState.Connected
            if (next === connected) return
            connected = next
            state = null
            old = next != null && Hub.FEATURE !in next.features
            if (next != null && !old) scope.launch { subscribe(next) }
            look()
        }

        private suspend fun subscribe(on: MachineState.Connected) {
            val first =
                try {
                    request(Hub.subscribe())
                } catch (_: NotConnectedException) {
                    null
                } catch (_: ConnectionEndedException) {
                    null
                } catch (_: CallException) {
                    null
                }
            if (connected !== on || state != null) return
            state = first
            look()
        }

        private fun receive(event: Event) {
            if (event.name != Hub.CHANGED || connected == null) return
            state = Hub.changed(event) ?: return
            look()
        }

        suspend fun <T> request(call: SessionCall<T>): T {
            val on = connected ?: throw NotConnectedException()
            return call.method.result(own.server.callOn(on, call.method.name, call.params))
        }

        suspend fun tell(call: SessionCall<Unit>): Boolean =
            try {
                request(call)
                true
            } catch (_: NotConnectedException) {
                false
            } catch (_: ConnectionEndedException) {
                false
            } catch (_: CallException) {
                false
            }
    }
}

private const val NO_KEY = "This phone has no host key for the hub. Connect to it, then try again."
private const val AWAY = "It is not connected now. Connect to it, then try again."
private const val LOST = "The connection ended. Look at the list again."
private const val UNREADABLE = "The answer could not be read. Update Whaleshark there."
