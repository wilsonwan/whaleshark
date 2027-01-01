package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.compose.ui.unit.Density
import io.github.wilsonwan.whaleshark.computers.JoinResult
import io.github.wilsonwan.whaleshark.computers.OtherComputers
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.ConnectionLog
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MAX_ADDRESSES
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.machines.Machines
import io.github.wilsonwan.whaleshark.machines.costly
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.LinkedTo
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.ServerSettingName
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.sessions.ConnectionLink
import io.github.wilsonwan.whaleshark.setup.MachineSetup
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal const val LAN_REFUSED =
    "Whaleshark may not reach computers on your network. In Android's settings for the app, open Permissions and allow Nearby devices. Or use the computer's Tailscale address."
internal const val SAVE_FAILED =
    "Could not save the change. Check the host keys and available storage."
internal const val DAMAGED = "The saved connections could not be read."

open class WhalesharkApp : Application() {
    internal lateinit var captures: Deferred<File>
    internal lateinit var shell: Shell
    internal lateinit var watch: WatchOwner
    internal lateinit var hub: HubOwner
    internal val quietLine by lazy { machines.quietLine(listOf(Hub.FEATURE)) }
    internal lateinit var shared: SharedSettings
    internal var coloursReady by mutableStateOf(false)
        private set

    internal lateinit var phone: PhoneSettings
    internal lateinit var reading: ReadingSettings
    internal lateinit var voice: VoiceSettings
    internal lateinit var readAloudSettings: ReadAloudSettings
    internal val readAloud by lazy {
        ReadAloud(
            readAloudSettings,
            shell.machines,
            createReadAloudPlayer(),
            ReadingHold(this) { machines.connections },
            { PhoneSpeech(this).voice(readAloudSettings.phoneVoice) },
            scope,
        )
    }

    internal open fun createRecognition(): PhoneRecognition = AndroidRecognition(this)

    internal open fun createReadAloudPlayer() =
        ReadAloudPlayer(scope, ::Speakers, PhoneSound(this)) { readAloudSettings.choice.speed }

    internal val start by lazy { StartSetting(scope, this) }
    internal val sharing by lazy { Sharing(this, scope) }
    internal val widgets by lazy { WidgetFeed(Widgets(this), scope) }
    internal val forge by lazy {
        ForgeOverview(scope, getSharedPreferences("forge", MODE_PRIVATE))
    }
    internal val lock by lazy { AppLock(this, scope, changed = ::lockChanged) }
    internal val updates by lazy { createUpdates(scope) }

    private val buildVersion = BuildConfig.VERSION_NAME.removeSuffix("-debug")

    internal open fun createUpdates(scope: CoroutineScope) =
        Updates(this, scope, buildVersion, installer = { createInstall(scope, buildVersion) })

    internal val builds by lazy {
        BuildInstalls(scope, BuildInstaller(this)) { getSharedPreferences("builds", MODE_PRIVATE) }
    }

    internal val releaseNotes by lazy { createReleaseNotes() }

    internal open fun createReleaseNotes() = ReleaseNotes(BuildConfig.VERSION_NAME)

    private fun createInstall(scope: CoroutineScope, running: String): UpdateInstall? {
        val channel = ReleaseChannel.of(running)
        val key = releaseKey(assets, channel) ?: return null
        val files = ReleaseFiles(running, key)
        val store = { getSharedPreferences("updates", MODE_PRIVATE) }
        return UpdateInstall(scope, files, PhoneInstaller(this, channel), store, ::updateWait)
    }

    private fun archiveGone(): suspend (String) -> Boolean =
        if (ReleaseChannel.of(buildVersion) == ReleaseChannel.NIGHTLY)
            ReleaseArchives(buildVersion)::gone
        else { _ -> false }

    internal fun updateWait() =
        when (readAloud.player.phase) {
            ReadingPhase.STARTING,
            ReadingPhase.PLAYING -> InstallState.Waiting.READING
            ReadingPhase.PAUSED -> InstallState.Waiting.PAUSED
            ReadingPhase.FAILED,
            null ->
                InstallState.Waiting.SESSION.takeIf {
                    shell.machines.value.orEmpty().any { it.sessions?.occupied == true }
                }
        }

    internal fun lookForUpdates() {
        scope.launch { updates.start() }
    }

    private val visible = MutableStateFlow(false)
    internal val drawing by lazy { PageDrawing(this, visible, { lock.locked }, ::visualZoom) }

    private val visualNotes by lazy {
        VisualNotes({ noBackupFilesDir }, scope, end = ::processEnd)
    }

    /** What a visual in a message has. */
    private fun visualZoom(): Int {
        val phone = Density(this)
        return visualZoom(Density(phone.density, phone.fontScale * reading.messages.scale))
    }

    private fun lockChanged(settings: LockSettings) {
        if (settings.enabled) watch.notices.forgetShown()
        watch.refresh()
        scope.launch(Dispatchers.IO) { Widgets(this@WhalesharkApp).render() }
    }

    internal lateinit var machines: Machines
    internal lateinit var others: OtherComputers
    internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    internal val closing = ClosingReports(this, scope)

    private val helps = mutableMapOf<MachineEntry, ConnectionHelp>()

    /** The connection help of [entry], kept with its result while the app runs. */
    internal fun connectionHelp(entry: MachineEntry) =
        helps.getOrPut(entry) {
            ConnectionHelp(
                entry,
                shell::network,
                scope,
                ways = { shell.ways(entry) },
                check = shell::check,
            )
        }

    internal open fun createWatch(scope: CoroutineScope) =
        WatchOwner(this, scope, { machines.connections })

    internal open fun createHub(scope: CoroutineScope) = hubOwner(scope)

    internal open fun createMachines(prompts: PromptQueue) =
        Machines(this, prompts, visuals = drawing)

    internal open fun createServerPanel(
        connection: MachineConnection,
        setup: MachineSetup,
    ): ServerPanel = MachineServerPanel(connection, setup, scope, added)

    internal val drafts =
        Drafts(
            DraftFiles { noBackupFilesDir },
            AutomationForms(AutomationFormFile { noBackupFilesDir }),
            Outbox(OutboxFiles { noBackupFilesDir }),
        )
    internal val forgeForms = ForgeFormFile { noBackupFilesDir }
    private val recentModels = RecentModels(scope, this)
    private val keptChoices = KeptChoices(scope, this)
    private val comments = KeptComments(scope, this)
    internal val toBring = ProjectsToBring(scope, this)
    private val seen = KeptSeen(scope, this)
    private val places = KeptPlaces(scope, this)
    private val folds = KeptFolds(scope, this)
    internal val shownOnly = KeptShownOnly(scope, this)
    private val chatCards = KeptCards(scope, this)
    private val overviews = KeptOverviews(scope, this)
    private val adding = KeptAdding(scope, this)
    private val pauses = KeptPauses(scope, this)
    private val proofSound = ProofSound(scope, this)
    internal lateinit var proofVideos: ProofVideos
        private set

    internal val added = AddedConnections(scope, this)
    internal val answers
        get() = drafts.answers

    private val signInHold by lazy { SignInHold(this) { machines.connections } }

    private val pages by lazy {
        WebPages(this, scope) { File(noBackupFilesDir, "open-page") }
    }
    private val browsers by lazy { Browsers(pages, scope) }

    internal open fun createSessions(
        connection: MachineConnection,
        project: MutableStateFlow<String?>,
    ) =
        MachineSessions(
                ConnectionLink(connection),
                connection.entry.name,
                scope,
                project,
                machineId = connection.entry.id,
                drafts = drafts,
                recentModels = recentModels,
                keptChoices = keptChoices,
                comments = comments,
                toBring = toBring,
                seen = seen,
                places = places,
                folds = folds,
                keptCards = chatCards,
                overviews = overviews,
                keptPauses = pauses,
                awake = SleepingClock,
            )
            .also { sessions ->
                sessions.computers = { shell.machines.value.orEmpty().mapNotNull { it.sessions } }
                sessions.linkedServer = lookup@{ other ->
                    val all = shell.machines.value.orEmpty()
                    val here = all.find { it.sessions === sessions }?.serverId ?: return@lookup null
                    val there = all.find { it.sessions === other }?.serverId ?: return@lookup null
                    val states = hub.linked.picture.value.states
                    val to = states[here]?.to?.find { it.computer == there }
                    val from = states[there]?.from?.find { it.computer == here }
                    there.takeIf { to != null && to.state != LinkedTo.NEW && to.key == from?.key }
                }
                sessions.browsers = browsers
                sessions.library.kept = adding
                sessions.costly = getSystemService(ConnectivityManager::class.java).costly()
                sessions.gitHub.keepOpen = { signInHold.keep(connection) }
                sessions.setups.keepOpen = { signInHold.keep(connection) }
                sessions.acp.keepOpen = { machines.connections.keep(connection) }
                sessions.mcp.signIn.keepOpen = { signInHold.keep(connection) }
                sessions.mcp.signIn.leaveBrowser = { comeToFront() }
                sessions.closing = { updates.install?.closing == true || builds.closing }
                sessions.drawing = { drawing.busy }
                sessions.installs = builds
                sessions.proofVideos = proofVideos
                sessions.proofSound = proofSound
                sessions.visualNotes = visualNotes
                sessions.drawSvg = { svg, room -> drawing.draw(svg, room) }
                sessions.fetchFirst = { phone.fetchBeforeWorktree }
                sessions.waitForEnd = { phone.waitForEnd }
                sessions.changesStart = { phone.changesStart }
                sessions.missingSpeech = { cloud, name ->
                    val wanted = voice.computer(cloud)
                    val saved = wanted?.let { shell.machines.value.orEmpty().forSpeech(it) }
                    val listed = shared.computers.entries.value.find { it.id == wanted }
                    SpeechProblem(wanted, saved?.name ?: name ?: listed?.name, cloud, false)
                }
                sessions.dictationMachine = { cloud ->
                    val wanted = voice.computer(cloud)
                    if (wanted == null) sessions
                    else shell.machines.value.orEmpty().forSpeech(wanted)?.sessions
                }
                sessions.dictationEngine = { voice.engine(shell.computer(connection.entry.id)) }
                sessions.dictation.enable(phone.dictationEnabled)
                sessions.movedSpeech = { voice.movedSpeech(it, sessions.name) }
            }

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        closing.watch()
    }

    override fun onCreate() {
        super.onCreate()
        scope.launch { closing.load() }
        captures = scope.async(Dispatchers.IO) { captureFolder(cacheDir) }
        val videos = scope.async(Dispatchers.IO) { emptyFolder(cacheDir, "proof-videos") }
        proofVideos = ProofVideos { videos.await() }
        shared = sharedSettings(scope, this)
        phone = PhoneSettings(scope, this, shared = shared, recognition = createRecognition())
        scope.launch { recentModels.load() }
        scope.launch { keptChoices.load() }
        scope.launch { comments.load() }
        scope.launch { toBring.load() }
        scope.launch { seen.load() }
        scope.launch { places.load() }
        scope.launch { folds.load() }
        scope.launch { chatCards.load() }
        scope.launch { overviews.load() }
        scope.launch { adding.load() }
        scope.launch { pauses.load() }
        scope.launch { proofSound.load() }
        reading = ReadingSettings(scope, this, shared = shared)
        voice = VoiceSettings(scope, this, shared = shared)
        readAloudSettings = ReadAloudSettings(scope, this, shared = shared)
        val prompts = PromptQueue()
        machines = createMachines(prompts)
        shell =
            Shell(
                prompts,
                machines,
                scope,
                { noBackupFilesDir },
                ::createSessions,
                ::createServerPanel,
                drafts,
                { machine ->
                    drafts.removeMachine(machine)
                    scope.launch { drafts.forgetProofs(machine) }
                    scope.launch { drafts.outbox.save() }
                    recentModels.forget(machine)
                    keptChoices.forget(machine)
                    comments.forget(machine)
                    toBring.forget(machine)
                    seen.forget(machine)
                    places.forget(machine)
                    folds.forget(machine)
                    shownOnly.forget(machine)
                    chatCards.forget(machine)
                    overviews.forget(machine)
                    adding.forget(machine)
                    pauses.forget(machine)
                },
                voice::rename,
                added,
                OrderedPreferences("removed-computers", scope, this),
                archiveGone(),
            ) {
                Build.VERSION.SDK_INT < 37 ||
                    checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) ==
                        PackageManager.PERMISSION_GRANTED
            }
        shared.onChange { name ->
            if (
                ServerSettingName.of(name)?.followed in
                    setOf(FollowedSetting.PRICE_OVERRIDES, FollowedSetting.MODEL_ALIASES)
            )
                scope.launch { shell.usage.pricesChanged() }
        }
        others =
            OtherComputers(
                shared.computers,
                PhoneEntrance(shell),
                scope,
                SystemClock::elapsedRealtime,
            )
        others.follow(scope, shell.machines)
        watch = createWatch(scope)
        hub = createHub(scope)
        machines.onVisibility = {
            visible.value = it
            watch.visibility(it)
            hub.visibility(it)
        }
        machines.onNetworkChange = { scope.launch { hub.networkChanged() } }
        shared.onChange { name ->
            if (name == Settings.dictationEnabled.name) {
                val enabled = shared[Settings.dictationEnabled]
                if (!enabled) sharing.pending.removeAll { it.speak }
                shell.machines.value.orEmpty().forEach { it.sessions?.dictation?.enable(enabled) }
                widgets.draw()
            }
        }
        scope.launch {
            drafts.load()
            launch { drafts.keep() }
            drafts.outbox.load()
            drafts.cleanCopies()
            drafts.automations.load()
            launch { drafts.automations.keep() }
            forgeForms.load(drafts.forge)
            launch { forgeForms.keep(drafts.forge) }
            shownOnly.load()
            shell.load()
            start.load { !shell.machines.value.isNullOrEmpty() }
        }
        scope.launch {
            phone.load()
            coloursReady = true
            snapshotFlow { phone.colours }.onEach { widgets.draw() }.launchIn(scope)
            reading.load()
            voice.load()
            readAloudSettings.load()
            shared.followAll(scope, shell.machines)
            hub.load()
        }
        scope.launch { lock.load() }
        Looper.myQueue().addIdleHandler {
            scope.launch { pages.clean() }
            false
        }
        Shortcuts(this).follow(scope, shell.machines, lock.settings)
        widgets.follow(shell.machines, reading)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        phone.refreshWallpaper()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level < TRIM_MEMORY_BACKGROUND) return
        for (machine in shell.machines.value.orEmpty()) machine.sessions?.let {
            it.scope.launch { it.actions.forgetLeft() }
        }
    }

    override fun onTerminate() {
        closing.close()
        scope.cancel()
        machines.close()
        super.onTerminate()
    }
}

internal data class Machine(
    val entry: MachineEntry,
    val name: String,
    val connection: MachineConnection?,
    val project: MutableStateFlow<String?>,
    val sessions: MachineSessions?,
    val setup: MachineSetup?,
    val server: ServerPanel?,
    val icon: MachineIcon = MachineIcon.SERVER,
    val serverId: String? = null,
) {
    /** What saved choices name the computer by. */
    val computer
        get() = serverId ?: entry.id
}

internal sealed interface AddState {
    data object Idle : AddState

    data object Saving : AddState

    data class Saved(val entry: MachineEntry) : AddState
}

/** How long a server keeps a code. */
private val CODE_LIFETIME = 5.minutes

internal data class ConfirmRemoval(val pins: Map<Address, HostKey>)

internal class Shell(
    val prompts: PromptQueue,
    private val engine: Machines,
    private val scope: CoroutineScope,
    folder: () -> File,
    private val createSessions: (MachineConnection, MutableStateFlow<String?>) -> MachineSessions,
    private val createServerPanel: (MachineConnection, MachineSetup) -> ServerPanel,
    val drafts: Drafts,
    private val removeDrafts: (String) -> Unit,
    private val renameComputer: (from: String, to: String) -> Unit,
    private val added: AddedConnections,
    private val removedComputers: OrderedPreferences,
    private val archiveGone: suspend (url: String) -> Boolean,
    private val allowed: () -> Boolean,
) {
    private val connections
        get() = engine.connections

    val keys
        get() = engine.phoneKeys

    fun network() = engine.network()

    suspend fun check(entry: MachineEntry, way: Way, log: ConnectionLog) =
        engine.check(entry, way, log)

    fun ways(entry: MachineEntry) = waysTo(entry, connections.get(entry.id)?.ways?.value)

    private val known
        get() = engine.knownHosts

    private val file by lazy { SavedMachines(folder, known) }
    private val identities = SeenIdentities(folder)
    val lists = KeptLists(folder)
    private val firstLists = mutableMapOf<String, SavedList>()
    private val listChanges = ListChangeFiles(folder)
    private val writing = Mutex()
    @Volatile private var seen = emptyMap<String, Identity>()
    private val made = mutableMapOf<String, Int>()
    private val told = mutableMapOf<String, ToldServer>()
    val addState = MutableStateFlow<AddState>(AddState.Idle)

    /**
     * What was typed for a connection that is not added yet, by the id of the listed computer it is
     * for, or an empty id. It holds no password and no code.
     */
    val typed = mutableMapOf<String, Form>()
    var reviewing: ListedComputer? = null
    val pendingPermission = MutableStateFlow<String?>(null)
    val machines = MutableStateFlow<List<Machine>?>(null)
    val usage = UsageState()
    val message = MutableStateFlow<String?>(null)
    private val changes = Mutex()
    private val hubRoutes = mutableMapOf<String, List<Address>>()
    private val entries
        get() = machines.value.orEmpty().map { it.entry }

    suspend fun load() = changes.withLock {
        val loaded =
            withContext(Dispatchers.IO) {
                try {
                    file.readIfPresent()
                } catch (_: Exception) {
                    Saved(emptyList(), true)
                }
            }
        val saved = loaded ?: Saved(emptyList())
        if (saved.damaged) message.value = DAMAGED
        added.load()
        seen = withContext(Dispatchers.IO) { identities.read() }
        val ids = saved.entries.map { it.id }
        if (loaded != null && !saved.damaged) drafts.outbox.keepOnly(ids.toSet())
        withContext(Dispatchers.IO) {
            lists.keepOnly(ids)
            for (id in ids) lists.readSaved(id)?.let { firstLists[id] = it }
        }
        hubRoutes.clear()
        hubRoutes.putAll(withContext(Dispatchers.IO) { engine.learnedWays.hubRoutes() })
        for ((id, identity) in seen) identity.server?.let { renameComputer(id, it) }
        publish(saved.entries)
    }

    private fun publish(all: List<MachineEntry>) {
        val permission = allowed()
        connections.update(
            all.mapNotNull { entry ->
                entry.reachable(Build.VERSION.SDK_INT, permission)
                    ?: hubRoutes[entry.id]
                        .orEmpty()
                        .filterNot(Address::isLan)
                        .takeIf { it.isNotEmpty() }
                        ?.let { entry.copy(onlyLearned = it.toSet()) }
            }
        )
        val previous = machines.value.orEmpty().associateBy { it.entry.id }
        val entries = all.associateBy { it.id }
        for ((id, machine) in previous) {
            val replaced = machine.connection !== connections.get(id)
            if (replaced) {
                machine.sessions?.cancel()
                told -= id
            }
            if (id !in entries) removeDrafts(id)
            if (replaced || machine.entry != entries[id]) {
                machine.server?.close()
                machine.setup?.cancel()
            }
        }
        if (seen.keys.any { it !in entries }) remember(seen.filterKeys { it in entries })
        show(
            all.map { entry ->
                val old = previous[entry.id]
                val connection = connections.get(entry.id)
                val project = old?.project ?: MutableStateFlow<String?>(null)
                val sessions =
                    if (connection === old?.connection) old?.sessions
                    else
                        connection?.let {
                            createSessions(it, project).also { sessions ->
                                sessions.made = made.merge(entry.id, 1, Int::plus) ?: 1
                                keepList(entry.id, sessions)
                                follow(entry.id, sessions)
                            }
                        }
                val setup =
                    if (connection === old?.connection && entry == old?.entry) old.setup
                    else
                        connection?.let { link ->
                            MachineSetup(link, scope, archiveGone) { target ->
                                target.pinnedAt in entry.addresses &&
                                    !listOf(target.pinnedAt, target.address)
                                        .needPermission(Build.VERSION.SDK_INT, allowed())
                            }
                        }
                val server =
                    if (setup === old?.setup) old?.server
                    else setup?.let { createServerPanel(checkNotNull(connection), it) }
                Machine(entry, entry.name, connection, project, sessions, setup, server)
            }
        )
        keepServers()
    }

    private fun show(all: List<Machine>) {
        val names = shownNames(all.map { it.entry }, seen)
        usage.keepOnly(all.mapNotNull { m -> m.sessions?.let { m.entry.id to it } }.toMap())
        machines.value =
            all.map { machine ->
                    val name = names.getValue(machine.entry.id)
                    machine.connection?.name = name
                    machine.sessions?.name = name
                    machine.copy(
                        name = name,
                        icon = seen[machine.entry.id]?.icon ?: MachineIcon.SERVER,
                        serverId = seen[machine.entry.id]?.server,
                    )
                }
                .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
    }

    private fun keepList(id: String, sessions: MachineSessions) {
        val first = firstLists.remove(id)
        val last = KeptList(id, lists, first?.snapshot, first?.access)
        sessions.last = last
        last.follow(sessions.scope, sessions.link.directory, sessions.link.state)
        sessions.listChanges.start(listChanges)
    }

    private fun follow(id: String, sessions: MachineSessions) {
        sessions.scope.launch {
            sessions.link.directory.snapshot
                .mapNotNull { it.machine }
                .distinctUntilChanged()
                .collect { machine ->
                    val identity =
                        machine.identity?.let {
                            it.copy(icon = it.icon ?: seen[id]?.icon, server = seen[id]?.server)
                        }
                    if (identity == seen[id]) return@collect
                    remember(if (identity == null) seen - id else seen + (id to identity))
                    machines.value?.let(::show)
                    keepServers()
                }
        }
        sessions.scope.launch {
            val link = sessions.link
            combine(link.state, link.directory.activity, link.directory.snapshot) {
                    state,
                    activity,
                    snapshot ->
                    val server = snapshot.machine?.serverId
                    val epoch = snapshot.cursor?.epoch
                    if (state !is MachineState.Connected || !activity.current) null
                    else if (server == null || epoch == null) null else ToldServer(server, epoch)
                }
                .distinctUntilChanged()
                .collect { server ->
                    if (server == null) told -= id else told[id] = server
                    keepServers()
                }
        }
    }

    /** What saved choices name the computer at a connection by. */
    fun computer(connection: String) = seen[connection]?.server ?: connection

    private fun keepServers() {
        val listed = entries.map { it.id }
        val held = settleServers(listed.map { ServerAt(it, seen[it]?.server, told[it]) })
        val before = seen
        val after = before.mapValues { (id, identity) ->
            if (id in listed) identity.copy(server = held[id]) else identity
        }
        if (after == before) return
        for ((id, identity) in after) {
            val server = identity.server ?: continue
            val previous = before.getValue(id).server
            if (server == previous) continue
            removedComputers.save { remove(server) }
            renameComputer(id, server)
            if (previous != null && after.values.none { it.server == previous })
                renameComputer(previous, server)
        }
        remember(after)
        machines.value?.let(::show)
    }

    private fun remember(identities: Map<String, Identity>) {
        seen = identities
        scope.launch(Dispatchers.IO) {
            writing.withLock {
                try {
                    this@Shell.identities.write(seen)
                } catch (_: IOException) {}
            }
        }
    }

    fun refreshPermission() {
        if (machines.value != null) publish(entries)
    }

    fun knownKeys(computer: ListedComputer): Set<HostKey> {
        val unsettled = entries.filter { seen[it.id]?.server == null }
        return known.remembered(computer.id) + keysAt(unsettled, computer.reachedAt())
    }

    private fun keysAt(connections: List<MachineEntry>, addresses: List<Address>) =
        connections.flatMap { entry -> addresses.mapNotNull { known.find(entry.id, it) } }.toSet()

    fun keepKeys(computer: ListedComputer, pins: Map<Address, HostKey>) =
        known.remember(computer.id, pins)

    suspend fun knock(user: String, pins: Map<Address, HostKey>) = engine.knock(user, pins)

    fun hubLeadsTo(computer: String) = engine.hubWays.leadsTo(computer)

    suspend fun knockThroughHub(computer: ListedComputer, pin: Pair<Address, HostKey>) =
        engine.knockThroughHub(computer.id, computer.user, pin)

    /** Saves [computer] of the list with [pins] for its addresses, and connects to it. */
    suspend fun takeIn(computer: ListedComputer, pins: Map<Address, HostKey>): JoinResult =
        withContext(NonCancellable + Dispatchers.Main.immediate) {
            changes.withLock {
                val result = saveComputer(computer, pins, automatic = false)
                if (result is JoinResult.Joined) removedComputers.write { remove(computer.id) }
                result
            }
        }

    suspend fun fromHub(computer: ListedComputer): JoinResult = changes.withLock {
        if (!computer.canConnect || removedComputers.read { it.contains(computer.id) } == true)
            return@withLock JoinResult.NoAccess
        try {
            val addresses = computer.reachedAt().distinctBy { it.toString().lowercase() }
            val result = joinFromHub(computer, addresses)
            if (result !is JoinResult.Joined) return@withLock result
            val entry = entries.first { it.id == result.connection }
            val extra = addresses.filter { address -> entry.addresses.none(address::same) }
            if (extra.isNotEmpty()) {
                withContext(Dispatchers.IO) {
                    engine.learnedWays.keepHub(entry.id, computer.id, extra)
                }
                hubRoutes[entry.id] = extra
                val connection = connections.get(entry.id)
                if (connection == null || connection.entry.onlyLearned != null) publish(entries)
                if (connection != null && connections.get(entry.id) === connection)
                    connection.hubRoutesChanged()
            }
            result
        } catch (_: IOException) {
            JoinResult.NotSaved(SAVE_FAILED)
        }
    }

    private suspend fun joinFromHub(
        computer: ListedComputer,
        addresses: List<Address>,
    ): JoinResult {
        val keys = computer.keys()
        if (keys.isEmpty()) return JoinResult.NoAccess
        val saved = entries.filter { seen[it.id]?.server == computer.id }
        val knownAt = entries.filter { entry ->
            entry.addresses.any { address -> addresses.any(address::same) }
        }
        val before =
            withContext(Dispatchers.IO) {
                val byId =
                    saved
                        .flatMap { pins(it).values }
                        .toSet()
                        .ifEmpty {
                            known.remembered(computer.id)
                        }
                val byAddress = keysAt(knownAt, addresses)
                if (byId.isNotEmpty() && byAddress.any { it !in byId })
                    return@withContext emptySet()
                byId.ifEmpty { byAddress }.ifEmpty { keys.toSet() }
            }
        val key = keys.firstOrNull { it in before } ?: return JoinResult.OtherKey
        for (one in knownAt) {
            val expected = expected(one.id)
            if (expected.isNotEmpty() && key.fingerprint !in expected) return JoinResult.OtherKey
        }
        val pins = addresses.take(MAX_ADDRESSES).associateWith { key }
        val entry = saved.firstOrNull() ?: computer.form(pins.keys).duplicate(entries)
        if (entry != null) {
            if (seen[entry.id]?.server?.let { it != computer.id } == true)
                return JoinResult.OtherKey
            val extra = addresses.filter { address -> entry.addresses.none(address::same) }
            val merged = (entry.addresses + extra).take(MAX_ADDRESSES)
            val retained = pins.filterKeys { address -> merged.any(address::same) }
            return if (merged == entry.addresses) pinTo(entry, retained, automatic = true)
            else
                withContext(NonCancellable) {
                    val next = entry.copy(addresses = merged)
                    val updated = entries.map { if (it.id == entry.id) next else it }
                    withContext(Dispatchers.IO) { file.write(updated, next, retained) }
                    publish(updated)
                    JoinResult.Joined(entry.id)
                }
        }
        return withContext(NonCancellable) { saveComputer(computer, pins, automatic = true) }
    }

    private suspend fun saveComputer(
        computer: ListedComputer,
        pins: Map<Address, HostKey>,
        automatic: Boolean,
    ): JoinResult {
        val form = computer.form(pins.keys)
        form.duplicate(entries)?.let {
            return pinTo(it, pins, automatic)
        }
        if (entries.size >= MAX_MACHINES) return JoinResult.NotSaved(FULL)
        val next = form.entry(UUID.randomUUID().toString())
        val updated = entries + next
        try {
            withContext(Dispatchers.IO) { file.write(updated, next, pins) }
        } catch (_: Exception) {
            return JoinResult.NotSaved(SAVE_FAILED)
        }
        remember(seen + (next.id to computer.identity(server = computer.id)))
        added.add(next.id)
        publish(updated)
        if (!automatic) connections.get(next.id)?.connect()
        return JoinResult.Joined(next.id)
    }

    private suspend fun saveAddresses(
        entry: MachineEntry,
        pins: Map<Address, HostKey>,
    ): MachineEntry? {
        val extra = pins.keys.filter { entry.addresses.none(it::same) }
        if (entry.addresses.size + extra.size > MAX_ADDRESSES) throw IOException(SAVE_FAILED)
        val next = entry.copy(addresses = entry.addresses + extra)
        val updated = entries.map { if (it.id == entry.id) next else it }
        val agrees =
            withContext(Dispatchers.IO) {
                if (
                    pins.any { (address, key) ->
                        known.find(entry.id, address) !in listOf(null, key)
                    }
                )
                    return@withContext false
                if (extra.isEmpty())
                    return@withContext pins.all { (address, key) ->
                        known.trustIfUnknown(entry.id, address, key) == key
                    }
                file.write(updated, next, pins)
                true
            }
        if (!agrees) return null
        if (extra.isNotEmpty()) publish(updated)
        return next
    }

    private suspend fun pinTo(
        entry: MachineEntry,
        pins: Map<Address, HostKey>,
        automatic: Boolean,
    ): JoinResult {
        try {
            if (saveAddresses(entry, pins) == null) return JoinResult.OtherKey
        } catch (_: IOException) {
            return JoinResult.NotSaved(SAVE_FAILED)
        }
        if (automatic) connections.get(entry.id)?.admitted()
        else {
            added.add(entry.id)
            connections.get(entry.id)?.connect()
        }
        return JoinResult.Joined(entry.id)
    }

    /** The connection that leads to the server [id]. */
    fun connectionTo(id: String) = entries.find { seen[it.id]?.server == id }?.id

    /** The fingerprints that the person's list has for a connection made from it by hand. */
    fun expected(connection: String) = seen[connection]?.expected.orEmpty()

    fun needsPermission(addresses: List<Address>) =
        addresses.needPermission(Build.VERSION.SDK_INT, allowed())

    fun needsPermission(entry: MachineEntry) =
        entry.needsPermission(Build.VERSION.SDK_INT, allowed())

    fun connect(id: String) {
        refreshPermission()
        connections.get(id)?.connect()
    }

    suspend fun pins(entry: MachineEntry) =
        withContext(Dispatchers.IO) {
            entry.addresses
                .mapNotNull { address -> known.find(entry.id, address)?.let { address to it } }
                .toMap()
        }

    private suspend fun endListPairing(id: String) {
        firstLists.remove(id)
        val sessions = machines.value?.find { it.entry.id == id }?.sessions
        if (sessions != null) sessions.listChanges.endPairing()
        else
            withContext(Dispatchers.IO) {
                listChanges.forget(id)
                lists.drop(id)
            }
    }

    suspend fun forget(id: String, address: Address) =
        withContext(Dispatchers.Main.immediate) {
            changes.withLock {
                endListPairing(id)
                withContext(Dispatchers.IO) { known.forget(id, address) }
            }
        }

    val lettingIn =
        LettingIn(scope, allowed, engine::askToLetIn) { code, address, already ->
            add(code.form, code.pins, code.once?.publicKey?.takeIf { already }, pairedAt = address)
        }

    private fun tellArrived(id: String, oneTimeKey: ByteArray) {
        val connection = connections.get(id) ?: return
        scope.launch {
            withTimeoutOrNull(CODE_LIFETIME) {
                val connected = connection.state.filterIsInstance<MachineState.Connected>().first()
                if (Phones.FEATURE !in connected.features) return@withTimeoutOrNull
                val call = Phones.arrived(oneTimeKey)
                try {
                    connection.call(call.method.name, call.params, connected)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {}
            }
        }
    }

    /**
     * [arrived] is the one-time public key of a code that this phone did not need to get in.
     * [listed] is what the person's list says of the computer, for one that comes from there.
     */
    fun add(
        form: Form,
        pins: Map<Address, HostKey>,
        arrived: ByteArray? = null,
        listed: ListedComputer? = null,
        pairedAt: Address? = null,
    ) {
        if (!addState.compareAndSet(AddState.Idle, AddState.Saving)) return
        scope.launch {
            try {
                changes.withLock {
                    val saved = if (pins.isEmpty()) null else form.duplicate(entries)
                    if (saved != null) {
                        val address = requireNotNull(pairedAt)
                        if (arrived == null) endListPairing(saved.id)
                        val next =
                            checkNotNull(
                                saveAddresses(saved, mapOf(address to pins.getValue(address)))
                            )
                        added.add(next.id)
                        addState.value = AddState.Saved(next)
                        if (arrived != null) tellArrived(next.id, arrived)
                        return@withLock
                    }
                    val next = form.entry(UUID.randomUUID().toString())
                    val updated = entries + next
                    if (listed != null) {
                        seen = seen + (next.id to listed.identity(expected = listed.fingerprints()))
                        withContext(Dispatchers.IO) { writing.withLock { identities.write(seen) } }
                    }
                    withContext(Dispatchers.IO) { file.write(updated, next, pins) }
                    added.add(next.id)
                    publish(updated)
                    typed.clear()
                    addState.value = AddState.Saved(next)
                    if (arrived != null) tellArrived(next.id, arrived)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                message.value = SAVE_FAILED
            } finally {
                addState.compareAndSet(AddState.Saving, AddState.Idle)
            }
        }
    }

    private suspend fun changeKeys(change: suspend () -> Unit) {
        try {
            withContext(Dispatchers.IO) { change() }
        } catch (_: Exception) {
            message.value = "Some host keys could not be removed."
        }
    }

    suspend fun edit(
        old: MachineEntry,
        form: Form?,
        confirmed: Map<Address, HostKey>,
    ): ConfirmRemoval? =
        withContext(NonCancellable + Dispatchers.Main.immediate) {
            changes.withLock {
                require(old in entries)
                val next = form?.entry(old.id)
                val removed =
                    old.addresses.filter { a -> next?.addresses.orEmpty().none { a.same(it) } }
                val forget =
                    if (next == null) removed
                    else {
                        val current = pins(old)
                        val pinned = removed.filter { it in current }
                        if (pinned.any { current[it] != confirmed[it] })
                            return@withLock ConfirmRemoval(current)
                        pinned
                    }
                val updated = (entries - old) + listOfNotNull(next)
                val server = seen[old.id]?.server
                withContext(Dispatchers.IO) { file.write(updated) }
                val moved = next?.user != old.user || next.addresses != old.addresses
                seen[old.id]
                    ?.takeIf { moved && next != null }
                    ?.let { remember(seen + (old.id to it.copy(server = null))) }
                if (moved) {
                    hubRoutes.remove(old.id)
                    firstLists.remove(old.id)
                    machines.value?.find { it.entry.id == old.id }?.sessions?.listChanges?.retire()
                    withContext(Dispatchers.IO) { listChanges.forget(old.id) }
                }
                if (next == null) {
                    if (server != null && updated.none { seen[it.id]?.server == server })
                        removedComputers.write { putBoolean(server, true) }
                    added.remove(old.id)
                }
                changeKeys {
                    if (next == null && server != null) known.remember(server, pins(old))
                }
                publish(updated)
                changeKeys {
                    if (moved) lists.drop(old.id)
                    if (moved) engine.learnedWays.forget(old.id)
                    for (address in forget) known.forget(old.id, address)
                }
                null
            }
        }
}
