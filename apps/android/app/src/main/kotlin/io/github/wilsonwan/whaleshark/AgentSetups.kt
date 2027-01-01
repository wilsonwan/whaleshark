package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlinx.coroutines.*

internal val Agent.optionalUpdate
    get() = release?.newer == true && (state == AgentState.READY || state == AgentState.SIGNED_OUT)

internal val Agent.updating
    get() = state == AgentState.OUTDATED || optionalUpdate

internal fun Agent.offers(action: SetupAction): Boolean =
    when (action) {
        INSTALL ->
            setup?.install != null &&
                (updating || state == AgentState.MISSING || state == AgentState.UNKNOWN)
        SIGN_IN ->
            setup?.signIn != null && state != AgentState.MISSING && state != AgentState.OUTDATED
    }

internal val Agent.unattended
    get() = setup?.install?.unattended == true

internal class SetupReview(
    val connection: Connected,
    val agent: Agent,
    val action: SetupAction,
    val acpMethod: AcpMethod? = null,
) {
    val provider = action == SIGN_IN && agent.setup?.signIn?.provider == true
    val signIn = agent.setup?.signIn?.takeIf { action == SIGN_IN }

    /** Whether the server says what the sign-in needs next, so that its output can stay closed. */
    val guided = signIn?.steps == true
    val docs = if (action == INSTALL) agent.setup?.install?.docs else agent.setup?.signIn?.docs

    fun command(value: String): String? =
        when {
            action == INSTALL -> agent.setup?.install?.command
            provider && value.isNotEmpty() ->
                agent.setup?.signIn?.command?.replace("<provider>", value)
            else -> agent.setup?.signIn?.command
        }

    fun accepts(value: String) =
        (if (provider) validProvider(value) else value.isEmpty()) &&
            (acpMethod != null || command(value)?.let(::validSetupCommand) == true)

    var valid by mutableStateOf(true)

    /** Null until they are read, and while they are. */
    var providers by mutableStateOf<SessionResult<List<SetupProvider>>?>(null)
}

internal class SetupTail(text: String = "") {
    private val buffer = StringBuilder(text)
    private var bytes = text.setupBytes()
    private var revision by mutableIntStateOf(0)
    val text by derivedStateOf {
        revision
        buffer.toString()
    }

    var link by mutableStateOf<String?>(null)
        private set

    var step by mutableStateOf<SetupStep?>(null)

    fun append(event: SetupOutputEvent) {
        if (event.replace) {
            val end = buffer.lastIndexOf("\n") + 1
            bytes -= buffer.setupBytes(end)
            buffer.setLength(end)
        }
        if (
            buffer.lastOrNull()?.isHighSurrogate() == true &&
                event.text.firstOrNull()?.isLowSurrogate() == true
        )
            bytes -= 2
        bytes += event.text.setupBytes()
        buffer.append(event.text)
        var offset = 0
        while (bytes > Limits.MAX_SETUP_TEXT_BYTES) {
            val next = offset + Character.charCount(buffer.codePointAt(offset))
            bytes -= buffer.setupBytes(offset, next)
            offset = next
        }
        if (offset > 0) buffer.delete(0, offset)
        revision++
        if (event.hasLink) link = event.link
    }
}

internal class SetupView(
    val agent: String,
    val action: SetupAction,
    val review: SetupReview? = null,
    /** The session whose conversation it stands in for, or null on the pages about agents. */
    val session: String? = null,
) {
    var run by mutableStateOf<SetupRun?>(null)
    var error by mutableStateOf<String?>(null)
    var unavailable by mutableStateOf(false)
    var interrupted by mutableStateOf(false)
    var starting by mutableStateOf(false)
    var confirmStop by mutableStateOf(false)
    var apiKey by mutableStateOf(false)

    /** What the agent said last when its sign-in failed. */
    var problem by mutableStateOf<String?>(null)
}

/**
 * Why the last install of an agent did not work, with the end of what it wrote. With [refused] it
 * did not even start.
 */
internal class InstallFailure(val reason: String?, val log: String, val refused: Boolean = false)

internal class AgentSetups(private val machine: MachineSessions) {
    /** Whether it follows the runs, and so reads the agents again when one ends. */
    var listening = false
        private set

    private var collector: Job? = null
    private var connection by mutableStateOf<Connected?>(null)
    var ready by mutableStateOf(false)
        private set

    @Volatile private var snapshot = 0L
    private var revision = 0L
    private val pendingEnds = mutableMapOf<String, SetupRun>()
    private val errors = mutableStateMapOf<String, String>()
    private val queued = mutableStateSetOf<String>()
    private val launching = mutableStateSetOf<String>()
    private val settling = mutableStateSetOf<String>()
    private val failures = mutableStateMapOf<String, InstallFailure>()
    private var writes = 0L
    private val active = mutableStateMapOf<String, SetupRun>()
    private val ended = linkedMapOf<String, SetupRun>()
    private val owned = mutableStateSetOf<String>()
    private val sending = mutableStateSetOf<String>()
    private val stopping = mutableStateSetOf<String>()
    private val tails = mutableStateMapOf<String, SetupTail>()
    private val early = linkedMapOf<String, SetupTail>()
    var unsupported by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var view by mutableStateOf<SetupView?>(null)
        private set

    /** Keeps the connection open while the app is hidden, until what it gives is called. */
    var keepOpen: () -> (() -> Unit) = { {} }
    private var release: (() -> Unit)? = null

    private fun hold() {
        val run = view?.run
        val needed = run?.action == SIGN_IN && owns(run.id)
        if (needed && release == null) release = keepOpen()
        else if (!needed) {
            release?.invoke()
            release = null
        }
    }

    fun open() {
        if (!listening) {
            listening = true
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.state.collect { connect(it as? Connected) }
            }
        } else {
            ready = false
            refresh()
        }
    }

    private fun connect(next: Connected?) {
        if (connection === next) return
        collector?.cancel()
        connection = next
        ready = false
        unsupported = false
        failure = null
        snapshot++
        invalidateReview()
        view?.let {
            if (it.starting || it.run?.running == true) {
                it.interrupted = true
                it.confirmStop = false
                if (it.starting || it.run?.id in sending || it.run?.id in stopping)
                    it.error = UNKNOWN_OUTCOME
                it.starting = false
            }
        }
        errors.clear()
        queued.clear()
        launching.clear()
        settling.clear()
        failures.clear()
        owned.clear()
        sending.clear()
        stopping.clear()
        pendingEnds.clear()
        early.clear()
        tails.keys.retainAll(listOfNotNull(view?.run?.takeIf { it.action == INSTALL }?.id))
        active.clear()
        hold()
        if (next == null) return
        collector =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect { event ->
                    if (machine.connection !== next || connection !== next) return@collect
                    when (event.name) {
                        "agents.setupChanged" -> change(readSetupChange(event.data))
                        "agents.setupStep" -> step(readSetupStep(event.data))
                        "agents.setupOutput" -> output(readSetupOutput(event.data))
                    }
                }
            }
        refresh()
    }

    fun refresh(retryOverlap: Boolean = true) {
        val source = connection ?: return
        val request = ++snapshot
        val before = revision
        val output = writes
        failure = null
        machine.scope.launch {
            val result = machine.actions.setup(source, setupRuns()) { request == snapshot }
            if (request != snapshot || machine.connection !== source) return@launch
            when (result) {
                is Failure -> {
                    ready = false
                    invalidateReview()
                    unsupported = result.code == "unknown_method"
                    if (unsupported) reconcile(emptyList()) else failure = result.message
                }
                is Success -> {
                    if (before != revision || retryOverlap && output != writes) {
                        refresh(false)
                        return@launch
                    }
                    reconcile(result.value)
                    ready = true
                    unsupported = false
                }
                null -> Unit
            }
        }
    }

    private fun reconcile(runs: List<SetupRun>) {
        val present = runs.map { it.id }.toSet()
        val current = view
        val lostView = current?.run?.let { it.running && it.id !in present } == true
        if (current != null && lostView) {
            current.unavailable = true
            current.run = null
        }
        val refreshAgents =
            lostView ||
                active.keys.any { it !in present } ||
                runs.any { !it.running && it.id !in ended }
        active.keys.retainAll(present)
        errors.keys.retainAll(present)
        owned.retainAll(present)
        sending.retainAll(present)
        stopping.retainAll(present)
        for (run in runs) {
            if (run.running && run.id !in ended && run.action == INSTALL)
                tails[run.id] = SetupTail(run.text.orEmpty())
            if (run.action == INSTALL) note(run)
            change(run.copy(text = null, log = null), fromList = true)
        }
        if (refreshAgents) connection?.let { machine.agents.refresh(it, fresh = true) }
        tails.keys.retainAll(active.keys + listOfNotNull(view?.run?.id))
        hold()
    }

    private fun note(run: SetupRun) {
        if (run.state == SetupState.FAILED || run.state == SetupState.TIMED_OUT)
            failures[run.agent] =
                InstallFailure(
                    run.reason,
                    run.log
                        ?: tails[run.id]?.text?.takeLast(Limits.MAX_SETUP_LOG_BYTES)
                        ?: failures[run.agent]?.log.orEmpty(),
                )
        else failures.remove(run.agent)
    }

    fun agentsRead() = settling.clear()

    private fun change(run: SetupRun, fromList: Boolean = false) {
        if (run.id in ended || run.id in pendingEnds) return
        revision++
        val id = run.id
        if (run.action == INSTALL && !fromList) note(run)
        if (run.running) {
            if (id !in active && !run.waiting && started() >= Limits.MAX_ACTIVE_SETUPS) {
                refresh()
                return
            }
            active[id] = run
            if (run.action == INSTALL && id !in tails) tails[id] = early.remove(id) ?: SetupTail()
            view?.review?.let {
                if (blocked(it.agent.id, it.action, ignorePending = true) != null) it.valid = false
            }
        } else {
            ended[id] = run
            if (ended.size > Limits.MAX_ENDED_SETUPS) ended.remove(ended.keys.first())
            if (
                run.action == INSTALL &&
                    run.state != SetupState.STOPPED &&
                    (id in active || !fromList)
            )
                settling.add(run.agent)
            active.remove(id)
            owned.remove(id)
            sending.remove(id)
            stopping.remove(id)
            val pending = view?.takeIf {
                it.starting && it.action == run.action && it.agent == run.agent
            }
            errors.remove(id)
            if (pending != null) pendingEnds[id] = run
            if (run.action == SIGN_IN || pending == null) early.remove(id)
            view?.takeIf { it.run?.id == id }?.problem = tails[id]?.step?.problem
            if (run.action == SIGN_IN || view?.run?.id != id) {
                val tail = tails.remove(id)
                if (
                    pending != null &&
                        run.action == INSTALL &&
                        tail != null &&
                        early.size < Limits.MAX_ACTIVE_SETUPS
                )
                    early[id] = tail
            }
            if (!fromList) connection?.let { machine.agents.refresh(it, fresh = true) }
        }
        view
            ?.takeIf { it.run?.id == id }
            ?.let {
                it.run = run
                if (!run.running) it.confirmStop = false
                leaveWhenDone(it)
            }
        hold()
    }

    private fun leaveWhenDone(target: SetupView) {
        val run = target.run ?: return
        if (
            target.review?.guided == true &&
                (run.state == SetupState.STOPPED ||
                    run.state == SetupState.SUCCEEDED && run.check == AgentState.READY)
        )
            leave()
    }

    private fun step(event: SetupStepEvent) = shown(event.run)?.step = event.step

    private fun output(event: SetupOutputEvent) {
        val run = active[event.run]
        if (
            (run == null || run.action == INSTALL) &&
                event.run !in ended &&
                event.run !in pendingEnds
        )
            writes++
        shown(event.run)?.append(event)
    }

    /** Where what the server says of a run is kept, or null when it is not for this app. */
    private fun shown(id: String): SetupTail? {
        if (id in ended || id in pendingEnds) return null
        val run = active[id]
        return when {
            run?.action == INSTALL || id in owned && view?.run?.id == id ->
                tails.getOrPut(id) { SetupTail() }
            view?.starting == true &&
                (run == null || run.agent == view?.agent && run.action == view?.action) &&
                (early.size < Limits.MAX_ACTIVE_SETUPS || id in early) ->
                early.getOrPut(id) { SetupTail() }
            else -> null
        }
    }

    private fun started() = active.values.count { !it.waiting }

    fun queues(agent: String) = machine.agents.cached.find { it.id == agent }?.unattended == true

    fun running(agent: String) = active.values.find { it.agent == agent }

    /** What the install of [agent] is doing, or null when none is under way. */
    fun installWords(agent: Agent): String? {
        val run = running(agent.id)?.takeIf { it.action == INSTALL }
        return when {
            agent.id in queued -> "Waiting…"
            run == null && agent.id !in launching && agent.id !in settling -> null
            run != null && run.id in stopping -> "Stopping…"
            run?.waiting == true ->
                active.values
                    .find { it.action == INSTALL && !it.waiting }
                    ?.let { "Waiting for ${machine.agents.name(it.agent).marked()}" } ?: "Waiting…"
            agent.updating -> "Updating…"
            else -> "Installing…"
        }
    }

    fun installFailure(agent: Agent) =
        failures[agent.id]?.takeIf { agent.offers(INSTALL) && installWords(agent) == null }

    /**
     * Whether a button beside [agent] installs or updates it with a command. For one in an unknown
     * state only its page has that button, unless an install failed.
     */
    fun offersInstall(agent: Agent, onPage: Boolean) =
        !unsupported &&
            agent.offers(INSTALL) &&
            agent.setup?.install?.command != null &&
            busyWords(agent) == null &&
            (onPage || agent.state != AgentState.UNKNOWN || installFailure(agent) != null)

    fun error(run: String) = errors[run]

    fun tail(id: String) = tails[id]

    fun owns(id: String) =
        connection != null && connection === machine.connection && id in owned && id in active

    /** Everyone may stop an install, except on an older server. */
    fun canStop(id: String) =
        owns(id) ||
            connection === machine.connection &&
                active[id]?.let { it.action == INSTALL && queues(it.agent) } == true

    fun sending(id: String) = id in sending

    fun updates(agents: List<Agent>) = agents.filter {
        it.updating &&
            it.unattended &&
            it.setup?.install?.command != null &&
            blocked(it.id, INSTALL) == null
    }

    fun stopping(id: String) = id in stopping

    fun blocked(agent: String, action: SetupAction, ignorePending: Boolean = false): String? {
        val pending = view?.takeIf { it.starting && !ignorePending && running(it.agent) == null }
        return when {
            !ready || connection == null || connection !== machine.connection ->
                "Waiting for setup status."
            running(agent) != null ||
                agent in queued ||
                agent in launching ||
                pending?.agent == agent -> "Setup is already running for this agent."
            action == INSTALL &&
                !queues(agent) &&
                (active.values.any { it.action == INSTALL } || pending?.action == INSTALL) ->
                "Another installation is running."
            action == INSTALL && active.values.any { it.action == INSTALL } -> null
            started() + launching.size + (if (pending == null) 0 else 1) >=
                Limits.MAX_ACTIVE_SETUPS -> "Four setups are running."
            else -> null
        }
    }

    fun canBegin(source: Connected, agent: Agent, action: SetupAction) =
        blocked(agent.id, action) == null &&
            (action == INSTALL && agent.unattended ||
                machine.agents.agent(source, agent.id) === agent)

    fun invalidateReview() {
        view?.review?.valid = false
    }

    fun review(
        source: Connected,
        agent: Agent,
        action: SetupAction,
        session: String? = view?.session,
    ) {
        if (
            view?.starting == true ||
                view?.run?.running == true ||
                source !== connection ||
                machine.agents.agent(source, agent.id) !== agent ||
                !agent.offers(action) ||
                blocked(agent.id, action) != null ||
                action == INSTALL && agent.setup?.install?.command == null
        )
            return
        leave()
        val review = SetupReview(source, agent, action)
        val opened = SetupView(agent.id, action, review, session)
        view = opened
        if (review.guided && !review.provider) start(opened, "") { true }
    }

    fun signIn(source: Connected, agent: Agent, method: AcpMethod) {
        if (
            ACP_OFFERS !in source.features ||
                source !== connection ||
                !canBegin(source, agent, SIGN_IN)
        )
            return
        leave()
        val opened = SetupView(agent.id, SIGN_IN, SetupReview(source, agent, SIGN_IN, method))
        view = opened
        start(opened, "") { true }
    }

    suspend fun addService(review: SetupReview, service: ProviderConfig): String? {
        if (review.signIn?.canAdd != true) return "This agent cannot add services."
        val result =
            machine.actions.setup(review.connection, addProvider(review.agent.id, service)) {
                view?.review === review && review.valid
            }
        return when (result) {
            is Success -> {
                review.providers = result
                if (result.value.any { it.id == service.id && it.apiKey }) null
                else "The computer did not offer this service for API-key sign-in."
            }
            is Failure -> result.displayMessage()
            null -> "Reconnect and choose the agent again."
        }
    }

    fun readProviders(review: SetupReview) {
        review.providers = null
        machine.scope.launch {
            review.providers =
                machine.actions.setup(review.connection, setupProviders(review.agent.id)) {
                    view?.review === review
                }
        }
    }

    /** On an older server the installer may ask, so there its page opens. */
    fun install(source: Connected, agent: Agent) {
        if (agent.unattended) updateAll(source, listOf(agent))
        else {
            review(source, agent, INSTALL)
            view?.takeIf { it.run == null && it.action == INSTALL }?.let { start(it, "") { true } }
        }
    }

    fun updateAll(source: Connected, agents: List<Agent>) {
        if (source !== connection) return
        val ids = agents.map { it.id }.filter { blocked(it, INSTALL) == null }
        queued.addAll(ids)
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            for (agent in ids) {
                if (source !== connection) return@launch
                queued.remove(agent)
                launching.add(agent)
                failures.remove(agent)
                val result =
                    machine.actions.setup(source, setupStart(agent, INSTALL, null)) {
                        source === connection
                    }
                if (source !== connection) return@launch
                launching.remove(agent)
                when (result) {
                    is Success -> if (result.value.id !in active) change(result.value)
                    is Failure ->
                        failures[agent] =
                            InstallFailure(failed(null, null, result), "", refused = true)
                    null -> Unit
                }
            }
        }
    }

    fun watch(run: SetupRun) {
        if (view != null || active[run.id] != run || connection !== machine.connection) return
        view =
            SetupView(run.agent, run.action).also {
                it.run = run
                it.error = errors[run.id]
            }
    }

    fun leave() {
        val old = view ?: return
        old.review?.valid = false
        old.run?.let {
            if (it.action == SIGN_IN) owned.remove(it.id)
            if (!it.running || it.action == SIGN_IN) tails.remove(it.id)
        }
        pendingEnds.clear()
        early.clear()
        view = null
        hold()
    }

    fun back() {
        val current = view ?: return
        if (current.starting) return
        if (current.action == SIGN_IN && current.run?.let { owns(it.id) } == true)
            current.confirmStop = true
        else leave()
    }

    fun start(
        target: SetupView,
        provider: String,
        apiKey: Boolean = false,
        unchanged: () -> Boolean,
    ) {
        val review = target.review ?: return
        val source = review.connection
        fun eligible() =
            view === target &&
                target.run == null &&
                review.valid &&
                source === connection &&
                machine.agents.agent(source, target.agent) === review.agent &&
                blocked(target.agent, target.action, true) == null &&
                unchanged()
        if (target.starting || !review.accepts(provider) || !eligible()) return
        target.starting = true
        target.apiKey = apiKey
        target.error = null
        machine.scope.launch {
            val result =
                machine.actions.setup(
                    source,
                    setupStart(
                        target.agent,
                        target.action,
                        provider.takeIf { review.provider },
                        apiKey,
                        review.acpMethod?.id,
                    ),
                    ::eligible,
                )
            if (connection !== source || machine.connection !== source || view !== target)
                return@launch
            target.starting = false
            when (result) {
                is Success -> {
                    val reply = result.value
                    if (reply.agent != target.agent || reply.action != target.action) {
                        review.valid = false
                        target.error = UNKNOWN_OUTCOME
                        refresh()
                    } else {
                        val run = pendingEnds[reply.id] ?: ended[reply.id] ?: reply
                        target.run = run
                        change(run)
                        if (run.running) owned.add(run.id)
                        if (run.action == INSTALL || run.running)
                            early[run.id]?.let { tails[run.id] = it }
                        hold()
                        leaveWhenDone(target)
                    }
                }
                is Failure -> failed(target, target.run?.id, result)
                null -> review.valid = false
            }
            pendingEnds.clear()
            early.clear()
            tails.keys.retainAll(active.keys + listOfNotNull(target.run?.id))
        }
    }

    fun send(target: SetupView, id: String, text: String, raw: Boolean = false) {
        if (validSetupInput(text)) write(target, id, setupInput(id, text, raw), sending)
    }

    fun choose(target: SetupView, id: String, choice: Int, step: Long) {
        write(target, id, setupInput(id, choice, step), sending)
    }

    fun send(target: SetupView, id: String, key: SetupKey) {
        write(target, id, setupInput(id, key), sending)
    }

    fun stop(target: SetupView, id: String) {
        target.confirmStop = false
        write(target, id, setupStop(id), stopping)
    }

    fun cancel(run: SetupRun) = write(null, run.id, setupStop(run.id), stopping)

    private fun write(
        target: SetupView?,
        id: String,
        call: SessionCall<Unit>,
        pending: MutableSet<String>,
    ) {
        val source = connection ?: return
        fun eligible() =
            (target == null || view === target && target.run?.id == id) &&
                (owns(id) || pending === stopping && canStop(id))
        if (!eligible() || !pending.add(id)) return
        errors.remove(id)
        target?.error = null
        machine.scope.launch {
            val result = machine.actions.setup(source, call, ::eligible)
            if (source !== machine.connection || source !== connection) return@launch
            if (result !is Success || pending === sending) pending.remove(id)
            if (result is Failure && (owns(id) || canStop(id))) {
                val current = view?.takeIf { it.run?.id == id } ?: target
                errors[id] = failed(current, id, result)
            }
        }
    }

    /** Reads again what [error] says has changed, and gives the words for it. */
    private fun failed(target: SetupView?, run: String?, error: Failure): String {
        val words = if (error.replyLost) UNKNOWN_OUTCOME else error.message
        target?.error = words
        when {
            error.replyLost -> {
                invalidateReview()
                ready = false
                refresh()
            }
            error.code == "setup_busy" -> {
                ready = false
                invalidateReview()
                refresh()
            }
            error.code in
                listOf("invalid_params", "unknown_agent", "unsupported", "agent_unavailable") ->
                connection?.let { machine.agents.refresh(it, fresh = true) }
            error.code in listOf("not_allowed", "not_found") -> {
                if (run != null) {
                    owned.remove(run)
                    if (active[run]?.action == SIGN_IN) tails.remove(run)
                    hold()
                }
                refresh()
            }
        }
        return words
    }

    private companion object {
        const val UNKNOWN_OUTCOME = "The outcome is unknown. Check setup status after reconnecting."
    }
}
