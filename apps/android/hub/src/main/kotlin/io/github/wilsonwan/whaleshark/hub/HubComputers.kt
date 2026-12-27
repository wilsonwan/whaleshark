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
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

private const val MAX_WAY = 8

/** How this phone reaches a computer: the address in use first, and the keys it pinned there. */
class WayThere(val addresses: List<Address>, val hostKeys: List<HostKey>) {
    internal fun with(told: List<ListedAddress>) =
        (addresses
                .filter { ListedAddress.isHost(it.host) }
                .map { ListedAddress(it.host, it.port) } + told)
            .distinct()
            .take(MAX_WAY)

    internal fun listedKeys() =
        hostKeys
            .map { ListedKey(it.type, Base64.getEncoder().encodeToString(it.blob)) }
            .distinct()
            .take(MAX_WAY)
}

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
data class JoinProblem(val message: String, val command: String? = null) : NotJoined

private class JoinLater(val waitMs: Long) : NotJoined

sealed interface NotJoined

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
    /** The computers that join by themselves once the hub can take them. */
    val waiting: Set<String> = emptySet(),
    val problems: Map<String, JoinProblem> = emptyMap(),
    /** Where the hub leads this phone, or null while it does not. */
    val way: HubRoute? = null,
    val withDevices: Map<String, MachineState.Connected> = emptyMap(),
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
    private val addBack = mutableSetOf<String>()
    private var problems = emptyMap<String, JoinProblem>()
    private val waiting = mutableMapOf<String, Job>()

    /** The two connections that each computer was last joined over. */
    private val tried = mutableMapOf<String, Pair<MachineState, MachineState>>()

    /** The connection over which each computer was last asked to be reached through the hub. */
    private val askedToReach = mutableMapOf<String, MachineState>()

    init {
        scope.launch { choice.state.drop(1).collect { look() } }
        scope.launch { choice.inStep.drop(1).collect { look() } }
    }

    fun update(own: List<OwnComputer>) {
        open.follow(own) { Followed(scope, it, part, ::look) }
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
                waiting.keys.toSet(),
                problems,
                way(),
                talking()
                    .filterValues { it.has(Hub.DEVICES) }
                    .mapValues {
                        checkNotNull(it.value.connected)
                    },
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
        if (hub == null) forgetTries() else talking[hub]?.let { joinAll(it, hub, talking - hub) }
        reachAll(talking)
        publish()
    }

    private fun stopWaiting(computer: String) {
        waiting.remove(computer)?.cancel()
    }

    private fun forgetTries() {
        for (computer in waiting.keys.toList()) stopWaiting(computer)
        problems = emptyMap()
        tried.clear()
        addBack.clear()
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
            if (
                (computer != hub && computer in reach.leftOut) || !choice.isSame(one.own.connection)
            )
                continue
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
        addBack.retainAll(state.removed.map { it.computer })
        val removed = state.removed.filterNot { it.computer in addBack }
        choice.removed = removed
        for ((computer, one) in others) {
            val theirs = checkNotNull(one.state)
            if (theirs.hub != id || removed.any { it.computer == computer }) continue
            val link = theirs.link
            val joined = members.any { it.computer == computer && it.key == link?.key }
            if (joined && link?.state == HubLink.REACHED) {
                tried -= computer
                problems = problems - computer
                stopWaiting(computer)
                continue
            }
            val pair = checkNotNull(hub.connected) to checkNotNull(one.connected)
            if (computer in joining || tried[computer] == pair) continue
            tried[computer] = pair
            join(computer, again = computer in addBack)
        }
    }

    /** Joins a computer now. [again] brings back one that the person had removed. */
    fun join(computer: String, again: Boolean) {
        if (computer in joining) return
        joining = joining + computer
        problems = problems - computer
        stopWaiting(computer)
        publish()
        scope.launch {
            val ended = tryToJoin(computer, again)
            joining = joining - computer
            when (ended) {
                is JoinProblem -> problems = problems + (computer to ended)
                is JoinLater -> joinLater(computer, ended.waitMs)
                null -> Unit
            }
            look()
        }
    }

    private fun joinLater(computer: String, waitMs: Long) {
        waiting[computer] = scope.launch {
            delay(waitMs)
            waiting -= computer
            join(computer, again = false)
        }
    }

    /** Null when it joined, or when there is nothing more to do. */
    private suspend fun tryToJoin(computer: String, again: Boolean): NotJoined? {
        val id = choice.state.value.used ?: return null
        val hub = talking()[id] ?: return null
        val one = talking()[computer] ?: return null
        return try {
            val key = one.request(Hub.key(id))
            val name = NamedComputer(computer, Hub.nameOf(one.own.name))
            when (val admission = hub.request(Hub.admit(name, key, again))) {
                HubAdmission.Removed -> null
                is HubAdmission.Failed ->
                    admission.waitMs?.let(::JoinLater)
                        ?: JoinProblem(admission.message, admission.command)
                is HubAdmission.Admitted -> {
                    val way = hub.own.way()
                    if (way.hostKeys.isEmpty()) return JoinProblem(NO_KEY)
                    one.request(
                        Hub.join(
                            id,
                            admission.user,
                            way.with(admission.addresses),
                            way.listedKeys(),
                        )
                    )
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

    /** Makes the hub take nothing more from [computer]. */
    suspend fun remove(computer: NamedComputer): Boolean {
        val hub = choice.state.value.used?.let { talking()[it] } ?: return false
        return hub.tell(Hub.remove(computer))
    }

    suspend fun <T> deviceCall(
        computer: String,
        connected: MachineState.Connected,
        call: SessionCall<T>,
    ): SessionResult<T> {
        val one = talking()[computer] ?: return SessionResult.Failure(AWAY)
        if (one.connected !== connected || !one.has(Hub.DEVICES)) return SessionResult.Failure(AWAY)
        return one.answer(call)
    }

    /** Makes one change to the MCP servers of the hub, on the [computer] that has to know. */
    suspend fun <T> changeMcp(computer: String, call: SessionCall<T>): SessionResult<T> {
        val one = talking()[computer] ?: return SessionResult.Failure(AWAY)
        return one.answer(call)
    }

    /**
     * Makes [computer] the hub, in place of an earlier one, or turns the hub off for null. What a
     * person removed from the earlier hub stays away from the next one too.
     */
    suspend fun choose(computer: String?) {
        val before = choice.state.value.computer
        if (computer != null && computer == before) return choice.confirm()
        val open = talking()
        val next = open[computer]
        val current = open[before]?.state
        val removed =
            current?.takeIf { it.members != null }?.removed?.filterNot { it.computer in addBack }
        val previous = next?.state?.removed.orEmpty()
        if (next != null)
            for (one in removed ?: choice.removed) if (one.computer != computer)
                next.tell(Hub.remove(one))
        if (before != null) {
            val members = current?.members.orEmpty()
            val left = members.map { NamedComputer(it.computer, it.name) }
            val hub = NamedComputer(before, nameOf(before))
            choice.leave(before, listOf(hub) + if (computer == null) left else emptyList())
        }
        val joined = addBack + current?.members.orEmpty().map { it.computer }
        forgetTries()
        for (gone in previous) if (gone.computer in joined) addBack += gone.computer
        askedToReach.clear()
        choice.choose(computer)
    }

    private fun nameOf(computer: String) =
        open.values.find { it.own.computer == computer }?.own?.name.orEmpty()
}

private typealias Followed = ToldByServer<HubState>

private val part = ServerPart(Hub.FEATURE, Hub.CHANGED, Hub::subscribe, Hub::changed)

private val Followed.hasMcp
    get() = has(HubMcp.FEATURE)

private val Followed.hasReach
    get() = has(Hub.REACH)

private suspend fun Followed.tell(call: SessionCall<Unit>) = answer(call) is SessionResult.Success

private const val NO_KEY = "This phone has no host key for the hub. Connect to it, then try again."
