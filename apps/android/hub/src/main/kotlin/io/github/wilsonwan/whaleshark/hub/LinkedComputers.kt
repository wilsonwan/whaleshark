package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinkState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.LinkAdmission
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.LinkedTo
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.ShareTurn
import io.github.wilsonwan.whaleshark.protocol.WorkSetting
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/** The agents of [from] may use [to]. */
data class LinkPair(val from: String, val to: String)

/** What the open connections tell of the links, by the computers' ids. */
data class LinkedPicture(
    val states: Map<String, ComputerLinkState> = emptyMap(),
    /** The connected computers whose server knows no links. */
    val old: Set<String> = emptySet(),
    /** The connected computers that did not tell their state yet. */
    val looking: Set<String> = emptySet(),
    /** What the person pressed or confirmed on this phone. */
    val confirmed: Set<SwitchAt> = emptySet(),
    /** Presses that the computer has not answered yet, with what they ask for. */
    val changing: Map<SwitchAt, Boolean> = emptyMap(),
    /** What is still to be switched off at computers that are away. */
    val toSwitchOff: Set<SwitchAt> = emptySet(),
    /** Links that failed, by the computer where a person can do something about it. */
    val failed: Map<String, List<JoinProblem>> = emptyMap(),
    /** Presses that failed. */
    val refused: Map<String, String> = emptyMap(),
    val saving: Set<String> = emptySet(),
) {
    /** Whether another connected computer lists [at] as linked. */
    fun isListed(at: SwitchAt) = states.any { it.value.lists(at) }
}

private fun ComputerLinkState.lists(at: SwitchAt) =
    when (at.switch) {
        LinkSwitch.USES -> from.any { it.computer == at.computer }
        LinkSwitch.TAKES -> to.any { it.computer == at.computer }
    }

private typealias Linked = ToldByServer<ComputerLinkState>

private typealias Over = Pair<MachineState?, MachineState?>

private val linkPart =
    ServerPart(
        ComputerLinks.FEATURE,
        ComputerLinks.CHANGED,
        ComputerLinks::subscribe,
        ComputerLinks::changed,
    )

private class FailedLink(val at: String, val problem: JoinProblem)

private sealed interface LinkEnd {
    class Failed(val link: FailedLink) : LinkEnd

    class Later(val waitMs: Long) : LinkEnd
}

/**
 * Links the computers whose agents may use others with those that take work. What the computers say
 * is never enough for that: both switches must also be pressed or confirmed on this phone. Use it
 * on one thread, which [scope] runs on too.
 */
class LinkedComputers(
    private val scope: CoroutineScope,
    private val choice: HubChoice,
    private val notes: LinkedNotes,
    private val hubs: HubComputers,
) {
    private val open = linkedMapOf<String, Linked>()
    private val mutablePicture = MutableStateFlow(LinkedPicture())
    val picture: StateFlow<LinkedPicture> = mutablePicture.asStateFlow()

    private var saving = emptySet<String>()
    private var changing = emptyMap<SwitchAt, Boolean>()
    /** Switches that a computer agreed to turn on, until its state says so too. */
    private var agreed = emptySet<SwitchAt>()
    private val joining = mutableSetOf<LinkPair>()
    private val waiting = mutableMapOf<LinkPair, Job>()
    private val failed = mutableMapOf<LinkPair, FailedLink>()
    private val refused = mutableMapOf<String, Pair<MachineState?, String>>()

    /** The two connections that each pair was last linked over. */
    private val tried = mutableMapOf<LinkPair, Over>()
    private val offOver = mutableMapOf<String, MachineState>()
    private val apartOver = mutableMapOf<Pair<String, OffNote>, MachineState>()

    /** The connections over which each leftover, by who has it and of whom, was last ended. */
    private var endedOver = emptyMap<Pair<String, String>, Over>()

    private val hub
        get() = choice.state.value.used

    init {
        scope.launch { choice.state.drop(1).collect { look() } }
        scope.launch { hubs.picture.drop(1).collect { look() } }
    }

    /** Call it once the choice of the hub is loaded. */
    suspend fun load() {
        notes.load()
        look()
    }

    fun update(own: List<OwnComputer>) {
        open.follow(own) { Linked(scope, it, linkPart, ::look) }
        look()
    }

    private fun connected() =
        open.values
            .filter { it.connected != null && !it.old && it.own.computer != null }
            .associateBy { checkNotNull(it.own.computer) }

    private fun talking() = connected().filterValues { it.state != null }

    /** Those that have nothing left to switch off, which comes before anything else. */
    private fun ready() = talking().filterKeys { id -> notes.off.none { it.at.computer == id } }

    private fun look() {
        if (!notes.isLoaded) return
        if (notes.use(hub)) {
            changing = changing - agreed
            agreed = emptySet()
            tryAgain { true }
        }
        settle()
        switchOffThere()
        keepApart()
        cleanUp()
        linkAll()
        publish()
    }

    private fun publish() {
        val talking = talking()
        val connected = connected()
        mutablePicture.value =
            LinkedPicture(
                talking.mapValues { checkNotNull(it.value.state) },
                open.values.filter { it.old }.mapNotNull { it.own.computer }.toSet(),
                connected.keys - talking.keys,
                notes.confirmed,
                changing,
                notes.off.map { it.at }.toSet(),
                failed.values.groupBy({ it.at }, { it.problem }).mapValues { it.value.distinct() },
                refused
                    .filter { (id, over) -> connected[id]?.connected === over.first }
                    .mapValues { it.value.second },
                saving,
            )
    }

    /** What was switched off anywhere counts as not confirmed, until a person says so again. */
    private fun settle() {
        val talking = talking()
        for (at in agreed) {
            val state = talking[at.computer]?.state
            if (state != null && !state.has(at.switch)) continue
            agreed = agreed - at
            changing = changing - at
            if (state != null && state.hub == hub) notes.confirm(at)
        }
        notes.forget { at ->
            talking[at.computer]?.state?.has(at.switch) == false && at !in changing
        }
    }

    private fun switchOffThere() {
        for ((id, one) in connected()) {
            val on = checkNotNull(one.connected)
            val mine = notes.off.filter { it.at.computer == id }
            if (mine.isEmpty() || offOver.put(id, on) === on) continue
            changing = changing + mine.associate { it.at to false }
            scope.launch {
                for (note in mine) {
                    val call = ComputerLinks.switch(note.hub, note.at.switch, on = false)
                    when (val answer = one.answer(call)) {
                        is SessionResult.Success -> notes.isOff(note.at)
                        is SessionResult.Failure -> refuse(id, on, answer)
                    }
                    changing = changing - note.at
                }
                look()
            }
        }
    }

    /** Has the computers that still know one that is away forget it until a person allows it. */
    private fun keepApart() {
        val connected = connected()
        for (note in notes.off) {
            if (note.at.computer in connected) continue
            for ((id, one) in talking()) {
                val on = checkNotNull(one.connected)
                if (one.state?.lists(note.at) != true) continue
                if (apartOver.put(id to note, on) === on) continue
                scope.launch { one.answer(ComputerLinks.end(note.at.computer, out = true)) }
            }
        }
        apartOver.keys.removeAll { it.second !in notes.off }
    }

    /** The computers that belong to the hub, or null while it cannot tell. */
    private fun members(hub: String): Set<String>? =
        hubs.picture.value.states[hub]
            ?.takeIf { it.hub == hub }
            ?.members
            ?.let { all -> all.map { it.computer }.toSet() + hub }

    private fun cleanUp() {
        val hub = hub ?: return
        val members = members(hub)
        val ready = ready().filterValues { it.state?.hub == hub }
        val leftovers = buildMap {
            for ((id, one) in ready) for ((other, there) in ready) {
                if (id == other) continue
                val mine = checkNotNull(one.state)
                val theirs = checkNotNull(there.state)
                val left = members != null && (id !in members || other !in members)
                val unused = mine.from.any { it.computer == other } && (left || !theirs.uses)
                val untaken = mine.to.any { it.computer == other } && (left || !theirs.takes)
                if (unused || untaken) put(id to other, Over(one.connected, there.connected))
            }
        }
        val before = endedOver
        endedOver = leftovers
        for ((ids, over) in leftovers) {
            if (before[ids] == over) continue
            val (holder, other) = ids
            scope.launch { ready.getValue(holder).answer(ComputerLinks.end(other)) }
        }
    }

    private fun over(pair: LinkPair, all: Map<String, Linked>): Over? {
        val from = all[pair.from]?.connected ?: return null
        val to = all[pair.to]?.connected ?: return null
        return from to to
    }

    private fun mayLink(pair: LinkPair, ready: Map<String, Linked> = ready()): Boolean {
        val hub = hub ?: return false
        val members = members(hub) ?: return false
        val from = ready[pair.from]?.state ?: return false
        val to = ready[pair.to]?.state ?: return false
        return pair.from != pair.to &&
            from.hub == hub &&
            to.hub == hub &&
            pair.from in members &&
            pair.to in members &&
            from.uses &&
            SwitchAt(pair.from, LinkSwitch.USES) in notes.confirmed &&
            to.takes &&
            to.closed == null &&
            SwitchAt(pair.to, LinkSwitch.TAKES) in notes.confirmed &&
            pair.to !in from.out &&
            pair.from !in to.out
    }

    private fun toOf(pair: LinkPair, ready: Map<String, Linked>) =
        ready[pair.from]?.state?.to?.find { it.computer == pair.to }

    private fun isLinked(pair: LinkPair, ready: Map<String, Linked>): Boolean {
        val to = toOf(pair, ready)
        val from = ready.getValue(pair.to).state?.from?.find { it.computer == pair.from }
        return to != null && to.key == from?.key && to.state != LinkedTo.NEW
    }

    /** Whether another address or host key, which this phone may know, can open the line again. */
    private fun needsWay(pair: LinkPair, ready: Map<String, Linked>) =
        toOf(pair, ready)?.state in setOf(LinkedTo.UNREACHABLE, LinkedTo.OTHER_KEY)

    private fun linkAll() {
        val ready = ready()
        val pairs = ready.keys.flatMap { from -> ready.keys.map { LinkPair(from, it) } }
        val allowed = pairs.filter { mayLink(it, ready) }
        for (pair in waiting.keys - allowed.toSet()) {
            stopWaiting(pair)
            tried -= pair
        }
        failed.keys.removeAll { pair ->
            tried[pair] != over(pair, ready) ||
                ready[pair.from]?.state?.uses != true ||
                ready[pair.to]?.state?.takes != true
        }
        for (pair in allowed) {
            if (pair in joining) continue
            if (isLinked(pair, ready) && !needsWay(pair, ready)) {
                forgetTry(pair)
                continue
            }
            val over = over(pair, ready)
            if (tried[pair] == over) continue
            tried[pair] = checkNotNull(over)
            link(pair)
        }
    }

    private fun stopWaiting(pair: LinkPair) {
        waiting.remove(pair)?.cancel()
    }

    private fun forgetTry(pair: LinkPair) {
        stopWaiting(pair)
        tried -= pair
        failed -= pair
    }

    private fun tryAgain(which: (LinkPair) -> Boolean) {
        for (pair in tried.keys.filter(which)) forgetTry(pair)
    }

    private fun link(pair: LinkPair) {
        stopWaiting(pair)
        failed -= pair
        joining += pair
        scope.launch {
            val end = tryToLink(pair)
            joining -= pair
            when (end) {
                is LinkEnd.Failed -> failed[pair] = end.link
                is LinkEnd.Later -> waiting[pair] = scope.launch {
                        delay(end.waitMs)
                        waiting -= pair
                        if (mayLink(pair)) link(pair)
                    }
                null -> Unit
            }
            look()
        }
    }

    private fun failure(at: String, answer: SessionResult.Failure): LinkEnd? =
        if (answer.replyLost || answer.message == AWAY) null
        else LinkEnd.Failed(FailedLink(at, JoinProblem(answer.message)))

    /** Null when the two are linked, or when there is nothing more to do. */
    private suspend fun tryToLink(pair: LinkPair): LinkEnd? {
        val hub = hub ?: return null
        val from = ready()[pair.from] ?: return null
        val to = ready()[pair.to] ?: return null
        val wasLost = needsWay(pair, ready())
        val way = to.own.way()
        if (way.hostKeys.isEmpty())
            return LinkEnd.Failed(FailedLink(pair.to, JoinProblem(NO_KEY_THERE)))
        val key =
            when (val answer = from.answer(ComputerLinks.key(hub, pair.to))) {
                is SessionResult.Success -> answer.value
                is SessionResult.Failure -> return failure(pair.from, answer)
            }
        if (!mayLink(pair)) return null
        val asking = NamedComputer(pair.from, Hub.nameOf(from.own.name))
        val admission =
            when (val answer = to.answer(ComputerLinks.admit(hub, asking, key))) {
                is SessionResult.Success -> answer.value
                is SessionResult.Failure -> return failure(pair.to, answer)
            }
        if (!mayLink(pair)) return null
        if (wasLost && toOf(pair, ready())?.state == LinkedTo.OPEN) return null
        return when (admission) {
            is LinkAdmission.Failed ->
                admission.waitMs?.let { LinkEnd.Later(it) }
                    ?: LinkEnd.Failed(
                        FailedLink(pair.to, JoinProblem(admission.message, admission.command))
                    )
            is LinkAdmission.Admitted -> {
                val join =
                    ComputerLinks.join(
                        hub,
                        NamedComputer(pair.to, Hub.nameOf(to.own.name)),
                        admission.user,
                        way.with(admission.addresses),
                        way.listedKeys(),
                    )
                (from.answer(join) as? SessionResult.Failure)?.let { failure(pair.from, it) }
            }
        }
    }

    private fun refuse(computer: String, on: MachineState?, answer: SessionResult.Failure) {
        if (!answer.replyLost && answer.message != AWAY) refused[computer] = on to answer.message
    }

    /** Null on success, otherwise the reason the one-time change could not be confirmed. */
    suspend fun copySetting(
        computer: String,
        expected: ComputerLinkState,
        setting: WorkSetting,
    ): String? {
        val skipped = "Skipped because the connection or work settings changed"
        val hub = hub ?: return skipped
        val one = ready()[computer] ?: return skipped
        val state = one.state ?: return skipped
        if (
            state != expected ||
                state.hub != hub ||
                !state.offersSharing ||
                hubs.picture.value.states[computer]?.hub != hub ||
                members(hub)?.contains(computer) == false ||
                computer in saving ||
                changing.keys.any { it.computer == computer }
        )
            return skipped
        val takesWork = state.takes || (state.uses && state.shares == true)
        val eligible =
            when (setting) {
                is WorkSetting.Shares -> state.uses && state.shares != setting.on
                is WorkSetting.Turn -> takesWork && state.turn != setting.turn
                is WorkSetting.AtOnce ->
                    takesWork &&
                        state.turn != ShareTurn.NEVER &&
                        setting.count != null &&
                        setting.count != (state.atOnce?.chosen ?: state.atOnce?.bySize)
                is WorkSetting.Most -> false
            }
        if (!eligible) return skipped
        refused -= computer
        saving = saving + computer
        publish()
        try {
            return when (val answer = one.answer(ComputerLinks.switch(hub, setting))) {
                is SessionResult.Success -> null
                is SessionResult.Failure ->
                    when {
                        answer.message == AWAY -> skipped
                        answer.replyLost || answer.message == UNREADABLE -> "Save unconfirmed"
                        else -> "Refused · ${answer.message}"
                    }
            }
        } finally {
            saving = saving - computer
            publish()
        }
    }

    fun change(computer: String, setting: WorkSetting) {
        val hub = hub ?: return
        val one = talking()[computer] ?: return
        val on = one.connected ?: return
        val state = one.state ?: return
        if (
            state.hub != hub ||
                !state.offersSharing ||
                computer in saving ||
                changing.keys.any { it.computer == computer }
        )
            return
        refused -= computer
        saving = saving + computer
        publish()
        scope.launch {
            try {
                if (one.connected !== on || this@LinkedComputers.hub != hub) return@launch
                val answer = one.answer(ComputerLinks.switch(hub, setting))
                if (answer is SessionResult.Failure) refuse(computer, on, answer)
            } finally {
                saving = saving - computer
                publish()
            }
        }
    }

    /** The person pressed a switch. One that is away can only be switched off. */
    fun switch(at: SwitchAt, on: Boolean) {
        val hub = hub ?: return
        if (at in changing || at.computer in saving) return
        refused -= at.computer
        if (on) return switchOn(at, hub)
        notes.forget { it == at }
        notes.turnOff(OffNote(at, hub))
        offOver -= at.computer
        look()
    }

    private fun switchOn(at: SwitchAt, hub: String) {
        val one = talking()[at.computer] ?: return
        val on = one.connected
        changing = changing + (at to true)
        notes.isOff(at)
        publish()
        scope.launch {
            allow(at.computer, one)
            when (val answer = one.answer(ComputerLinks.switch(hub, at.switch, on = true))) {
                is SessionResult.Success -> {
                    agreed = agreed + at
                    tryAgain { it.from == at.computer || it.to == at.computer }
                }
                is SessionResult.Failure -> {
                    refuse(at.computer, on, answer)
                    changing = changing - at
                }
            }
            look()
        }
    }

    /** Leaves those apart that this phone still has to switch off itself. */
    private suspend fun allow(computer: String, one: Linked) {
        for ((id, other) in talking()) {
            if (id == computer || computer !in other.state?.out.orEmpty()) continue
            tell(id, other, computer)
        }
        for (id in one.state?.out.orEmpty()) if (notes.off.none { it.at.computer == id })
            tell(computer, one, id)
    }

    private suspend fun tell(id: String, one: Linked, allowed: String) {
        val on = one.connected
        val answer = one.answer(ComputerLinks.allow(allowed))
        if (answer is SessionResult.Failure) refuse(id, on, answer)
    }

    /** The person wants what another device switched on to count on this phone too. */
    fun confirm(switches: Set<SwitchAt>) {
        val hub = hub ?: return
        for (at in switches) {
            val state = talking()[at.computer]?.state
            if (state?.hub == hub && state.has(at.switch)) notes.confirm(at)
        }
        look()
    }

    /** Tries the links again that failed at [computer]. */
    fun again(computer: String) {
        val pairs = failed.filterValues { it.at == computer }.keys.toSet()
        tryAgain { it in pairs }
        look()
    }

    /** Takes [computer] off the hub, and off the others that are linked with it. */
    suspend fun remove(computer: NamedComputer): Boolean {
        if (!hubs.remove(computer)) return false
        val id = computer.computer
        notes.forget { it.computer == id }
        for ((other, one) in talking()) {
            val knows = LinkSwitch.entries.any { one.state?.lists(SwitchAt(id, it)) == true }
            if (other != id && knows) one.answer(ComputerLinks.end(id))
        }
        look()
        return true
    }
}

private const val NO_KEY_THERE =
    "This phone has no host key for this computer. Connect to it, then try again."
