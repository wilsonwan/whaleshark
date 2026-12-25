package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.AppStep
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.PortStream
import io.github.wilsonwan.whaleshark.protocol.PortStreams
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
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
    /** Says why nothing takes a TCP connection at an address, or null when something does. */
    val knock: suspend (Address) -> UnreachableKind? = ::knockAt,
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
        class Refused(val failure: AttachResult.Failure, val target: VerifiedTarget? = null) :
            Outcome

        class Ended(val end: SessionEnd, val lasted: Boolean, val target: VerifiedTarget?) : Outcome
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
    @Volatile private var lastGood: Address? = null
    private var reader: Job? = null
    private var startLimit: Job? = null
    @Volatile private var session: ProtocolSession? = null

    private val setupSlot = Mutex()
    private val identity = Any()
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
            for ((address, road) in setupRoutes(required?.address)) {
                ensureActive()
                if (changed.isNotEmpty() && road !== before) break
                before = road
                when (val login = attacher.signIn(named, address, person, required?.key, road)) {
                    is Login.Ready -> {
                        val target = VerifiedTarget(identity, entry, address, login.key)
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
                        if (failure !is AttachResult.Unreachable) break
                    }
                }
            }
            val failure =
                changed.firstOrNull()?.let { AttachResult.NeedsPerson(it) } ?: checkNotNull(last)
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
    fun retryAfterChange(expected: VerifiedAttach?) {
        if (visibility.value.visible) tell(Command.Retry(expected))
    }

    private fun retry(command: Command.Retry) =
        visibility.value.visible && command.expected === currentAttach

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
     * [state] that only [connect] ends.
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
    ): PortStream {
        val current = session ?: throw NotConnectedException()
        if (state.value !== expected) throw NotConnectedException()
        return current.ports.open(sessionId, port)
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

    private suspend fun own() {
        try {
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
        val wait = launch { delay(rest.wait) }
        val pause = launch { delay(FOREGROUND_PAUSE) }
        val hub = launch {
            if (!rest.waitsForNetwork) awaitCancellation()
            if (!isHubMissed) lead.awaitNoLead()
            lead.awaitLead()
        }
        var foreground = false
        var next: Step? = null
        while (next == null) {
            next = select {
                commands.onReceive { command ->
                    when (command) {
                        is Command.Retry ->
                            Step.Attempt(false).takeIf {
                                retry(command) && (command.expected != null || rest.waitsForNetwork)
                            }
                        is Command.StartExpected -> {
                            expectStart(command)
                            null
                        }
                        Command.Connect -> personAttempt()
                        Command.Start ->
                            Step.Attempt(person = false).takeIf { rest.state == MachineState.Idle }
                        Command.Close -> idle().takeUnless { rest.waitsForPerson }
                        Command.NetworkChanged -> {
                            isHubInDoubt = false
                            if (rest.waitsForNetwork) freshAttempt() else null
                        }
                        Command.Foreground -> {
                            foreground = rest.waitsForNetwork
                            null
                        }
                    }
                }
                wait.onJoin { Step.Attempt(person = false) }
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
                        if (!it.state.throughHub) lastGood = it.address
                        session = it.session
                        if (networkChanged) it.session.check()
                        networkChanged = false
                        expectStart(Command.StartExpected(false))
                        publish(it.state.copy(connectionNumber = nextConnection++), it.target)
                        null
                    }
                }
                commands.onReceive { command ->
                    when (command) {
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
                        Command.Start -> null
                        Command.Close -> stopFor(idle())
                        Command.NetworkChanged -> {
                            isHubInDoubt = false
                            session?.check()
                            networkChanged = true
                            backOff.reset()
                            if (person || session != null) null else stopFor(freshAttempt())
                        }
                        Command.Foreground -> {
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

    /** In the background, with the shortest wait after it. */
    private fun freshAttempt(): Step {
        backOff.reset()
        return Step.Attempt(person = false)
    }

    private fun personAttempt(): Step {
        backOff.reset()
        return Step.Attempt(person = true)
    }

    private fun idle(): Step {
        backOff.reset()
        return Step.Rest(MachineState.Idle)
    }

    private fun after(outcome: Outcome, retryAtOnce: Boolean): Step {
        fun retry(state: (nextAttemptAt: Long) -> MachineState): Step {
            val wait = backOff.nextWait()
            return if (retryAtOnce) Step.Attempt(person = false)
            else Step.Rest(state(timeAfter(wait)), wait, waitsForNetwork = true)
        }
        fun awaitStart(): Step? =
            Step.Rest(connecting(false), START_RETRY, waitsForNetwork = true).takeIf {
                startLimit?.isActive == true && !retryAtOnce
            }
        return when (outcome) {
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
                    AttachResult.NotRunning -> awaitStart() ?: retry { MachineState.NotRunning(it) }
                    is AttachResult.Unreachable ->
                        retry { MachineState.Failed(unreachableMessage(failure, parts.vpn), it) }
                    is AttachResult.Failed -> retry { MachineState.Failed(failure.message, it) }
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
                    is SessionEnd.PingUnanswered -> Step.Attempt(person = false)
                    is SessionEnd.Ended ->
                        awaitStart() ?: retry { MachineState.Reconnecting(it, end.message) }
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

    private fun addresses() = (listOfNotNull(lastGood) + entry.addresses).distinct()

    private suspend fun tryAddresses(
        person: Boolean,
        changed: MutableList<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        connecting: Connecting,
    ): Outcome {
        isThroughHub = false
        connecting.enter(AppStep.REACH)
        val all = addresses()
        val unreachable = mutableMapOf<Address, UnreachableKind>()
        val road = directRoad()
        for (address in if (road.awaitHub == null) all else answering(all, unreachable)) {
            val attachment =
                attachOtherwise?.invoke(address, person)
                    ?: attacher.attachVerified(named, address, person, { name }, road, connecting)
            val target = attachment.key?.let { VerifiedTarget(identity, entry, address, it) }
            when (val result = attachment.result) {
                is AttachResult.Attached ->
                    return converse(
                        result,
                        address,
                        target,
                        changed.toList(),
                        connected,
                        false,
                        connecting,
                    )
                is AttachResult.Unreachable -> unreachable[address] = result.kind
                is AttachResult.Failure -> {
                    val reason = (result as? AttachResult.NeedsPerson)?.reason
                    if (reason !is NeedsPersonReason.HostKeyChanged)
                        return Outcome.Refused(result, target)
                    changed.add(reason)
                }
            }
        }
        if (changed.isEmpty()) {
            lead.need(lead.mayLead)
            isHubMissed = !lead.leads
            if (!isHubMissed)
                goThroughHub(person, connected, connecting)?.let {
                    return it
                }
        }
        return Outcome.Refused(
            AttachResult.Unreachable(all.last(), unreachable[all.last()] ?: UnreachableKind.TimeOut)
        )
    }

    /** Where nothing answers, the hub does not wait for the full time once it leads there. */
    private fun directRoad() =
        Road(parts.client, awaitHub = (lead::awaitLead).takeIf { lead.mayLead && !isHubInDoubt })

    /**
     * The addresses of [all] with the one that answers first in front. Those that cannot be reached
     * go to [unreachable] instead. None when all the others had their time before the hub.
     */
    private suspend fun answering(
        all: List<Address>,
        unreachable: MutableMap<Address, UnreachableKind>,
    ): List<Address> {
        if (all.size == 1) return all
        return coroutineScope {
            val knocks = all.associateWithTo(linkedMapOf()) { async { parts.knock(it) } }
            val hub = launch {
                delay(parts.limits.connectBeforeHub)
                lead.awaitLead()
            }
            val limit = launch { delay(parts.limits.connect) }
            var found: List<Address>? = null
            while (found == null && knocks.isNotEmpty()) {
                select {
                    for ((address, knock) in knocks) knock.onAwait { problem ->
                        knocks -= address
                        if (problem == null) found = listOf(address) + knocks.keys
                        else {
                            unreachable[address] = problem
                            note(
                                address,
                                AttachResult.Unreachable(address, problem).classification(),
                            )
                        }
                    }
                    hub.onJoin { found = emptyList() }
                    limit.onJoin { found = emptyList() }
                }
            }
            coroutineContext.cancelChildren()
            found.orEmpty()
        }
    }

    /** The addresses whose host key is known, one for each key. */
    private suspend fun pinned(): List<Address> =
        withContext(fileDispatcher) {
            try {
                addresses()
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
            val attachment =
                attacher.attachVerified(named, address, person, { name }, road, connecting)
            val target = attachment.key?.let { VerifiedTarget(identity, entry, address, it) }
            val result = attachment.result
            if (result is AttachResult.Unreachable) break
            isHubInDoubt = false
            connecting.throughHub = true
            when (result) {
                is AttachResult.Attached ->
                    return converse(
                        result,
                        address,
                        target,
                        emptyList(),
                        connected,
                        true,
                        connecting,
                    )
                is AttachResult.Failure -> {
                    val reason = (result as? AttachResult.NeedsPerson)?.reason
                    if (reason !is NeedsPersonReason.HostKeyChanged)
                        return Outcome.Refused(result, target)
                    if (refused == null) refused = Outcome.Refused(result)
                }
            }
        }
        return refused
    }

    /** The ways of a setup command, with the one of the last attempt first. */
    private suspend fun setupRoutes(required: Address?): List<Pair<Address, Road>> {
        val road = directRoad()
        val direct = (required?.let(::listOf) ?: addresses()).map { it to road }
        if (!lead.leads) return direct
        val hub = Road(lead.client, throughHub = true)
        val led = (required?.let(::listOf) ?: pinned()).map { it to hub }
        return if (isThroughHub) led + direct else direct + led
    }

    private suspend fun publicKey(): ByteArray? =
        withContext(fileDispatcher) { parts.keys.read() as? PhoneKeyState.Present }?.key?.publicKey

    private suspend fun converse(
        attached: AttachResult.Attached,
        address: Address,
        target: VerifiedTarget?,
        changed: List<NeedsPersonReason.HostKeyChanged>,
        connected: CompletableDeferred<Connected>,
        throughHub: Boolean,
        connecting: Connecting,
    ): Outcome {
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
                        session.start(directory, connecting::stepDone).also { answered = true }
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
                            else -> Outcome.Refused(AttachResult.Failed(end.message))
                        }
                    } else {
                        val lasting = launch { delay(LASTING_CONNECTION) }
                        launch { session.answerChecks() }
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
                                    throughHub = throughHub,
                                    clockAhead =
                                        open.serverHello.now?.let { it - parts.now() } ?: 0,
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
        is SessionEnd.Ended -> "the protocol ended"
    }
