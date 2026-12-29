package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.AppStep
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIBRARY
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_RESTART
import io.github.wilsonwan.whaleshark.protocol.PORT_FAMILY
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.PortStream
import io.github.wilsonwan.whaleshark.protocol.PortStreams
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

private val NOT_INSTALLED_CHECK = 5.minutes
private val LASTING_CONNECTION = 60.seconds

/** How long a connection over a local network has to show that it survived a change of network. */
private val LEFT_NETWORK_LIMIT = 1_500.milliseconds

/** The wait before all ways are tried again when another computer answered at an address. */
private val OTHER_WAYS_CHECK = 30.seconds

/** So many attempts in a row without any answer tell that the computer is off. */
private const val SILENT_ATTEMPTS = 2

/** After a connection was lost, the computer may only restart, so the app tries for this long. */
internal val RESTART_LIMIT = 2.minutes

/** A server that was just installed or replaced may take this long to answer. */
internal val START_LIMIT = 60.seconds

/** The wait between two attempts while such a server starts. */
internal val START_RETRY = 1.seconds

/** The least time between two attempts of which coming to the foreground makes the second. */
private val FOREGROUND_PAUSE = 2.seconds

class AppVisibility internal constructor(val visible: Boolean)

class NotConnectedException : Exception("Not connected")

class ConnectionEndedException(override val message: String) : Exception(message)

class ConnectionParts(
    val client: SshClient,
    val keys: PhoneKeys,
    val knownHosts: KnownHosts,
    val prompts: PersonPrompts,
    val vpn: Vpn,
    val log: ConnectionLog,
    val appVersion: String,
    val limits: AttachLimits = AttachLimits(),
    /** What this phone calls itself, for the servers it connects to. */
    val phoneName: String? = null,
    /** Milliseconds since the epoch, for the times in [MachineState]. */
    val now: () -> Long = System::currentTimeMillis,
    /** A number from 0 to 1, which shortens a wait by up to a fifth. */
    val random: () -> Double = Math::random,
    /** Draws what the server wants checked. Without it the app offers no such checks. */
    val visuals: VisualDrawing? = null,
    val hubWays: HubWays = HubWays(),
    /** Without it, only the addresses of the entries are used. */
    val learnedWays: LearnedWays? = null,
    /** Whether an address that a server told may be used now. */
    val acceptsWay: (Address) -> Boolean = ::leadsElsewhere,
)

/**
 * The controls return at once and are carried out in the order they are called. Cancelling the
 * given scope closes the connection for good.
 */
class MachineConnection
internal constructor(
    val entry: MachineEntry,
    private val parts: ConnectionParts,
    private val scope: CoroutineScope,
    private val fileDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val attachOtherwise: (suspend (address: Address, person: Boolean) -> Attachment)?,
) {
    constructor(
        entry: MachineEntry,
        parts: ConnectionParts,
        scope: CoroutineScope,
    ) : this(entry, parts, scope, attachOtherwise = null)

    /** What messages and prompts call this connection. Never empty. */
    @Volatile var name: String = entry.name

    private val named
        get() = entry.copy(name = name)

    private val attacher =
        Attacher(
            scope,
            parts.client,
            parts.keys,
            parts.knownHosts,
            parts.prompts,
            parts.log,
            parts.appVersion,
            parts.limits,
        )

    private val lead = parts.hubWays.to(entry.id)

    /** By the last attempt. A setup command takes the same way first. */
    @Volatile private var isThroughHub = false

    /** The hub said that it leads there, and then it did not. */
    @Volatile private var isHubInDoubt = false

    /** Nothing answered at the addresses, and the hub did not lead there then. */
    @Volatile private var isHubMissed = false

    private val measured = Channel<Unit>(Channel.CONFLATED)

    /** What the app measured on this computer. The server gets it while connected. */
    val record = AppRecord(parts.now) { measured.trySend(Unit) }

    private sealed interface Command {
        data object Connect : Command

        data object FromHub : Command

        data object Admitted : Command

        data object Start : Command

        data object Close : Command

        data object NetworkChanged : Command

        data object Foreground : Command

        class Retry(val expected: VerifiedAttach?) : Command

        class StartExpected(val expected: Boolean) : Command
    }

    private sealed interface Step {
        class Attempt(val person: Boolean) : Step

        class Rest(
            val state: MachineState,
            val wait: Duration = Duration.INFINITE,
            val waitsForNetwork: Boolean = false,
            val waitsForPerson: Boolean = false,
            val target: VerifiedTarget? = null,
        ) : Step
    }

    private sealed interface Outcome {
        /** [looksOff] when nothing at all answered at the addresses. */
        class Refused(
            val failure: AttachResult.Failure,
            val target: VerifiedTarget? = null,
            val looksOff: Boolean = false,
        ) : Outcome

        class Ended(val end: SessionEnd, val lasted: Boolean, val target: VerifiedTarget?) : Outcome

        data object OtherServer : Outcome
    }

    private class Connected(
        val session: ProtocolSession,
        val address: Address,
        val state: MachineState.Connected,
        val target: VerifiedTarget?,
    )

    private val commands = Channel<Command>(Channel.UNLIMITED)
    private val mutableState = MutableStateFlow<MachineState>(MachineState.Idle)
    private val mutableEvents = MutableSharedFlow<Event>()
    private val mutableOutput = MutableSharedFlow<TerminalOutput>()
    private val backOff = BackOff(parts.random)
    private var nextConnection = 0L
    @Volatile private var learned = Learned()
    /** Learned addresses at which another server answered. */
    private val refused = mutableSetOf<Address>()
    /** The address in use, but not while the hub leads there. */
    @Volatile private var inUse: Address? = null
    private val mutableWays = MutableStateFlow(waysTo(learned))

    /** The addresses of the entry, then those that the server told. */
    val ways: StateFlow<List<Way>> = mutableWays.asStateFlow()
    private var reader: Job? = null
    private var startLimit: Job? = null
    /** Until then, a computer whose connection was lost may be restarting. */
    private var restartUntil = 0L
    /** How many attempts in a row found nothing that answers. */
    private var silentAttempts = 0
    @Volatile private var session: ProtocolSession? = null

    private val setupSlot = Mutex()
    private val identity = Any()
    private var pendingRetry: Command.Retry? = null
    @Volatile private var evidence: VerifiedAttach? = null
    private val mutableAttaches = MutableStateFlow<VerifiedAttach?>(null)
    val attaches = mutableAttaches.asStateFlow()
    private val visibility = MutableStateFlow(AppVisibility(true))
    val appVisibility = visibility.asStateFlow()

    internal fun visible(value: Boolean) {
        if (visibility.value.visible != value) visibility.value = AppVisibility(value)
    }

    /**
     * True while the computer behind [state] answered without a verified target. False while a
     * verified one ends, when [currentAttach] is already null but [state] still tells of it.
     */
    @Volatile
    var isUnverified = false
        private set

    /** Compare by reference at launch. Equal state fields can come from different attempts. */
    val currentAttach: VerifiedAttach?
        get() = evidence?.takeIf {
            scope.isActive &&
                state.value === it.state &&
                (it.state !is MachineState.Connected || session?.isOpen == true)
        }

    /**
     * Opens a separate SSH connection only for [block]. Pass [required] to forbid a change of
     * owner, address or key. Cancelling either the caller or this machine ends the block.
     */
    suspend fun <T> withSetup(
        person: Boolean,
        required: VerifiedTarget? = null,
        block: suspend (SetupConnection) -> T,
    ): SetupResult<T> = coroutineScope {
        ensureActive()
        if (required != null && (!scope.isActive || !required.belongsTo(identity, entry))) {
            return@coroutineScope SetupResult.TargetLost()
        }
        scope.ensureActive()
        if (!setupSlot.tryLock()) return@coroutineScope SetupResult.Busy
        val caller = coroutineContext.job
        val lifetime = Job(scope.coroutineContext.job)
        lifetime.invokeOnCompletion { if (it != null) caller.cancel() }
        try {
            val changed = mutableListOf<NeedsPersonReason.HostKeyChanged>()
            var last: AttachResult.Failure? = null
            var before: Road? = null
            var isDecided = false
            for (route in setupRoutes(required)) {
                val (address, road) = route.address to route.road
                ensureActive()
                if (changed.isNotEmpty() && road.throughHub != before?.throughHub) break
                before = road
                if (isDecided && !road.isLearned) continue
                when (val login = attacher.signIn(named, address, person, required?.key, road)) {
                    is Login.Ready -> {
                        val target =
                            VerifiedTarget(identity, entry, address, login.key, login.pinnedAt)
                        val setup =
                            SetupConnection(
                                login.connection,
                                parts.knownHosts,
                                target,
                                changed.toList(),
                                caller,
                            ) {
                                scope.isActive && target.belongsTo(identity, entry)
                            }
                        try {
                            ensureActive()
                            return@coroutineScope SetupResult.Completed(block(setup))
                        } finally {
                            setup.close()
                        }
                    }
                    is Login.Refused -> {
                        val failure = login.failure
                        if (road.isLearned && required == null) continue
                        if (
                            failure !is AttachResult.Unreachable || !road.throughHub || last == null
                        )
                            last = failure
                        val reason = (failure as? AttachResult.NeedsPerson)?.reason
                        if (
                            reason is NeedsPersonReason.HostKeyChanged ||
                                reason is NeedsPersonReason.HostKeyUnknown
                        ) {
                            if (required != null)
                                return@coroutineScope SetupResult.TargetLost(reason)
                            if (reason is NeedsPersonReason.HostKeyChanged) {
                                changed.add(reason)
                                continue
                            }
                        }
                        if (failure !is AttachResult.Unreachable) isDecided = true
                    }
                }
            }
            val failure =
                changed.firstOrNull()?.let { AttachResult.NeedsPerson(it) }
                    ?: last
                    ?: AttachResult.Unreachable(
                        entry.addresses.first(),
                        UnreachableKind.Unreachable,
                    )
            SetupResult.Failed(
                failure,
                (failure as? AttachResult.Unreachable)?.let { unreachableMessage(it, parts.vpn) },
            )
        } finally {
            lifetime.complete()
            if (state.value is MachineState.Connected || state.value is MachineState.Incompatible)
                attacher.forgetSignIn()
            setupSlot.unlock()
        }
    }

    private fun publish(state: MachineState, target: VerifiedTarget? = null) {
        when (state) {
            is MachineState.Connected -> lead.need(state.throughHub)
            MachineState.Idle,
            is MachineState.NeedsPerson,
            is MachineState.Incompatible -> lead.need(false)
            else -> {}
        }
        isUnverified =
            target == null &&
                (state is MachineState.Connected ||
                    state is MachineState.Incompatible ||
                    state is MachineState.NotInstalled)
        pendingRetry = null
        evidence = target?.let { VerifiedAttach(state, it) }
        mutableState.value = state
        mutableAttaches.value = evidence
    }

    val state: StateFlow<MachineState> = mutableState.asStateFlow()
    private val uploads = UploadQueue(state)

    /**
     * Kept across connections. Check both [MachineState.Connected] and [DirectoryStore.activity]
     * before relying on a current snapshot.
     */
    val directory = DirectoryStore(scope)

    /**
     * Every event the connection receives, in the order read; `directory.changed` events after
     * [directory] saw them. While a collector is behind, nothing more is read from the server,
     * replies included, so a collector must not wait for a [call].
     */
    val events: Flow<Event> = mutableEvents.asSharedFlow()

    /**
     * The output of attached terminals and devices, in the order read and under the same rule as
     * [events].
     */
    val terminalOutput: Flow<TerminalOutput> = mutableOutput.asSharedFlow()

    init {
        scope.launch { own() }
    }

    /**
     * Starts an attempt that may ask the person, in place of one that runs in the background. Does
     * nothing while connected or while an earlier one of the person runs.
     */
    fun connect() = tell(Command.Connect)

    /** Retries a missing first key or a refused sign-in quietly. Never retries a changed key. */
    fun admitted() = tell(Command.Admitted)

    fun hubRoutesChanged() = tell(Command.FromHub)

    /**
     * Says that a change started the server, or is about to. For a minute from the last call, or
     * until the server answers, one that does not run counts as starting.
     */
    fun expectStart() = tell(Command.StartExpected(true))

    /** Says that the change failed, so a server that does not run is shown as that. */
    fun forgetStart() = tell(Command.StartExpected(false))

    /**
     * Only retries the verified attempt that was current when the change launched. Null stands for
     * none, and then ends only a wait to reconnect.
     */
    fun retryAfterChange(expected: VerifiedAttach?) = tell(Command.Retry(expected))

    private fun retry(command: Command.Retry, paused: Boolean = false): Boolean {
        if (command.expected !== currentAttach) return false
        if (!paused && visibility.value.visible) return true
        if (command.expected != null) pendingRetry = command
        return false
    }

    private fun expectStart(command: Command.StartExpected) {
        startLimit?.cancel()
        startLimit = if (command.expected) scope.launch { delay(START_LIMIT) } else null
    }

    private fun connecting(person: Boolean) =
        MachineState.Connecting(person, starting = startLimit?.isActive == true)

    /** Starts an attempt in the background when [state] is [MachineState.Idle]. */
    fun start() = tell(Command.Start)

    /**
     * Ends the connection or the attempt, and tries no more. [directory] is kept, and so is a
     * [state] that waits for the person.
     */
    fun close() = tell(Command.Close)

    /**
     * Tells that the phone's network changed: a connection is checked as by [foreground], and tried
     * again at once when it ends. A wait to reconnect ends, an attempt in the background begins
     * again, and the waits start short.
     */
    fun networkChanged() = tell(Command.NetworkChanged)

    /**
     * A connection whose server then leaves a `ping` without a reply for 10 seconds is replaced at
     * once. A wait to reconnect ends, 2 seconds after the last attempt at the earliest, and an
     * attempt in the background that takes longer than that begins again. The waits start short.
     */
    fun foreground() = tell(Command.Foreground)

    private fun tell(command: Command) {
        commands.trySend(command)
    }

    /**
     * Sends a request on the current connection and returns the reply's result. Throws a
     * [NotConnectedException] at once when there is none or [expected] has been replaced, a
     * [ConnectionEndedException] when it ends first, and the protocol's `CallException` for an
     * error the server replies with or, at once, when [MAX_CALLS] calls already wait.
     */
    suspend fun call(
        method: String,
        params: JsonObject,
        expected: MachineState.Connected? = null,
    ): JsonObject {
        val current = session ?: throw NotConnectedException()
        if (expected != null && state.value !== expected) throw NotConnectedException()
        return current.call(method, params)
    }

    /**
     * Sends [data] on a transfer of the connection [expected] and returns at once. Nothing is sent
     * when that is not the current one.
     */
    fun sendData(expected: MachineState.Connected, transfer: Long, data: ByteArray) {
        if (state.value === expected) session?.sendData(transfer, data)
    }

    /**
     * Connects to [port] on the computer's own address, on the connection [expected]. Throws a
     * [NotConnectedException] when that is not the current one, and what [PortStreams.open] throws.
     */
    suspend fun openPort(
        expected: MachineState.Connected,
        sessionId: String,
        port: Int,
        family: Int? = null,
    ): PortStream {
        val current = session ?: throw NotConnectedException()
        if (state.value !== expected) throw NotConnectedException()
        if (family != null && PORT_FAMILY !in expected.features) throw NotConnectedException()
        return current.ports.open(sessionId, port, family)
    }

    /**
     * Leads to the SSH server of [computer], while this is the connection to its hub. Throws a
     * [NotConnectedException] when it cannot do that now, and what [PortStreams.openComputer]
     * throws.
     */
    internal suspend fun openComputer(computer: String): PortStream {
        val current = session ?: throw NotConnectedException()
        val connected = state.value as? MachineState.Connected ?: throw NotConnectedException()
        if (Hub.REACH !in connected.features) throw NotConnectedException()
        return current.ports.openComputer(computer)
    }

    suspend fun upload(expected: MachineState.Connected, upload: Upload): JsonObject =
        uploads.run(expected) {
            if (session?.isOpen != true) throw NotConnectedException()
            upload.progress(0)
            withContext(fileDispatcher) {
                val current = session ?: throw NotConnectedException()
                if (state.value !== expected) throw NotConnectedException()
                current.upload(upload)
            }
        }

    private fun waysTo(learned: Learned) =
        entry.addresses.map { Way(it, wayKind(it.host)) } +
            learned.addresses.map { Way(it, wayKind(it.host), isLearned = true) }

    /** Another file than the last one written holds nothing new, so a failure is no problem. */
    private suspend fun learn(next: Learned) {
        if (next == learned) return
        learned = next
        mutableWays.value = waysTo(next)
        val kept = parts.learnedWays ?: return
        withContext(fileDispatcher) {
            try {
                kept.keep(entry.id, next)
            } catch (_: IOException) {}
        }
    }

    private suspend fun readLearned() {
        val kept = parts.learnedWays ?: return
        learned = withContext(fileDispatcher) { kept.of(entry.id) }
        mutableWays.value = waysTo(learned)
    }

    private suspend fun own() {
        try {
            readLearned()
            var step: Step = Step.Rest(MachineState.Idle)
            while (true) {
                step =
                    when (val current = step) {
                        is Step.Attempt -> attempt(current.person)
                        is Step.Rest -> rest(current)
                    }
            }
        } finally {
            commands.cancel()
            session = null
            attacher.forgetSignIn()
            publish(MachineState.Idle)
        }
    }

    private suspend fun rest(rest: Step.Rest): Step = coroutineScope {
        if (rest.state == MachineState.Idle) attacher.forgetSignIn()
        publish(rest.state, rest.target)
        val changedKey =
            (rest.state as? MachineState.NeedsPerson)?.reason is NeedsPersonReason.HostKeyChanged
        val checkWays = changedKey && learned.addresses.isNotEmpty()
        val wait = launch { delay(if (checkWays) OTHER_WAYS_CHECK else rest.wait) }
        val pause = launch { delay(FOREGROUND_PAUSE) }
        val hub = launch {
            if (!rest.waitsForNetwork) awaitCancellation()
            if (!isHubMissed) lead.awaitNoLead()
            lead.awaitLead()
        }
        var paused = false
        var foreground = false
        var next: Step? = null
        while (next == null) {
            next = select {
                commands.onReceive { command ->
                    if (
                        paused &&
                            command !is Command.Retry &&
                            command != Command.Start &&
                            command != Command.Connect &&
                            command != Command.FromHub
                    )
                        return@onReceive null
                    when (command) {
                        Command.FromHub -> {
                            readLearned()
                            rest.takeIf {
                                !paused &&
                                    changedKey &&
                                    !checkWays &&
                                    learned.addresses.isNotEmpty()
                            }
                        }
                        is Command.Retry ->
                            Step.Attempt(false).takeIf {
                                retry(command, paused) &&
                                    (command.expected != null || rest.waitsForNetwork)
                            }
                        is Command.StartExpected -> {
                            expectStart(command)
                            null
                        }
                        Command.Admitted -> {
                            val reason = (rest.state as? MachineState.NeedsPerson)?.reason
                            Step.Attempt(false).takeIf {
                                reason is NeedsPersonReason.HostKeyUnknown ||
                                    reason == NeedsPersonReason.KeyNotKnown ||
                                    reason == NeedsPersonReason.SignInNeeded ||
                                    reason == NeedsPersonReason.AuthRejected
                            }
                        }
                        Command.Connect -> personAttempt()
                        Command.Start -> {
                            if (paused && rest.target == null) return@onReceive rest
                            paused = false
                            Step.Attempt(person = false).takeIf { rest.state == MachineState.Idle }
                        }
                        Command.Close -> {
                            paused = rest.waitsForPerson
                            if (paused) null else idle()
                        }
                        Command.NetworkChanged -> {
                            isHubInDoubt = false
                            val mayGoOn =
                                rest.waitsForNetwork ||
                                    rest.state is MachineState.NeedsPerson &&
                                        !rest.state.pairingEnded &&
                                        hasSeveralWays()
                            if (mayGoOn) freshAttempt() else null
                        }
                        Command.Foreground -> {
                            if (pendingRetry?.let(::retry) == true)
                                return@onReceive Step.Attempt(false)
                            foreground = rest.waitsForNetwork
                            null
                        }
                    }
                }
                if (!paused) wait.onJoin { Step.Attempt(person = false) }
                hub.onJoin { Step.Attempt(person = false) }
                if (foreground) pause.onJoin { freshAttempt() }
            }
        }
        evidence = null
        wait.cancel()
        pause.cancel()
        hub.cancel()
        next
    }

    private suspend fun attempt(person: Boolean): Step = coroutineScope {
        publish(connecting(person))
        val connected = CompletableDeferred<Connected>()
        val life = async { live(person, connected) }
        val pause = launch { delay(FOREGROUND_PAUSE) }
        var networkChanged = false
        var next: Step? = null

        fun stopFor(step: Step): Step {
            session = null
            life.cancel()
            return step
        }

        while (next == null) {
            next = select {
                if (session == null) {
                    connected.onAwait {
                        inUse = it.address.takeUnless { _ -> it.state.throughHub }
                        session = it.session
                        if (networkChanged) checkAfterMove(it.session)
                        networkChanged = false
                        expectStart(Command.StartExpected(false))
                        publish(it.state.copy(connectionNumber = nextConnection++), it.target)
                        null
                    }
                }
                commands.onReceive { command ->
                    when (command) {
                        Command.FromHub -> {
                            readLearned()
                            null
                        }
                        is Command.Retry ->
                            if (session != null && command.expected != null && retry(command))
                                stopFor(Step.Attempt(false))
                            else null
                        is Command.StartExpected -> {
                            expectStart(command)
                            null
                        }
                        Command.Connect ->
                            if (person || session != null) null else stopFor(personAttempt())
                        Command.Admitted,
                        Command.Start -> null
                        Command.Close -> stopFor(idle())
                        Command.NetworkChanged -> {
                            isHubInDoubt = false
                            session?.let(::checkAfterMove)
                            networkChanged = true
                            backOff.reset()
                            if (person || session != null) null else stopFor(freshAttempt())
                        }
                        Command.Foreground -> {
                            if (pendingRetry?.let(::retry) == true)
                                return@onReceive stopFor(Step.Attempt(false))
                            session?.check()
                            if (person || session != null || pause.isActive) null
                            else stopFor(freshAttempt())
                        }
                    }
                }
                life.onAwait { outcome ->
                    session = null
                    after(outcome, retryAtOnce = networkChanged)
                }
            }
        }
        pause.cancel()
        next
    }

    /** An address of the network that the phone was in soon shows that it leads nowhere now. */
    private fun checkAfterMove(session: ProtocolSession) {
        val isLeft = inUse?.let { wayKind(it.host) } == WayKind.Local
        if (isLeft && hasSeveralWays()) session.check(LEFT_NETWORK_LIMIT) else session.check()
    }

    private fun hasSeveralWays() = ways.value.size > 1

    /** In the background, with the shortest wait after it. */
    private fun freshAttempt(): Step {
        backOff.reset()
        return Step.Attempt(person = false)
    }

    private fun personAttempt(): Step {
        backOff.reset()
        silentAttempts = 0
        return Step.Attempt(person = true)
    }

    private fun idle(): Step {
        backOff.reset()
        return Step.Rest(MachineState.Idle)
    }

    private fun after(outcome: Outcome, retryAtOnce: Boolean): Step {
        fun retry(
            target: VerifiedTarget? = null,
            state: (nextAttemptAt: Long) -> MachineState,
        ): Step {
            val wait = backOff.nextWait()
            return if (retryAtOnce) Step.Attempt(person = false)
            else Step.Rest(state(timeAfter(wait)), wait, waitsForNetwork = true, target = target)
        }
        fun isOffline(failure: AttachResult.Unreachable): Step? =
            Step.Rest(
                    MachineState.Offline(unreachableMessage(failure, parts.vpn)),
                    waitsForNetwork = true,
                )
                .takeIf {
                    silentAttempts >= SILENT_ATTEMPTS &&
                        parts.now() >= restartUntil &&
                        startLimit?.isActive != true &&
                        !retryAtOnce
                }
        fun awaitStart(): Step? =
            Step.Rest(connecting(false), START_RETRY, waitsForNetwork = true).takeIf {
                startLimit?.isActive == true && !retryAtOnce
            }
        if ((outcome as? Outcome.Refused)?.looksOff == true) silentAttempts++
        else silentAttempts = 0
        if (outcome is Outcome.Ended) restartUntil = timeAfter(RESTART_LIMIT)
        return when (outcome) {
            Outcome.OtherServer -> Step.Attempt(person = false)
            is Outcome.Refused ->
                when (val failure = outcome.failure) {
                    is AttachResult.NeedsPerson ->
                        Step.Rest(MachineState.NeedsPerson(failure.reason), waitsForPerson = true)
                    is AttachResult.NotInstalled ->
                        Step.Rest(
                            MachineState.NotInstalled(
                                failure.reason,
                                timeAfter(NOT_INSTALLED_CHECK),
                            ),
                            NOT_INSTALLED_CHECK,
                            target = outcome.target,
                        )
                    AttachResult.NotRunning ->
                        awaitStart() ?: retry(outcome.target) { MachineState.NotRunning(it) }
                    is AttachResult.Unreachable ->
                        isOffline(failure)
                            ?: retry {
                                MachineState.Failed(unreachableMessage(failure, parts.vpn), it)
                            }
                    is AttachResult.Failed ->
                        retry(outcome.target) {
                            MachineState.Failed(failure.message, it, failure.programExited)
                        }
                }
            is Outcome.Ended -> {
                if (outcome.lasted) backOff.reset()
                when (val end = outcome.end) {
                    is SessionEnd.Incompatible ->
                        Step.Rest(
                            MachineState.Incompatible(end.server.app, end.server.protocol),
                            waitsForPerson = true,
                            target = outcome.target,
                        )
                    is SessionEnd.PingUnanswered,
                    is SessionEnd.OtherServer -> Step.Attempt(person = false)
                    is SessionEnd.Ended ->
                        if (end.pairingEnded)
                            Step.Rest(
                                MachineState.NeedsPerson(
                                    NeedsPersonReason.KeyNotKnown,
                                    pairingEnded = true,
                                ),
                                waitsForPerson = true,
                                target = outcome.target,
                            )
                        else awaitStart() ?: retry { MachineState.Reconnecting(it, end.message) }
                }
            }
        }
    }

    private fun timeAfter(wait: Duration) = parts.now() + wait.inWholeMilliseconds

    private suspend fun live(
        person: Boolean,
        connected: CompletableDeferred<Connected>,
    ): Outcome {
        val changed = mutableListOf<NeedsPersonReason.HostKeyChanged>()
        isHubMissed = false
        val connecting = Connecting(record)
        val outcome = tryAddresses(person, changed, connected, connecting)
        if (outcome is Outcome.Ended) isHubMissed = !lead.leads
        val refused = changed.firstOrNull()
        val told =
            if (refused == null || connected.isCompleted) outcome
            else Outcome.Refused(AttachResult.NeedsPerson(refused))
        connecting.end((told as? Outcome.Refused)?.failure?.recorded())
        return told
    }

    /** The addresses of the entry, the one that led there last in front. */
    private fun given() = entry.addresses.sortedByDescending { it == learned.last }

    private fun routes(road: Road) = parts.routes(entry, learned, road, refused)

    private suspend fun attach(route: Route, person: Boolean, connecting: Connecting?) =
        attachOtherwise?.invoke(route.address, person)
            ?: attacher.attachVerified(
                named,
                route.address,
                person,
                { name },
                route.road,
                connecting,
            )

    private fun Tried.target() =
        attachment.key?.let {
            VerifiedTarget(identity, entry, route.address, it, attachment.pinnedAt ?: route.address)
        }

    private suspend fun tryAddresses(
        person: Boolean,
        changed: MutableList<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome {
        isThroughHub = false
        connecting.enter(AppStep.REACH)
        val road = directRoad()
        while (true) {
            val routes = routes(road)
            if (routes.isEmpty())
                return withoutAnswer(emptyList(), person, changed, connected, connecting)
            val asksAtOnce = person && routes.size == 1
            val tried =
                race(routes, person) { route, isFirst ->
                    attach(route, asksAtOnce, connecting.takeIf { isFirst })
                }
            changed.clear()
            tried.filter { !it.route.road.isLearned }.mapNotNullTo(changed) { it.changedKey() }
            val last = tried.last()
            val attached = last.result as? AttachResult.Attached
            if (attached != null) {
                val outcome = converse(attached, last, changed.toList(), connected, connecting)
                if (outcome != Outcome.OtherServer) return outcome
                refused += last.route.address
                continue
            }
            if (last.hasAnswered) {
                if (last.route.road.isLearned) changed.clear()
                return last.refused()
            }
            if (person && !asksAtOnce)
                askThePerson(tried, changed, connected, connecting)?.let {
                    return it
                }
            return withoutAnswer(tried, person, changed, connected, connecting)
        }
    }

    private fun Tried.refused() = Outcome.Refused(result as AttachResult.Failure, target())

    private fun Tried.changedKey() =
        (result as? AttachResult.NeedsPerson)?.reason as? NeedsPersonReason.HostKeyChanged

    /** Null when no address of the entry needs the person. */
    private suspend fun askThePerson(
        tried: List<Tried>,
        changed: MutableList<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome? {
        val waiting = tried.filter { it.question != null }
        for (route in waiting.map { it.route }.sortedBy { entry.addresses.indexOf(it.address) }) {
            val asked = Tried(route, attach(route, person = true, connecting))
            when (val result = asked.result) {
                is AttachResult.Attached ->
                    return converse(result, asked, changed.toList(), connected, connecting)
                is AttachResult.Unreachable -> {}
                is AttachResult.Failure ->
                    asked.changedKey()?.let(changed::add) ?: return asked.refused()
            }
        }
        return null
    }

    /** Says why no address led there, unless the hub does. */
    private suspend fun withoutAnswer(
        tried: List<Tried>,
        person: Boolean,
        changed: List<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome {
        val atGiven =
            given().mapNotNull { address ->
                tried.find { !it.route.road.isLearned && it.route.address == address }
            }
        atGiven
            .find { it.result !is AttachResult.Unreachable && it.changedKey() == null }
            ?.let {
                return it.refused()
            }
        if (changed.isEmpty()) {
            lead.need(lead.mayLead)
            isHubMissed = !lead.leads
            if (!isHubMissed)
                goThroughHub(person, connected, connecting)?.let {
                    return it
                }
        }
        val last = given().last()
        val failures =
            atGiven.ifEmpty { tried }.map { it.result }.filterIsInstance<AttachResult.Unreachable>()
        return Outcome.Refused(
            failures.find { it.address == last }
                ?: AttachResult.Unreachable(last, UnreachableKind.TimeOut),
            looksOff = !lead.leads && failures.looksOff(parts.vpn),
        )
    }

    /** Where nothing answers, the hub does not wait for the full time once it leads there. */
    private fun directRoad() =
        Road(parts.client, awaitHub = (lead::awaitLead).takeIf { lead.mayLead && !isHubInDoubt })

    /** The addresses whose host key is known, one for each key. */
    private suspend fun pinned(): List<Address> =
        withContext(fileDispatcher) {
            try {
                given()
                    .mapNotNull { address ->
                        parts.knownHosts.find(entry.id, address)?.let { address to it }
                    }
                    .distinctBy { it.second }
                    .map { it.first }
            } catch (_: IOException) {
                emptyList()
            }
        }

    /** Null when the hub did not lead there. */
    private suspend fun goThroughHub(
        person: Boolean,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome? {
        val road = Road(lead.client, throughHub = true)
        var refused: Outcome? = null
        isThroughHub = true
        for (address in pinned()) {
            isHubInDoubt = true
            val tried =
                Tried(
                    Route(address, road),
                    attacher.attachVerified(named, address, person, { name }, road, connecting),
                )
            val result = tried.result
            if (result is AttachResult.Unreachable) break
            isHubInDoubt = false
            connecting.throughHub = true
            when (result) {
                is AttachResult.Attached ->
                    return converse(result, tried, emptyList(), connected, connecting)
                is AttachResult.Failure -> {
                    val reason = (result as? AttachResult.NeedsPerson)?.reason
                    if (reason !is NeedsPersonReason.HostKeyChanged) return tried.refused()
                    if (refused == null) refused = Outcome.Refused(result)
                }
            }
        }
        return refused
    }

    /** The ways of a setup command, with the one of the last attempt first. */
    private suspend fun setupRoutes(required: VerifiedTarget?): List<Route> {
        val road = directRoad()
        val direct =
            if (required == null) routes(road)
            else {
                val isLearned = required.pinnedAt != required.address
                listOf(
                    Route(
                        required.address,
                        if (isLearned) Road(road.client, isLearned = true) else road,
                    )
                )
            }
        if (!lead.leads) return direct
        val hub = Road(lead.client, throughHub = true)
        val led = (required?.let { listOf(it.pinnedAt) } ?: pinned()).map { Route(it, hub) }
        return if (isThroughHub) led + direct else direct + led
    }

    private suspend fun publicKey(): ByteArray? =
        withContext(fileDispatcher) { parts.keys.read() as? PhoneKeyState.Present }?.key?.publicKey

    private suspend fun converse(
        attached: AttachResult.Attached,
        tried: Tried,
        changed: List<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome {
        val address = tried.route.address
        val road = tried.route.road
        val target = tried.target()
        if (road.isLearned) attacher.forgetSignIn()
        connecting.enter(AppStep.HELLO)
        val carrier = attached.carrier
        val session = ProtocolSession(carrier, { name }, parts.appVersion, visuals = parts.visuals)
        try {
            return coroutineScope {
                launch { session.watchCarrier() }
                launch {
                    reader?.join()
                    reader = scope.launch { session.read(mutableEvents, mutableOutput) }
                }
                var answered = false
                val open =
                    withTimeoutOrNull(attached.timeLeft) {
                        session
                            .start(
                                directory,
                                learned.server.takeIf { road.isLearned },
                                connecting::stepDone,
                            )
                            .also { answered = true }
                    }
                val outcome =
                    if (open == null) {
                        session.end(SessionEnd.Ended(parts.limits.unansweredMessage(name)))
                        val end = session.awaitEnd()
                        note(address, end.classification())
                        connecting.fail(
                            when {
                                end is SessionEnd.Incompatible -> AppErrors.INCOMPATIBLE
                                answered -> AppErrors.CONNECTION_FAILED
                                else -> AppErrors.TIMEOUT
                            }
                        )
                        when (end) {
                            is SessionEnd.Incompatible -> Outcome.Ended(end, lasted = false, target)
                            is SessionEnd.OtherServer -> Outcome.OtherServer
                            else -> Outcome.Refused(AttachResult.Failed(end.message))
                        }
                    } else {
                        val lasting = launch { delay(LASTING_CONNECTION) }
                        launch { session.answerChecks() }
                        if (!road.isLearned && !road.throughHub) refused.clear()
                        ledThere(address, road.throughHub)
                        if (Computers.FEATURE in open.features) launch { followWays(session) }
                        launch { session.answerVisualChecks() }
                        if (parts.phoneName != null && Phones.NAMES in open.features)
                            launch { session.introduce(parts.phoneName, publicKey()) }
                        note(address, "connected")
                        connecting.end()
                        if (AppRecord.FEATURE in open.features) launch { handOver(session) }
                        connected.complete(
                            Connected(
                                session,
                                address,
                                MachineState.Connected(
                                    open.serverHello.app,
                                    open.features,
                                    changed,
                                    throughHub = road.throughHub,
                                    clockAhead =
                                        open.serverHello.now?.let { it - parts.now() } ?: 0,
                                    missionLooks = MISSION_LOOKS in open.serverHello.features,
                                    missionLibrary = MISSION_LIBRARY in open.serverHello.features,
                                    missionRestart = MISSION_RESTART in open.serverHello.features,
                                ),
                                target,
                            )
                        )
                        val end = session.awaitEnd()
                        note(address, end.classification())
                        Outcome.Ended(end, lasting.isCompleted, target)
                    }
                coroutineContext.cancelChildren()
                outcome
            }
        } finally {
            session.end(SessionEnd.Ended(cutMessage("The connection to $name was closed.")))
            carrier.close()
            withContext(NonCancellable) { carrier.awaitEnd() }
        }
    }

    /** Forgets what another server told before. */
    private suspend fun ledThere(address: Address, throughHub: Boolean) {
        val server = directory.snapshot.value.server
        val before = if (learned.server == server) learned else Learned(server)
        learn(before.copy(last = if (throughHub) learned.last else address))
    }

    /** Keeps the addresses that the server tells of its own computer. */
    private suspend fun followWays(session: ProtocolSession) = coroutineScope {
        val server = directory.snapshot.value.server
        if (parts.learnedWays == null || server == null) return@coroutineScope
        val told = Channel<ListedComputer>(Channel.CONFLATED)
        var hasChanged = false
        launch(start = CoroutineStart.UNDISPATCHED) {
            events.collect { event ->
                if (event.name != Computers.CHANGED) return@collect
                hasChanged = true
                Computers.changed(event)?.computer?.let(told::trySend)
            }
        }
        session.describe()?.takeIf { !hasChanged }?.let(told::trySend)
        for (computer in told) if (computer.id == server) learn(learned.withTold(computer))
    }

    private fun Learned.withTold(computer: ListedComputer): Learned {
        val told =
            computer.addresses.mapNotNull { one ->
                try {
                    Address(one.address, one.port)
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
        val usable = told.filter { parts.acceptsWay(it) && entry.addresses.none(it::same) }
        return copy(
            addresses = (fromHub + keptWays(usable, addresses)).distinct().take(MAX_LEARNED)
        )
    }

    private suspend fun handOver(session: ProtocolSession) {
        for (ended in measured) record.handOver { call ->
            try {
                session.call(call.method.name, call.params)
                true
            } catch (e: CallException) {
                e.failure is CallFailure.Server || e.failure is CallFailure.Unreadable
            } catch (_: NotConnectedException) {
                false
            } catch (_: ConnectionEndedException) {
                false
            }
        }
    }

    private fun note(address: Address, what: String) =
        parts.log.note(parts.appVersion, named, address, what)
}

private fun SessionEnd.classification() =
    when (this) {
        is SessionEnd.Incompatible -> "the server speaks another version of the protocol"
        is SessionEnd.PingUnanswered -> "a ping got no reply"
        is SessionEnd.OtherServer -> "another server answered"
        is SessionEnd.Ended -> "the protocol ended"
    }
