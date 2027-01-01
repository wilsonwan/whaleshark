package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.machines.androidLog
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import java.io.File
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.withContext

/** An item in the conversation of a session, and how many pixels of it are above the page. */
internal data class SessionPlace(
    val session: String,
    val item: String,
    val seq: Long,
    val above: Int? = null,
    val mark: Boolean = false,
)

internal class MachineSessions(
    val link: MachineLink,
    name: String,
    parent: CoroutineScope,
    val project: MutableStateFlow<String?>,
    val worker: CoroutineDispatcher = Dispatchers.Default,
    val machineId: String = name,
    val drafts: Drafts = Drafts(),
    val clock: TimeSource = TimeSource.Monotonic,
    awake: TimeSource = clock,
    private val recentModels: RecentModels = RecentModels(),
    private val keptChoices: KeptChoices = KeptChoices(),
    val comments: KeptComments = KeptComments(),
    toBring: ProjectsToBring = ProjectsToBring(),
    val seen: KeptSeen = KeptSeen(),
    places: KeptPlaces = KeptPlaces(),
    val folds: KeptFolds = KeptFolds(),
    keptCards: KeptCards = KeptCards(),
    val overviews: KeptOverviews = KeptOverviews(),
    val keptPauses: KeptPauses = KeptPauses(),
) {
    /** What messages call this connection. */
    var name by mutableStateOf(name)

    internal val scope = parent + SupervisorJob(parent.coroutineContext.job)
    var useWarning by mutableStateOf<Pair<Connected, String?>?>(null)
    val actions = SessionActions(link, { this.name }, scope, worker, log = androidLog::line)
    var computers: () -> List<MachineSessions> = { listOf(this) }
    var linkedServer: (MachineSessions) -> String? = { null }
    val dictation = ComposerDictation(this)
    var microphone: io.github.wilsonwan.whaleshark.dictation.Microphone? = null

    /** What reads answers in a voice conversation instead of this phone's own voice. */
    var speaker: (() -> Speaker)? = null
    var speakers: () -> SoundOutput = { Speakers() }

    /** Whether a new worktree from a remote branch fetches it first, as this phone is set. */
    var fetchFirst: () -> Boolean = { true }

    /** Whether messages wait for the end of a turn, as this person set it. */
    var waitForEnd: () -> Boolean = { false }

    /** How files in Changes start, as this person set it. */
    var changesStart: () -> String = { Settings.changesStart.initial }

    /** Whether the app may close at any moment, so that no dictation or upload should start. */
    var closing: () -> Boolean = { false }

    /** Installs builds on this phone, or null where it cannot. */
    var installs: BuildInstalls? = null

    /** Keeps the videos of proofs on this phone while the app runs. */
    lateinit var proofVideos: ProofVideos

    var pdfSurface: @Composable (PdfReading) -> Unit = { PdfSurface(it) }
    var mediaFilms: (android.media.MediaDataSource) -> Film = { PhoneFilm(it) }
    var films: (File) -> Film = { PhoneFilm(it) }

    /** Whether the sentences of a video are read aloud on this phone. */
    var proofSound = ProofSound()

    /** Whether an SVG is drawn out of sight, in the process that draws the shown ones too. */
    var drawing: () -> Boolean = { false }

    /** Which visuals the app did not survive, or null where nothing is noted. */
    var visualNotes: VisualNotes? = null

    /** Draws an SVG for a room, or gives null when it cannot be drawn. */
    var drawSvg: suspend (ByteArray, PictureRoom) -> DecodedPicture? = { _, _ -> null }

    var uploads by mutableIntStateOf(0)

    /**
     * Whether the end of the app would lose what the person is saying, attaching or signing in to.
     */
    val occupied
        get() =
            dictation.busy ||
                uploads > 0 ||
                composer?.conversation != null ||
                newSession.conversation != null ||
                gitHub.running ||
                mcp.signIn.running

    var missingSpeech: (Boolean, String?) -> SpeechProblem = { cloud, name ->
        SpeechProblem(null, name, cloud, false)
    }

    var dictationMachine: (cloud: Boolean) -> MachineSessions? = { this }

    /** The engine the person chose for dictation on this connection. */
    var dictationEngine: () -> String = { LOCAL_ENGINE }

    /**
     * What to say as a dictation starts with an engine that another device chose since the last.
     */
    var movedSpeech: (engine: String) -> String? = { null }
    val selected = MutableStateFlow<String?>(null)

    /** Where in a session its conversation goes once it is open. */
    var conversationFind by mutableStateOf<ConversationFind?>(null)
    var place by mutableStateOf<SessionPlace?>(null)

    /** Where the open conversation is being read, or null at its end. */
    var reading: SessionPlace? = null

    /** Which one this is of those that the running app made for the connection. */
    var made = 0

    /** What the list shows until the server sent its own. */
    var last: KeptList? = null
        set(value) {
            field = value
            icons.observe(shownDirectory())
        }

    val connection
        get() = link.state.value as? Connected

    var folderApprovalsSupported by
        mutableStateOf(FOLDER_APPROVALS in connection?.features.orEmpty())
        private set

    var lastAttachmentLimits by mutableStateOf(attachmentLimits(connection?.features.orEmpty()))
        private set

    var restartSupported by mutableStateOf(RESTART_AGENT in connection?.features.orEmpty())
        private set

    val forge = ForgeNavigation(this)
    val archives = ArchivedSessions(this)
    val moving = SessionMoving(this)
    val fileRequests = FileRequests(clock)
    val watching = PullWatchActions(this)
    val links = LinkBooks(this)
    val devices = DeviceBook(this)
    val automations = AutomationBook(this)
    val missions = MissionBook(this)
    val projectMoves = ProjectMoves(this)
    val folderMoves = mutableStateMapOf<String, Unit>()
    val projectUsage = ProjectUsage(this)
    val cards = CardBook(this, keptCards)
    val library = LibraryBook(this)
    val suggestions = SuggestionActs(this)
    val rowActions = RowActions(this)
    val listChanges = ListChanges(this)
    val identity = IdentityChange(this)
    val serverSettings = ServerSettings(this)
    val priceEdits = PriceEdits()
    val outside = OutsideSources(this)
    val agentPreferences = AgentPreferenceStore(this)
    val reads = ReadMarks(this)
    val lastSideChats = places.sideChats
    val unseen = Unseen(this, places)
    val openedRows = OpenedRows(this)
    val agents = AgentList(this, clock)
    val acp = AcpChanges(this)
    val setups = AgentSetups(this)
    val gitHub = GitHubSignIn(this)
    val clones = MachineClones(this, toBring)
    val bringing = MachineBringing(this, toBring)
    val mcp = McpBook(this, awake)
    val projects = MachineProjects(this)
    val models = ModelLists(this)
    val stars = ServerStars(this)
    val icons = ProjectIcons(this)
    val pictures = PictureStore(this)
    val proofs = ProofBook(this)
    val queue = OpenQueue(this)
    val unsent = UnsentMessages(this)
    val newSession = NewSessionState(this)

    /** What was last chosen for a new session on this connection. */
    val kept
        get() = keptChoices.on(machineId)

    fun keep(kept: Kept) = keptChoices.keep(machineId, kept)

    /** The models last used on this connection, the newest first. */
    val recent
        get() = recentModels.on(machineId)

    /** Notes the model that a message went to. */
    fun used(connection: Connected, agent: String, choice: ModelChoice) {
        val model = choice.running(models.offered(connection, agent).orEmpty()) ?: return
        recentModels.use(machineId, UsedModel(agent, model.id, model.name))
    }

    private val composers = mutableStateMapOf<String, ComposerState>()

    fun endTalk(mission: String, directory: DirectorySnapshot) {
        for (controls in composers.values) {
            if (directory.missionOf(controls.id)?.mission != mission) continue
            val request = controls.request
            for (owner in listOfNotNull(controls, request?.instead, request?.spokenAnswer)) owner
                .conversation
                ?.endWithWords() ?: dictation.keepWords(owner)
        }
    }

    private val changeViews = mutableMapOf<String, Pair<String?, SessionChanges>>()

    /** The changes of a session, with what was typed for its next commit. */
    fun changes(id: String): SessionChanges {
        val project = (shownDirectory().session(id)?.data as? EntityData.Session)?.project
        changeViews[id]?.let { if (it.first == project) return it.second }
        return SessionChanges(this, id).also { changeViews[id] = project to it }
    }

    private val sideChats = mutableMapOf<String, SideChatState>()
    private val chatBooks = mutableMapOf<String, SideChatBook>()

    fun chatBook(session: String) = chatBooks.getOrPut(session) { SideChatBook(this, session) }

    fun askAside(session: String, excerpt: Excerpt) {
        if (SIDE_CHAT_LIST in connection?.features.orEmpty()) chatBook(session).selection = excerpt
        else sideChat(session).ask(excerpt)
        sideChat(session).showRequested = true
    }

    /** The side chat of a session, which stays when its sheet is closed. */
    fun sideChat(id: String) = sideChats.getOrPut(id) { SideChatState(this, id) }

    private val returns = mutableMapOf<String, GoingBackState>()

    fun goingBack(id: String) = returns.getOrPut(id) { GoingBackState(this, id) }

    /** Each session's dismissed prediction, by the turn it came with. */
    val dismissedPredictions = mutableStateMapOf<String, String>()
    var terminalDrawings: TerminalDrawings = connectBotDrawings

    var screenDecoders: ScreenDecoders = phoneDecoders

    /** Whether the network of the phone costs by what is used. */
    var costly: Flow<Boolean> = flowOf(false)

    lateinit var browsers: Browsers

    private val browserViews = mutableMapOf<String, SessionBrowser>()

    fun browser(id: String) = browserViews.getOrPut(id) { SessionBrowser(this, id) }

    /** The terminal that each session's page showed last. */
    val shownTerminals = mutableMapOf<String, String>()
    val drainingTerminals = mutableMapOf<String, SessionTerminals>()

    /** Whether the page with the files opens on the changes instead of on all files. */
    var filesShowChanges = true

    /** The file that the page with the files opens on, taken by the page as it opens. */
    var fileToOpen: FilePlace? = null

    /** The folders of the sessions that have a worktree, as far as they were read. */
    val worktreeFolders = mutableStateMapOf<String, String>()

    var composer by mutableStateOf<ComposerState?>(null)
        private set

    private val opened = MutableStateFlow<TimelineStore?>(null)
    val timeline = opened.asStateFlow()
    private val retryStore = MutableStateFlow<TimelineStore?>(null)

    /** The visuals of the open conversation. */
    var visuals by mutableStateOf<Visuals?>(null)
        private set

    /** The selected session, once it went away with its removed project. */
    var removedWithProject by mutableStateOf<RemovedSession?>(null)

    private var selectedProject: Pair<String, String>? = null

    private fun showVisuals(store: TimelineStore?) {
        visuals?.close()
        pictures.viewing = null
        visuals = store?.let { Visuals(this, it) }
    }

    fun pendingRequest(id: String, epoch: String) =
        composers[id]?.takeIf { it.epoch == epoch }?.request

    /** What the lists show, which is the list of the last time until the server sent one. */
    fun shownDirectory(): DirectorySnapshot {
        val directory = link.directory.snapshot.value
        return last?.until(directory) ?: directory
    }

    fun heldFor(id: String) = composers[id]?.held

    fun recoveryFor(id: String) = composers[id]?.folderRecovery

    fun folderFound(project: String) {
        for (controls in composers.values) controls.folderRecovery
            .takeIf { it.project == project }
            ?.recovered()
    }

    fun composerFor(id: String, epoch: String?): ComposerState {
        val previous = composers[id]
        if (previous != null && previous.epoch == null && epoch != null) previous.follow(epoch)
        if (previous != null && previous.epoch == epoch) return previous
        previous?.request?.leave()
        return ComposerState(this, id, epoch).also { composers[id] = it }
    }

    fun reopen(store: TimelineStore) {
        if (store === opened.value) retryStore.value = store
    }

    init {
        unsent.follow()
        drafts.copies?.let { copies ->
            scope.launch {
                val (large, previous) =
                    withContext(worker) { copies.previous(machineId) } ?: return@launch
                if (connection == null && agents.cached.isEmpty()) {
                    agents.restore(previous)
                    lastAttachmentLimits = if (large) largeAttachments else legacyAttachments
                }
            }
        }
        scope.launch {
            combine(selected, link.directory.snapshot, link.state, ::Triple).collect {
                (id, snapshot, state) ->
                if (state is Connected) {
                    lastAttachmentLimits = attachmentLimits(state.features)
                    restartSupported = RESTART_AGENT in state.features
                    folderApprovalsSupported = FOLDER_APPROVALS in state.features
                }
                drafts.forge.follow(link, machineId)
                watching.observe()
                links.observe()
                automations.observe()
                missions.observe()
                suggestions.observe()
                library.observe()
                archives.observe()
                moving.observe(snapshot)
                unseen.observe()
                openedRows.observe()
                agents.observe(id, snapshot, state as? Connected)
                serverSettings.applyPendingUpdates()
                projects.observe()
                val epoch = snapshot.cursor?.epoch
                val shown = last?.until(snapshot) ?: snapshot
                icons.observe(shown)
                fun session(key: String) = shown.session(key)?.data as? EntityData.Session
                worktreeFolders.keys.removeAll { session(it)?.worktree == null }
                fun waiting(row: EntityData.Session?) =
                    row?.request?.takeIf { row.state == SessionState.NEEDS_YOU }
                val answers = drafts.answers
                if (epoch != null && state is Connected)
                    for (key in answers.restored(machineId)) {
                        val request = waiting(session(key.session))
                        if (
                            epoch == key.epoch && request?.id == key.request && request.at == key.at
                        )
                            continue
                        val words = answers.written(key)
                        val chips = answers.chips(key)
                        answers.forget(key)
                        returnWords(key, "question", words, chips)
                    }
                composers.entries.removeAll { (key, controls) ->
                    val row = session(key)
                    val summary = waiting(row)
                    val known = controls.epoch
                    val expired = known != null && known != epoch || row == null && key != id
                    val listening =
                        expired &&
                            epoch != null &&
                            row != null &&
                            controls.shown &&
                            dictation.current(controls)?.onPhone == true
                    if (listening) controls.follow(epoch)
                    val removed = expired && !listening
                    if (!removed && row != null)
                        controls.folderRecovery.follow(row, state as? Connected)
                    if (expired || controls.request?.summary != summary) {
                        controls.request?.let { old ->
                            controls.request = null
                            if (summary != null) controls.files.carry(old, summary)
                            old.leave(ended = epoch != null && summary?.id != old.summary.id)
                        }
                        if (summary != null && controls.failure == ENDED_REQUEST)
                            controls.failure = null
                    }
                    removed
                }
                val row = id?.let(::session)
                if (id != null && row?.unread != true) reads.read(id)
                if (row != null) {
                    newSession.lastProject = row.project
                    drafts.belongsTo(DraftKey(machineId, id), Origin(row.project))
                }
                rowActions.dismissReplacedSnooze(snapshot)
                drafts.dropDeleted(machineId, snapshot)
                if (id != null && row != null) selectedProject = id to row.project
                else if (id != null && selectedProject?.first == id)
                    snapshot.removedProjects[selectedProject?.second]?.let {
                        removedWithProject = RemovedSession(id, it)
                        selectedProject = null
                    }
                newSession.updateDirectory(snapshot)
                clones.observe()
                bringing.observe()
                visuals?.let {
                    when {
                        row == null || it.store.session != id -> showVisuals(null)
                        it.epoch != epoch -> showVisuals(it.store)
                        else -> it.observe()
                    }
                }
                val controls = if (id != null && row != null) composerFor(id, epoch) else null
                if (composer !== controls) {
                    composer?.takeUnless { it.besides }?.request?.leave()
                    composer?.forgetAnswered()
                    composer?.input?.leave()
                    composer?.modelSheet?.close()
                }
                if (controls != null && controls.contextFor != row?.agent)
                    controls.showContext(null)
                composer = controls
                dictation.observe()
                controls?.input?.validate()
                newSession.input.validate()
                queue.observe()
                models.observe()
                if (
                    controls?.epoch != null &&
                        row?.state == SessionState.NEEDS_YOU &&
                        row.request != null
                ) {
                    val request =
                        controls.request
                            ?: PendingRequest(controls, checkNotNull(row.request)).also {
                                controls.request = it
                                controls.files.arrive(it)
                            }
                    request.connect(state as? Connected)
                }
            }
        }
        scope.launch {
            timeline.collectLatest { store ->
                store?.snapshot?.collect {
                    unsent.retireArrivals(store.session)
                    visuals?.observe()
                    composers[store.session]?.request?.checkTimeline()
                }
            }
        }
        scope.launch {
            combine(selected, link.directory.snapshot, retryStore, ::Triple).collect {
                (id, directory, retry) ->
                val filter = project.value
                if (
                    filter != null &&
                        directory.cursor != null &&
                        EntityKey("project", filter) !in directory.entities
                ) {
                    project.compareAndSet(filter, null)
                }
                val store = opened.value
                if (store?.session == id && (store == null || retry !== store)) return@collect
                retryStore.compareAndSet(retry, null)
                showVisuals(null)
                opened.value = null
                if (retry === store || directory.session(store?.session.orEmpty()) == null)
                    store?.close()
                else store?.leave()
                opened.value =
                    if (id != null && directory.session(id) != null) actions.open(id) else null
                showVisuals(opened.value)
            }
        }
    }

    fun cancel() {
        for (controls in composers.values) controls.request?.leave()
        forge.close()
        drafts.forge.retire(link, removed = true)
        dictation.shutdown()
        setups.leave()
        showVisuals(null)
        browserViews.values.forEach(SessionBrowser::close)
        scope.cancel()
    }
}

internal class AgentList(private val machine: MachineSessions, private val clock: TimeSource) {
    private var source by mutableStateOf<Connected?>(null)
    private var result by mutableStateOf<SessionResult<List<Agent>>?>(null)

    var cached by mutableStateOf(emptyList<Agent>())
        private set

    private var offline by mutableStateOf(emptyList<Agent>())

    fun last(id: String) = (if (source == null) offline else cached).find { it.id == id }

    private var removed by mutableStateOf(emptyMap<String, String>())

    fun removedName(id: String) = removed[id]?.let { "$it (removed)" }

    fun name(id: String) = cached.find { it.id == id }?.displayName ?: removedName(id) ?: id

    private var kept by mutableStateOf<List<Agent>?>(null)
    private var openedOn: Connected? = null

    fun openPage(connection: Connected) {
        refresh(connection, fresh = openedOn === connection && current(connection) != null)
        openedOn = connection
    }

    fun current(connection: Connected?) = result.takeIf { connection === source }

    /** The agents last read, also while a change to one of them is looked up. */
    fun listed(connection: Connected?) =
        (current(connection) as? SessionResult.Success)?.value
            ?: kept.takeIf { connection === source && result == null }

    fun agent(connection: Connected, id: String) =
        (current(connection) as? SessionResult.Success)?.value?.find { it.id == id }

    private var previousSession: String? = null
    private var previousDirectory = machine.link.directory.snapshot.value
    private var nextExtra = clock.markNow()

    fun restore(agents: List<Agent>) {
        offline = agents
    }

    fun observe(id: String?, snapshot: DirectorySnapshot, connection: Connected?) {
        val opened = id != null && id != previousSession
        val previous = previousDirectory
        previousSession = id
        previousDirectory = snapshot
        if (connection == null) return
        if (connection !== source || opened) {
            refresh(connection)
        } else if (
            snapshot !== previous &&
                (previous.settings()?.checkAgentUpdates != snapshot.settings()?.checkAgentUpdates ||
                    previous.settings()?.agentDetails.let {
                        it != null && it != snapshot.settings()?.agentDetails
                    })
        ) {
            update(connection)
        } else if (
            snapshot !== previous &&
                nextExtra.hasPassedNow() &&
                snapshot.entities.any { (key, entity) ->
                    val row = entity.data as? EntityData.Session
                    row != null &&
                        key !in previous.entities &&
                        row.agent !in removed &&
                        cached.none { it.id == row.agent }
                }
        ) {
            nextExtra = clock.markNow() + 10.seconds
            refresh(connection)
        }
    }

    private var revision = 0L

    /**
     * Reads the agents again while the last ones stay in use. They also stay when that fails, or
     * finds no change.
     */
    fun update(connection: Connected) {
        if (connection !== machine.connection || connection !== source) return
        val readRevision = ++revision
        machine.scope.launch {
            val read = machine.actions.agents(connection)
            if (machine.connection !== connection || readRevision != revision) return@launch
            val before = result
            if (before is SessionResult.Success) {
                if (
                    read !is SessionResult.Success ||
                        visible(read.value) == before.value && read.value.removed == removed
                )
                    return@launch
                machine.setups.invalidateReview()
            }
            take(read)
        }
    }

    var checking by mutableStateOf<Connected?>(null)
        private set

    var unavailable by mutableStateOf<Connected?>(null)
        private set

    fun checkUpdates(connection: Connected) {
        if (connection !== machine.connection || checking === connection) return
        if (
            AGENT_UPDATE_CHECKS !in connection.features ||
                machine.serverSettings.current?.checkAgentUpdates == false
        ) {
            refresh(connection, fresh = true)
            return
        }
        checking = connection
        val before = revision
        machine.scope.launch {
            val read = machine.actions.agents(connection, checkUpdates = true)
            if (checking === connection) checking = null
            if (machine.connection !== connection) return@launch
            unavailable = connection.takeIf { read is SessionResult.Failure }
            if (read !is SessionResult.Success) return@launch
            if (before != revision) {
                update(connection)
                return@launch
            }
            machine.setups.invalidateReview()
            take(read)
        }
    }

    private fun visible(agents: ListedAgents): List<Agent> {
        if (
            AGENT_UPDATE_CHECKS in source?.features.orEmpty() &&
                machine.serverSettings.current?.checkAgentUpdates != false
        )
            return agents
        return agents.map { if (it.release == null) it else it.copy(release = null) }
    }

    private fun take(read: SessionResult<ListedAgents>) {
        if (read is SessionResult.Success) {
            removed = read.value.removed
            val rows = visible(read.value)
            cached = rows
            val large = machine.lastAttachmentLimits == largeAttachments
            machine.drafts.copies?.let { copies ->
                machine.scope.launch(machine.worker) {
                    try {
                        copies.remember(machine.machineId, rows, large)
                    } catch (_: java.io.IOException) {
                        return@launch
                    }
                }
            }
            machine.newSession.updateAgents(rows)
            result = SessionResult.Success(rows)
        } else result = read
        machine.setups.agentsRead()
        machine.models.observe()
        machine.unsent.agentsRead()
    }

    fun refresh(connection: Connected, fresh: Boolean = false) {
        if (
            connection !== machine.connection || (!fresh && source === connection && result == null)
        )
            return
        val readRevision = ++revision
        machine.setups.invalidateReview()
        kept = if (fresh) listed(connection) else null
        source = connection
        result = null
        machine.composer?.input?.validate()
        machine.scope.launch {
            if (machine.connection !== connection) return@launch
            val read = machine.actions.agents(connection)
            if (machine.connection === connection && readRevision == revision) take(read)
        }
    }
}

internal data class RemovedSession(val session: String, val projectName: String)
