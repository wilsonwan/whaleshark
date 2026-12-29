package io.github.wilsonwan.whaleshark

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SeenNotices
import io.github.wilsonwan.whaleshark.protocol.SessionNotice
import io.github.wilsonwan.whaleshark.watch.NoticeDelivery
import io.github.wilsonwan.whaleshark.watch.Watch
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class WatchService : Service() {
    private val owner
        get() = (application as WhalesharkApp).watch

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            owner.stop(intent.identifier)
            if (!owner.running) stopSelf(startId)
            return START_STICKY
        }
        val action = intent?.takeIf { it.action != null }
        owner.promote(
            intent == null,
            { notification ->
                startForeground(
                    WATCH_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            },
            {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            },
            action,
        )
        return if (action != null && !owner.running) START_NOT_STICKY else START_STICKY
    }
}

internal class WatchOwner(
    private val app: WhalesharkApp,
    private val scope: CoroutineScope,
    private val connections: () -> MachineConnections,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val wall: () -> Long = System::currentTimeMillis,
    private val start: () -> Unit = {
        ContextCompat.startForegroundService(app, Intent(app, WatchService::class.java))
    },
) {
    val notices = Notices(app, { asks }, elapsed) { app.lock.hidesText }

    /** The notices this phone had, while a hub brings it the same ones. */
    var alsoFromHub: () -> SeenNotices? = { null }
    /** Null until what this phone told before is loaded. Changes wait for it. */
    var changes: ComputerChanges? = null
        set(value) {
            field = value
            for (tell in untold) tell(value ?: return)
            untold.clear()
        }

    private val untold = mutableListOf<(ComputerChanges) -> Unit>()

    private fun changed(computer: String, name: String, notice: SessionNotice) {
        val tell = { changes: ComputerChanges ->
            scope.launch { changes.heard(computer, name, notice) }
            Unit
        }
        changes?.let(tell) ?: untold.add(tell)
    }

    val opening = MutableStateFlow<Opening?>(null)
    val explain = MutableStateFlow(false)
    @Volatile private var savedAsks = true
    val asks
        get() = savedAsks && setup?.asks != false

    private val machines = app.shell.machines
    private val lock = app.lock
    private val links = mutableMapOf<String, Link>()
    private var visible = false
    private var onScreen = emptySet<NoticeDestination>()
    private var comes: (NoticeDestination) -> Boolean = { false }
    private var paused = false
    private var starting = false
    private var stopService: (() -> Unit)? = null
    val running
        get() = stopService != null

    private var runId = ""
    private var restoring = false
    private var allowed = notices.allowed
    private var timer: Job? = null
    private var lastUpdate = 0L
    private var info = Ongoing()
    private val seen = mutableSetOf<NoticeDestination>()
    var flags by mutableStateOf<WatchFlags?>(null)
        private set

    var setup by mutableStateOf<SetupFlags?>(null)
        private set

    var watching by mutableStateOf(false)
        private set

    val unseen: Refusal?
        get() {
            val saved = setup ?: return null
            val latest = flags ?: return null
            if (latest.sequence == 0L && latest.refused == 0L) return null
            if (
                latest.sequence == saved.acknowledgedSequence &&
                    latest.refused == saved.acknowledged
            )
                return null
            return Refusal(latest.refused, latest.sequence)
        }

    var previewsNotSaved by mutableStateOf(false)
        private set

    fun updateSetup(change: SetupFlags.() -> SetupFlags) {
        val before = checkNotNull(setup)
        val next = before.change()
        if (next == before) return
        setup = next
        saveSetup(next, next.asks != before.asks)
        if (!next.asks) notices.hideTexts()
        refresh()
    }

    fun retryPreviews() {
        if (previewsNotSaved) saveSetup(checkNotNull(setup), false)
    }

    private fun saveSetup(next: SetupFlags, redraw: Boolean) {
        scope.launch {
            val saved = withContext(io) { files.await().save(next) }
            val wasShowing = asks
            if (saved) savedAsks = next.asks
            if (setup === next) {
                previewsNotSaved = !next.asks && savedAsks
                if (!saved && !savedAsks && next.asks) setup = next.copy(asks = false)
            }
            if (asks != wasShowing) refresh()
            if (redraw || asks != wasShowing) withContext(io) { Widgets(app).render() }
        }
    }

    private fun shownName(name: String) = name.takeIf {
        !asks || links.values.count { it.stream.state.value != MachineState.Idle } > 1
    }

    fun acknowledge(event: Refusal) {
        if (event != unseen) return
        updateSetup { copy(acknowledged = event.time, acknowledgedSequence = event.sequence) }
    }

    fun requested() = remember(checkNotNull(flags).copy(asked = true))

    private val loadedFlags = CompletableDeferred<Unit>()
    val settingsLoaded
        get() = loadedFlags.isCompleted

    private var saved: Map<String, Long?>? = null
    private var savedSessions: WatchSessions = emptyMap()
    private val io = Dispatchers.IO.limitedParallelism(1)
    private val files =
        scope.async(io) {
            WatchFiles(
                app.noBackupFilesDir,
                Settings.Global.getInt(app.contentResolver, Settings.Global.BOOT_COUNT, 0),
            )
        }

    init {
        scope.launch {
            val (stored, savedSetup) =
                withContext(io) {
                    val files = files.await()
                    files.flags(elapsed()) to files.setup()
                }
            savedAsks = savedSetup.asks
            setup = savedSetup
            flags = stored
            loadedFlags.complete(Unit)
            refresh()
        }
        scope.launch {
            machines.filterNotNull().collect {
                sync(it)
                refresh()
            }
        }
    }

    private inner class Link(val machine: Machine) {
        val id = machine.entry.id
        val connection = checkNotNull(machine.connection)
        val stream = checkNotNull(machine.sessions).link
        val watch = Watch()
        val own = scope + SupervisorJob(scope.coroutineContext.job)
        var closes = connections().hiddenCloses(id)
        var previous: MachineState? = null
        val feed =
            NoticeFeed(own, stream, ::refresh, elapsed) { n, mode ->
                val computer = machines.value.orEmpty().find { it.entry.id == id }?.serverId
                val seen = alsoFromHub()
                if (n.subject.change) {
                    changed(computer ?: id, connection.name, n)
                    false
                } else if (changes?.isOwn(n) == true) false
                else if (computer == null || seen == null) show(n, mode)
                else if (seen.has(computer, n.subject, n.id) && !shown(n)) false
                else
                    show(n, mode).also { missing ->
                        val told = mode != NoticeDelivery.SKIP || visible
                        if (told && !missing) seen.saw(computer, n.subject, n.id)
                    }
            }

        private fun shown(n: SessionNotice) = notices.shows(NoticeDestination(id, n.subject), n.id)

        private fun show(n: SessionNotice, mode: NoticeDelivery): Boolean {
            val directory = stream.directory.snapshot.value
            val book = checkNotNull(machine.sessions).automations
            val name = book.name(n.subject.id)
            if (n.subject.automation && name == null)
                own.launch {
                    book.learnName(n.subject.id)?.let { notices.named(id, n.subject.id, it) }
                }
            val shown = NoticeDestination(id, n.subject).takeIf(::isOnScreen)
            return notices.show(id, shownName(connection.name), directory, n, mode, shown, name)
        }

        fun observe() {
            own.launch {
                combine(stream.state, stream.directory.snapshot, stream.directory.activity) {
                        _,
                        _,
                        _ ->
                        Unit
                    }
                    .collect { refresh() }
            }
        }

        fun check(now: Long, grant: Boolean) {
            val state = stream.state.value
            val connected = state as? MachineState.Connected
            val closesNow = connections().hiddenCloses(id)
            if (closesNow != closes) {
                closes = closesNow
                feed.closed()
                watch.clear()
            }
            if (machines.value.orEmpty().none { it.sessions === machine.sessions }) {
                watch.clear()
                return
            }
            feed.follow(connected, grant)
            val fresh = state !== previous
            previous = state
            fun followRequests() {
                notices.follow(id, checkNotNull(machine.sessions)) {
                    machines.value.orEmpty().any {
                        it.sessions === machine.sessions && it.connection === connection
                    }
                }
            }
            if (connected != null) {
                if (fresh) notices.connected(id)
                watch.connected(now)
                if (feed.failed) watch.clear()
                if (stream.directory.activity.value.current && stream.state.value === connected) {
                    val snapshot = stream.directory.snapshot.value
                    notices.reconcile(id, snapshot)
                    val restored = watch.restored
                    if (!feed.failed)
                        watch.update(
                            snapshot,
                            wall(),
                            now,
                            running && allowed && !paused,
                            feed.subscribed,
                        )
                    for (event in feed.drain(snapshot, restored)) watch.delivered(event, snapshot)
                }
                followRequests()
                return
            }
            followRequests()
            if (!watch.held) return
            when (state) {
                is MachineState.NeedsPerson,
                is MachineState.Incompatible,
                is MachineState.NotInstalled -> {
                    if (watch.active && !watch.reaching && running && allowed)
                        notices.stopped(id, connection.name, state.status().words)
                    watch.clear()
                }
                MachineState.Idle -> if (!watch.pending) watch.clear() else unreachable(now)
                else -> unreachable(now)
            }
        }

        private fun unreachable(now: Long) {
            if (watch.disconnected(now) && running && allowed)
                notices.stopped(id, connection.name, null)
        }
    }

    private fun sync(all: List<Machine>) {
        val retired = mutableSetOf<String>()
        val current =
            all.filter { it.connection != null && it.sessions != null }.associateBy { it.entry.id }
        for ((id, link) in links.toMap()) {
            if (
                current[id]?.sessions !== link.machine.sessions ||
                    current[id]?.connection !== link.connection
            ) {
                link.own.cancel()
                retired.add(id)
                links.remove(id)
            }
        }
        notices.retain(current.keys - retired)
        for (machine in current.values) machine.serverId?.let {
            notices.belong(it, machine.entry.id)
        }
        for ((id, machine) in current) {
            if (id in links) continue
            val link = Link(machine)
            links[id] = link
            link.observe()
        }
    }

    fun isOnScreen(target: NoticeDestination) = target in onScreen || comes(target)

    /** What the phone last heard from [machine] itself, while it is connected there. */
    fun heard(machine: String) =
        links[machine]
            ?.stream
            ?.takeIf { it.state.value is MachineState.Connected }
            ?.directory
            ?.snapshot
            ?.value
            ?.cursor

    /**
     * Connects to [machine] for a request that the hub told of, so that the notice gets its
     * buttons. It gives up soon, as the notice is there without them too.
     */
    fun reach(machine: String) {
        val link = links[machine] ?: return
        if (paused || !asks || lock.hidesText) return
        if (link.stream.state.value is MachineState.Connected) return
        link.watch.reach(elapsed())
        connections().start(link.connection)
        refresh()
    }

    /** Returns once [reach] has led to a connection or to nothing. */
    suspend fun reached(machine: String) {
        while (links[machine]?.watch?.reaching == true) delay(500)
    }

    fun visibility(shown: Boolean) {
        visible = shown
        if (shown) paused = false else screen()
        refresh()
    }

    /** What the page shows now, and whether something [comes] onto it in a moment. */
    fun screen(
        vararg places: NoticeDestination,
        comes: (NoticeDestination) -> Boolean = { false },
    ) {
        val shown = places.toSet()
        val new = shown - onScreen
        onScreen = shown
        this.comes = comes
        new.forEach(notices::opened)
    }

    fun tap(value: Opening) {
        value.target?.let(notices::opened)
        opening.value = value
    }

    private fun remember(value: WatchFlags) {
        flags = value
        scope.launch(io) { files.await().save(value) }
    }

    private fun persist(active: List<Link>) {
        val records = active.associate { it.id to it.watch.outage }
        val sessions = active.associate {
            it.id to it.watch.restored.ifEmpty { it.feed.saved(it.watch.sessions) }
        }
        if (records == saved && sessions == savedSessions) return
        savedSessions = sessions
        saved = records
        scope.launch(io) { files.await().save(records, sessions) }
    }

    private fun describe(held: List<Link>): Ongoing {
        val sessions =
            held
                .flatMap {
                    it.stream.directory.snapshot.value.live(
                        it.id,
                        it.connection.name,
                        it.watch.sessions,
                    )
                }
                .leading()
                .map { if (lock.hidesText) it.masked() else it }
        val running = sessions.map { it.target }
        seen += running
        return Ongoing(
            sessions.filter { it.target !in notices.running },
            (seen - running.toSet()).size,
            held.map { it.connection.name },
            held.filter { it.watch.outage != null }.associate { it.id to it.connection.name },
        )
    }

    private var checking = false
    private var again = false

    /** The sessions that [info] left out, as they had a notice of their own. */
    private var apart = emptySet<NoticeDestination>()

    fun refresh() {
        if (checking) {
            again = true
            return
        }
        checking = true
        try {
            do {
                again = false
                evaluate()
            } while (again)
        } finally {
            checking = false
        }
    }

    private fun evaluate() {
        val now = elapsed()
        val wasAllowed = allowed
        allowed = notices.allowed
        for (link in links.values) link.check(now, allowed && !wasAllowed)
        val active = links.values.filter { it.watch.active }
        val held = links.values.filter { it.watch.held }
        val stored = flags
        watching = active.any { it.watch.sessions.isNotEmpty() }
        notices.retainWork(held.mapTo(mutableSetOf()) { it.id })
        if (notices.granted) explain.value = false
        var next = if (visible || held.isNotEmpty()) now + 60_000 else Long.MAX_VALUE
        next = minOf(next, notices.due ?: Long.MAX_VALUE)
        if (!allowed || paused || (!restoring && held.isEmpty())) {
            if (running) end()
        } else if (running && !restoring) {
            connections().watch(held.mapTo(mutableSetOf()) { it.connection })
            persist(active.filter { !it.watch.reaching })
            val latest = describe(held)
            if (latest != info) {
                if (now - lastUpdate >= 5000 || notices.running != apart) {
                    info = latest
                    lastUpdate = now
                    apart = notices.running
                    notices.update(info, runId)
                } else next = minOf(next, lastUpdate + 5000)
            }
            for (link in held) next = minOf(next, link.watch.deadline ?: Long.MAX_VALUE)
        } else if (!running && !starting && active.isNotEmpty() && stored != null) {
            starting = true
            try {
                start()
            } catch (_: ForegroundServiceStartNotAllowedException) {
                refused()
            }
        }
        timer?.cancel()
        if (next != Long.MAX_VALUE)
            timer = scope.launch {
                delay((next - now).coerceAtLeast(1))
                refresh()
            }
    }

    fun promote(
        restart: Boolean,
        promote: (android.app.Notification) -> Unit,
        stop: () -> Unit,
        action: Intent? = null,
    ) {
        if (action != null) {
            if (!running) {
                try {
                    promote(notices.ongoing(info, runId))
                } catch (_: ForegroundServiceStartNotAllowedException) {
                    refused()
                    notices.answer(action, refused = true)
                    return
                } finally {
                    stop()
                }
            }
            notices.answer(action)
            return
        }
        starting = false
        if (running) return
        runId = UUID.randomUUID().toString()
        seen.clear()
        info = describe(links.values.filter { it.watch.held })
        apart = notices.running
        try {
            promote(notices.ongoing(info, runId))
        } catch (_: ForegroundServiceStartNotAllowedException) {
            stop()
            refused()
            return
        }
        stopService = stop
        lastUpdate = elapsed()
        restoring = restart
        if (restart) saved = null
        if (restart && notices.allowed) restore(runId)
        refresh()
    }

    private fun restore(token: String) {
        scope.launch {
            val (records, sessions) =
                withContext(io) {
                    files.await().run { restore(elapsed()) to sessions() }
                }
            val all = machines.filterNotNull().first()
            if (token != runId || !restoring) return@launch
            sync(all)
            if (notices.allowed) {
                val now = elapsed()
                for ((id, since) in records) {
                    val link = links[id] ?: continue
                    if (link.stream.state.value != MachineState.Idle) continue
                    link.watch.restore(since ?: now, sessions[id].orEmpty())
                    if (link.watch.disconnected(now))
                        notices.stopped(id, link.connection.name, null)
                    else link.connection.start()
                }
            }
            restoring = false
            refresh()
        }
    }

    fun stop(token: String?) {
        if (running && token == runId) {
            paused = true
            end()
        }
    }

    private fun refused() {
        paused = true
        starting = false
        end()
        val now = elapsed()
        val at = wall()
        scope.launch {
            loadedFlags.await()
            val stored = checkNotNull(flags)
            val warn = stored.canWarn(now) && notices.allowed
            remember(
                stored.copy(
                    refused = at,
                    sequence = stored.nextSequence,
                    warned = if (warn) now else stored.warned,
                )
            )
            if (warn) notices.refused()
        }
    }

    private fun end() {
        restoring = false
        notices.retainWork(emptySet())
        for (link in links.values) if (link.watch.pending) link.watch.clear()
        connections().watch(emptySet())
        persist(emptyList())
        stopService?.invoke()
        stopService = null
    }
}
