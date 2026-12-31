package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.LEFT_OUT_EVENT
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_OPEN_PAGE
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_READ
import io.github.wilsonwan.whaleshark.protocol.TerminalChange
import io.github.wilsonwan.whaleshark.protocol.TerminalRecord
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.protocol.TerminalState
import io.github.wilsonwan.whaleshark.protocol.TerminalText
import io.github.wilsonwan.whaleshark.protocol.readTerminalChange
import io.github.wilsonwan.whaleshark.protocol.readTerminalPage
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive

private val usualSize = TerminalSize(80, 24)
private const val TOO_OLD = "The server is too old for terminals."

internal val TerminalRecord.end: String?
    get() =
        when (state) {
            TerminalState.RUNNING -> null
            TerminalState.LOST -> "Lost"
            TerminalState.EXITED ->
                exit?.signal?.let { "exited with signal ${it.marked()}" }
                    ?: "exited with code ${exit?.code}"
        }

internal val TerminalRecord.activity: String
    get() {
        val word =
            when {
                state != TerminalState.RUNNING -> "Ended"
                foreground != null || commandLine != null -> "Running"
                else -> "Ready"
            }
        val program = (foreground ?: commandLine ?: title)?.oneLine()?.ifBlank { null }
        return listOfNotNull(word, program).joinToString(" · ")
    }

/** The page at [address] of the saved command that runs in terminal [terminal]. */
internal data class CommandPage(val terminal: String, val address: WebAddress.Here)

/** The page that [commands] have for what runs here, when this phone can show it. */
internal fun TerminalRecord.page(commands: List<FolderCommand>): CommandPage? {
    if (!isRunning || commandLine == null) return null
    val page = commands.firstNotNullOfOrNull { command ->
        command.page.takeIf { command.line == commandLine }
    }
    return page?.let { webAddress(it) as? WebAddress.Here }?.let { CommandPage(id, it) }
}

/** The terminals of a session, the oldest first, and the one that its page shows. */
internal class SessionTerminals(
    val machine: MachineSessions,
    private val session: String,
) {
    var records by mutableStateOf(emptyList<TerminalRecord>())
        private set

    var listed by mutableStateOf(false)
        private set

    var starting by mutableStateOf(false)
        private set

    /** Whether the lines of a terminal can be read, now or once the connection is back. */
    var readable by mutableStateOf(false)
        private set

    /** Why there is no list, or no new terminal. */
    var failure by mutableStateOf<String?>(null)
        private set

    var tooOld by mutableStateOf(false)
        private set

    /** What did not work with the shown terminal. */
    var notice by mutableStateOf<String?>(null)
        private set

    /** The running terminal that closes with a yes. */
    var closing by mutableStateOf<TerminalRecord?>(null)

    var shown by mutableStateOf<ShownTerminal?>(null)
        private set

    /** The page of a command whose server was found last. */
    var answered by mutableStateOf<CommandPage?>(null)
        private set

    private val calls = machine.actions.terminals
    private val inputs = mutableMapOf<String, TerminalInput>()
    private var source: Connected? = null
    private var visible = false
    private var draining: Job? = null
    private var following: Job? = null
    private var listing: Job? = null
    private var startWhenEmpty = true
    private var choseWhileStarting = false
    private var failedCommand: FolderCommand? = null

    fun retry() {
        if (listed) start(failedCommand) else list()
    }

    /** What events said while a reply was on its way, with null for a terminal that is gone. */
    private val meanwhile = mutableMapOf<String, TerminalRecord?>()

    fun observe(visible: Boolean, connection: Connected?) {
        val appeared = visible && !this.visible
        this.visible = visible
        if (connection !== source) connect(connection)
        if (connection != null && visible && !listed && listing == null) list()
        if (listed) show()
        if (appeared) shown?.take()
    }

    private fun connect(connection: Connected?) {
        following?.cancel()
        listing?.cancel()
        listing = null
        inputs.values.forEach { it.stop() }
        inputs.clear()
        shown?.attach(null)
        source = connection
        listed = false
        starting = false
        failure = null
        notice = null
        closing = null
        if (connection == null) return
        readable = TERMINAL_READ in connection.features
        following =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect { if (source === connection) heard(it) }
            }
    }

    var openPage: ((String) -> Unit)? = null

    private fun heard(event: Event) {
        readTerminalPage(event)?.let { page ->
            val connection = source ?: return
            val screen = shown ?: return
            if (
                visible &&
                    connection === machine.connection &&
                    TERMINAL_OPEN_PAGE in connection.features &&
                    screen.record.session == session &&
                    screen.record.id == page.terminal &&
                    !screen.record.byAgent &&
                    screen.typing &&
                    screen.shows(connection, page.transfer)
            )
                openPage?.invoke(page.url)
            return
        }
        if (event.name == LEFT_OUT_EVENT) {
            val name = event.data["name"]?.jsonPrimitive?.content.orEmpty()
            if (name.startsWith("terminals.") && (listed || listing != null)) list()
            return
        }
        when (val change = readTerminalChange(event)) {
            null -> Unit
            is TerminalChange.Changed ->
                if (change.terminal.session == session) learn(change.terminal.id, change.terminal)
            is TerminalChange.Removed -> learn(change.id, null)
        }
    }

    private fun learn(id: String, record: TerminalRecord?) {
        if (listing != null || starting) meanwhile[id] = record
        if (listed) replace(records.with(id, record))
    }

    private fun List<TerminalRecord>.with(id: String, record: TerminalRecord?) =
        when {
            record == null -> filter { it.id != id }
            any { it.id == id } -> map { if (it.id == id) record else it }
            else -> this + record
        }

    private fun appeared(
        command: FolderCommand?,
        before: List<TerminalRecord>,
        next: List<TerminalRecord>,
    ) =
        command != null &&
            next.any { record ->
                record.commandLine == command.line && before.none { it.sameAs(record) }
            }

    private fun replace(next: List<TerminalRecord>) {
        if (appeared(failedCommand, records, next)) {
            failedCommand = null
            failure = null
        }
        val before = records
        for (old in before) {
            if (next.none { it.sameAs(old) && it.isRunning }) inputs.remove(old.id)?.stop()
        }
        records = next
        if (closing?.let { asked -> next.none { it.sameAs(asked) && it.isRunning } } == true)
            closing = null
        val chosen = machine.shownTerminals[session]
        if (next.none { it.id == chosen }) {
            val place = before.indexOfFirst { it.id == chosen }.coerceAtLeast(0)
            choose(next.getOrNull(minOf(place, next.lastIndex))?.id)
        }
        show()
    }

    private fun choose(id: String?) {
        if (id == null) machine.shownTerminals.remove(session)
        else machine.shownTerminals[session] = id
    }

    private fun show() {
        if (draining != null) return
        val record = records.find { it.id == machine.shownTerminals[session] }
        val before = shown
        if (record == null || before?.record?.sameAs(record) != true) {
            before?.close()
            shown = record?.let { ShownTerminal(machine, it, ::reported, ::type) }
        } else if (before.record != record) before.changed(record)
        shown?.attach(source.takeIf { visible && record?.state != TerminalState.LOST })
    }

    private fun type(id: String, text: String) {
        val connection = source ?: return
        val input =
            inputs.getOrPut(id) {
                TerminalInput(machine.scope, { calls.type(connection, id, it) }, ::reported)
            }
        input.push(text)
    }

    private fun reported(problem: Failure) {
        notice = problem.message
        if (problem.code == "terminal_exited" || problem.code == ErrorCodes.NOT_FOUND) list()
    }

    fun select(record: TerminalRecord) {
        choseWhileStarting = starting
        notice = null
        choose(record.id)
        show()
    }

    fun list() {
        val connection = source ?: return
        listing?.cancel()
        failedCommand = null
        meanwhile.clear()
        failure = null
        listing =
            machine.scope.launch {
                val reply = calls.list(connection, session)
                listing = null
                when (reply) {
                    is Failure -> {
                        tooOld = reply.code == ErrorCodes.UNKNOWN_METHOD
                        failure = if (tooOld) TOO_OLD else reply.message
                    }
                    is Success -> {
                        listed = true
                        val found = reply.value.filter { it.session == session }
                        replace(
                            meanwhile.entries.fold(found) { all, (id, record) ->
                                all.with(id, record)
                            }
                        )
                        if (records.isEmpty() && startWhenEmpty) start()
                        startWhenEmpty = false
                    }
                }
            }
    }

    fun start(command: FolderCommand? = null) {
        val connection = source ?: return
        if (starting) return
        val before = records
        starting = true
        choseWhileStarting = false
        failedCommand = null
        failure = null
        notice = null
        meanwhile.clear()
        machine.scope.launch {
            val size = shown?.record?.size ?: usualSize
            val reply = calls.create(connection, session, size, command)
            if (source !== connection) return@launch
            starting = false
            when (reply) {
                is Failure -> {
                    if (appeared(command, before, records)) return@launch
                    failedCommand = command
                    failure = reply.message
                }
                is Success -> {
                    val made = reply.value
                    val latest = if (made.id in meanwhile) meanwhile[made.id] else made
                    if (latest != null) {
                        if (!choseWhileStarting) choose(latest.id)
                        replace(records.with(latest.id, latest))
                    }
                }
            }
        }
    }

    /** Runs while [page] stands above its terminal, until a program of the session has the port. */
    suspend fun await(connection: Connected, page: CommandPage) {
        val servers = machine.browser(session).servers
        while (answered != page && servers.canLook(connection)) {
            val ports = servers.lookup(connection)
            if (ports is Success && ports.value.any { it.port == page.address.origin.port })
                answered = page
            else delay(portsLookEvery)
        }
    }

    /** What terminal [record] shows, as text. */
    suspend fun read(record: TerminalRecord): SessionResult<TerminalText> {
        val connection = source ?: return Failure("Not connected.")
        return calls.read(connection, session, record.id)
    }

    /** Asks first when the terminal still runs. */
    fun close(record: TerminalRecord, sure: Boolean = false) {
        val connection = source ?: return
        if (record.isRunning && !sure) {
            closing = record
            return
        }
        closing = null
        notice = null
        machine.scope.launch {
            val reply = calls.close(connection, record.id)
            if (source !== connection) return@launch
            if (reply is Failure) reported(reply) else learn(record.id, null)
        }
    }

    fun reopen(): SessionTerminals {
        draining?.cancel()
        draining = null
        machine.drainingTerminals.remove(session)
        return this
    }

    fun leave() {
        shown?.close()
        shown = null
        closing = null
        val pending = inputs.values.mapNotNull { it.sending }.filter { it.isActive }
        if (pending.isEmpty()) {
            connect(null)
            return
        }
        machine.drainingTerminals[session] = this
        draining =
            machine.scope.launch {
                val disconnect = launch {
                    machine.link.state.first { it !== source }
                    connect(null)
                }
                pending.joinAll()
                disconnect.cancel()
                machine.drainingTerminals.remove(session)
                connect(null)
            }
    }
}

private val TerminalRecord.isRunning
    get() = state == TerminalState.RUNNING
