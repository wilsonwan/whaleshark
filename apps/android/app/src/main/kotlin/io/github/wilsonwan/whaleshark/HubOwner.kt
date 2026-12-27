package io.github.wilsonwan.whaleshark

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.os.SystemClock
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.GuestLinks
import io.github.wilsonwan.whaleshark.hub.GuestNames
import io.github.wilsonwan.whaleshark.hub.HubChoice
import io.github.wilsonwan.whaleshark.hub.HubComputers
import io.github.wilsonwan.whaleshark.hub.HubFollower
import io.github.wilsonwan.whaleshark.hub.HubFollowing
import io.github.wilsonwan.whaleshark.hub.HubStop
import io.github.wilsonwan.whaleshark.hub.HubWay
import io.github.wilsonwan.whaleshark.hub.LinkedComputers
import io.github.wilsonwan.whaleshark.hub.LinkedNotes
import io.github.wilsonwan.whaleshark.hub.OwnComputer
import io.github.wilsonwan.whaleshark.hub.SoundLimit
import io.github.wilsonwan.whaleshark.hub.WayThere
import io.github.wilsonwan.whaleshark.protocol.HubNotice
import io.github.wilsonwan.whaleshark.protocol.KeptHubNotice
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/** Android ends the app when a broadcast takes longer than ten seconds. */
private val WAKE_LIMIT = 8.seconds
private val REACH_LIMIT = 45.seconds

/** How long the details of a request take to arrive once the computer is connected. */
private val DETAILS = 3.seconds

/** All computers this phone does not know ring as one. */
private const val UNKNOWN = ""

internal class StoppedHub(val why: HubStop, val connected: MachineState?)

/**
 * Keeps this phone connected to the hub that the person chose on it, and shows what the hub brings.
 * Every member is called on the main thread.
 */
internal class HubOwner(
    private val app: WhalesharkApp,
    private val scope: CoroutineScope,
    storage: SettingsStorage,
    private val phone: HubPhone,
    private val way: (MachineEntry) -> HubWay,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
) {
    val choice = HubChoice(storage, app.shared)
    val computers = HubComputers(scope, choice)
    var devices by mutableStateOf<HubDevices?>(null)
        private set

    val linked = LinkedComputers(scope, choice, LinkedNotes(storage), computers)
    private val guestNames = GuestNames(storage)
    val desk = GuestDesk(GuestLinks(scope, choice) { app.shared.app }, guestNames, scope)
    val mcp = HubMcpBook(computers, scope) { app.shared.app }
    private val shell = app.shell
    private val notices
        get() = app.watch.notices

    private val changes by lazy {
        ComputerChanges(notices, choice.seen, { app.shared.app }) { shell.keys.ownPublicKey() }
    }
    private val limit = SoundLimit(elapsed)
    private val loaded = CompletableDeferred<Unit>()
    private var visible = false
    private var starting = false
    private var stopService: (() -> Unit)? = null
    private var followed: MachineConnection? = null
    private var follower: HubFollower? = null
    private var job: Job? = null
    private var text = ""
    private val reaching = mutableSetOf<String>()

    /** Null while this phone does not follow the hub. */
    var following by mutableStateOf<HubFollowing?>(null)
        private set

    var stopped by mutableStateOf<StoppedHub?>(null)
        private set

    val running
        get() = stopService != null

    /** Call it once the shared settings are loaded. */
    suspend fun load() {
        choice.load()
        linked.load()
        guestNames.load()
        app.watch.alsoFromHub = { choice.seen.takeIf { choice.state.value.used != null } }
        app.watch.changes = changes
        loaded.complete(Unit)
        scope.launch {
            combine(choice.state, computers.picture) { chosen, picture ->
                    val hub = chosen.used ?: return@combine null
                    if (picture.states[hub]?.members == null) return@combine null
                    picture.withDevices[hub]?.let { hub to it }
                }
                .distinctUntilChanged()
                .collectLatest { selected ->
                    app.others.fromHub(emptyList())
                    devices = selected?.let { (hub, connection) ->
                        HubDevices(hub, connection, computers, shell, app.others) { app.shared.app }
                    }
                    devices?.follow()
                }
        }
        scope.launch {
            choice.state.collect {
                stopped = null
                refresh()
            }
        }
        scope.launch {
            shell.machines.filterNotNull().collect {
                val own = own(it)
                computers.update(own)
                linked.update(own)
                desk.links.update(own)
                useWay()
                refresh()
            }
        }
        scope.launch {
            computers.picture.collect {
                useWay()
                refresh()
            }
        }
    }

    private fun useWay() {
        val servers =
            shell.machines.value.orEmpty().mapNotNull { machine ->
                machine.serverId?.let { machine.entry.id to it }
            }
        app.machines.hubWays.use(computers.picture.value.way, servers.toMap())
    }

    private fun own(machines: List<Machine>) = machines.mapNotNull { machine ->
        val connection = machine.connection ?: return@mapNotNull null
        val link = machine.sessions?.link ?: return@mapNotNull null
        OwnComputer(machine.entry.id, machine.serverId, machine.name, link) {
            val inUse = connection.currentAttach?.target?.address
            val pins = shell.pins(machine.entry)
            WayThere(
                (listOfNotNull(inUse) + machine.entry.addresses).distinct(),
                pins.entries.sortedByDescending { it.key == inUse }.map { it.value }.distinct(),
            )
        }
    }

    suspend fun ownKey() = shell.keys.ownPublicKey()

    fun hasConnection(computer: String) = machine(computer) != null

    private fun machine(computer: String) =
        shell.machines.value.orEmpty().find { it.serverId == computer }

    /** The id of the computer that a connection of this phone leads to, while it is known. */
    fun computerOf(connection: String) =
        shell.machines.value.orEmpty().find { it.entry.id == connection }?.serverId

    /** The name that the person knows a computer by, or null. */
    fun nameOf(
        computer: String,
        listed: List<ListedComputer> = app.shared.computers.entries.value,
    ) = machine(computer)?.name ?: listed.find { it.id == computer }?.name

    fun refresh() {
        if (!loaded.isCompleted || shell.machines.value == null) return
        val chosen = choice.state.value
        val machine = chosen.used?.let(::machine)
        val state = machine?.sessions?.link?.state?.value
        if (state is MachineState.Connected && state !== stopped?.connected) stopped = null
        val wanted = chosen.stay && notices.allowed && phone.exempt && stopped == null
        val connection = machine?.connection.takeIf { wanted } ?: return end()
        if (followed !== connection) leave()
        followed = connection
        if (!running) start() else if (job == null) follow(connection)
    }

    private fun start() {
        if (starting) return
        starting = true
        try {
            phone.start()
        } catch (_: ForegroundServiceStartNotAllowedException) {
            starting = false
        }
    }

    fun promote(show: (Notification) -> Unit, stop: () -> Unit) {
        starting = false
        text = words(followed?.name, following)
        try {
            show(notices.hub(text))
        } catch (_: ForegroundServiceStartNotAllowedException) {
            stop()
            return
        }
        stopService = stop
        refresh()
    }

    private fun follow(connection: MachineConnection) {
        val next = HubFollower(choice, way(connection.entry), phone::stayAwake, elapsed, ::deliver)
        follower = next
        notices.hubFollows()
        phone.wakeLater()
        job = scope.launch {
            val watching = launch {
                next.state.collect {
                    following = it
                    tell(connection.name)
                }
            }
            val stop = next.run()
            watching.cancel()
            job = null
            stopped = StoppedHub(stop, machineState(connection))
            if (!visible) notices.hubStopped(stop.words(connection.name))
            refresh()
        }
    }

    private fun machineState(connection: MachineConnection) =
        shell.machines.value
            .orEmpty()
            .find { it.connection === connection }
            ?.sessions
            ?.link
            ?.state
            ?.value

    private fun tell(name: String) {
        val now = words(name, following)
        if (now == text) return
        text = now
        notices.updateHub(now)
    }

    private fun leave() {
        job?.cancel()
        job = null
        follower = null
        followed = null
        following = null
    }

    private fun end() {
        if (followed != null) phone.wakeNoMore()
        leave()
        stopService?.invoke()
        stopService = null
    }

    fun again() {
        stopped = null
        refresh()
    }

    fun visibility(shown: Boolean) {
        visible = shown
        if (!shown) return
        again()
        follower?.nudge()
    }

    fun networkChanged() {
        follower?.nudge(newNetwork = true)
    }

    /** Checks the connection to the hub, and starts it if the app was not running. */
    fun wake(done: () -> Unit) {
        scope.launch {
            try {
                withTimeoutOrNull(WAKE_LIMIT) {
                    loaded.await()
                    shell.machines.filterNotNull().first()
                    refresh()
                    if (job != null) phone.wakeLater()
                    follower?.nudge()
                }
            } finally {
                done()
            }
        }
    }

    private fun deliver(kept: List<KeptHubNotice>, first: Boolean) {
        for (one in kept) {
            val machine = machine(one.computer)
            val target = NoticeDestination(machine?.entry?.id ?: one.computer, one.notice.subject)
            when (val notice = one.notice) {
                is HubNotice.Ended -> over(one.computer, target, notice)
                is HubNotice.Standing -> {
                    if (notice.subject.change) {
                        val name = nameOf(one.computer) ?: "Another computer"
                        scope.launch { changes.heard(one.computer, name, notice.notice) }
                        continue
                    }
                    if (choice.seen.has(one.computer, notice.subject, notice.id)) continue
                    val link = machine?.sessions?.link
                    if (
                        link != null &&
                            link.state.value is MachineState.Connected &&
                            link.directory.activity.value.current &&
                            notices.showsRequest(target, link.directory.snapshot.value)
                    )
                        continue
                    if (!changes.isOwn(notice.notice))
                        show(one.computer, machine, target, notice, first)
                    choice.seen.saw(one.computer, notice.subject, notice.id)
                }
            }
        }
    }

    private fun over(computer: String, target: NoticeDestination, notice: HubNotice.Ended) {
        if (
            notices.shows(target, notice.id) ||
                !choice.seen.hasNewer(computer, notice.subject, notice.id)
        )
            notices.ended(computer, target.machine, notice)
        choice.seen.saw(computer, notice.subject, notice.id)
    }

    private fun show(
        computer: String,
        machine: Machine?,
        target: NoticeDestination,
        notice: HubNotice.Standing,
        first: Boolean,
    ) {
        val needs = notice.notice.cause == "needs-you"
        if (first && !needs || app.watch.isOnScreen(target)) return
        notices.showFromHub(
            target,
            computer,
            nameOf(computer) ?: "Another computer",
            notice,
            app.watch.heard(target.machine),
            silent = first || !limit.rings(if (machine == null) UNKNOWN else computer),
        )
        if (needs && machine != null) reach(machine.entry.id)
    }

    private fun reach(machine: String) {
        app.watch.reach(machine)
        if (!reaching.add(machine)) return
        val release = phone.stayAwake()
        scope.launch {
            try {
                withTimeoutOrNull(REACH_LIMIT) {
                    app.watch.reached(machine)
                    delay(DETAILS)
                }
            } finally {
                reaching -= machine
                release()
            }
        }
    }
}

private fun words(name: String?, following: HubFollowing?) =
    when {
        name == null -> "Connecting"
        following is HubFollowing.Connected -> "Connected to $name"
        following is HubFollowing.Waiting -> "$name cannot be reached. Trying again."
        else -> "Connecting to $name"
    }

/** What a person reads when the phone hears nothing of the hub [name] any more. */
internal fun HubStop.words(name: String) =
    when (this) {
        is HubStop.NeedsPerson ->
            "${trouble(name, MachineState.NeedsPerson(reason))?.text}. This phone gets no notices of the hub until you connect to $name in Whaleshark."
        HubStop.NoHub ->
            "$name does not work as the hub any more. Open the Hub page in Whaleshark's settings."
        HubStop.OtherVersion ->
            "Whaleshark on $name and on this phone do not fit together for the hub. Update both."
    }

/** The storage and the connection of the real app. */
internal fun WhalesharkApp.hubOwner(scope: CoroutineScope) =
    HubOwner(
        this,
        scope,
        PreferencesStorage(OrderedPreferences("hub", scope, this)),
        AndroidHubPhone(this),
        { entry ->
            { work ->
                withContext(Dispatchers.Default) {
                    quietLine.hold(entry) { connection ->
                        withContext(Dispatchers.Main.immediate) { work(connection) }
                    }
                }
            }
        },
    )
