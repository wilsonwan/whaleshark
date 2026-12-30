package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.BackgroundKind
import io.github.wilsonwan.whaleshark.protocol.BackgroundOutcome
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SessionBackground
import io.github.wilsonwan.whaleshark.protocol.SessionPort
import io.github.wilsonwan.whaleshark.protocol.TerminalRecord
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** Something that runs, or ran, beside the conversation. */
internal data class BackgroundRow(
    val key: String,
    val name: String,
    val state: SubagentState,
    val since: Long,
    /** When it ended. Null when it goes on or when that is not known. */
    val endedAt: Long?,
    /** What it does now. */
    val doing: String? = null,
    val subagent: Subagent? = null,
    val entry: SessionBackground? = null,
) {
    val goesOn
        get() = state <= SubagentState.RUNNING
}

private const val SHOWN_FROM = 10_000L

/** How long it ran, or runs already. Null while that is short, and where its end is not known. */
internal fun BackgroundRow.ranFor(now: Long): String? =
    when {
        endedAt != null -> elapsed(endedAt - since)
        goesOn && now - since >= SHOWN_FROM -> elapsed(now - since)
        else -> null
    }

private fun Subagent.Task.doing(): String? =
    content.progress?.let { progress ->
        progress.summary?.oneLine()?.ifEmpty { null }
            ?: progress.lastTool?.oneLine()?.ifEmpty { null }
    }

private fun entryRow(entry: SessionBackground, run: Subagent.Task?) =
    BackgroundRow(
        entry.id,
        entry.text.oneLine(),
        when (entry.end?.how) {
            null -> SubagentState.RUNNING
            BackgroundOutcome.DONE -> SubagentState.DONE
            BackgroundOutcome.FAILED -> SubagentState.FAILED
            BackgroundOutcome.STOPPED -> SubagentState.STOPPED
        },
        entry.since,
        entry.end?.at,
        run?.doing(),
        run,
        entry,
    )

private fun subagentRow(subagent: Subagent, title: String) =
    when (subagent) {
        is Subagent.Child -> {
            val session = subagent.row.session
            val goesOn = subagent.state <= SubagentState.RUNNING
            BackgroundRow(
                subagent.key,
                title,
                subagent.state,
                session.workingSince ?: session.lastActivity,
                if (goesOn) null else session.lastActivity,
                subagent.row.sentence,
                subagent,
            )
        }
        is Subagent.Task ->
            BackgroundRow(
                subagent.key,
                title,
                subagent.state,
                subagent.item.time,
                subagent.content.duration?.let { subagent.item.time + it },
                subagent.doing(),
                subagent,
            )
    }

/** All that runs beside a conversation, and what ended there, the oldest first. */
internal fun backgroundRows(
    entries: List<SessionBackground>,
    subagents: List<Subagent>,
    title: (Subagent) -> String,
): List<BackgroundRow> {
    val runs = subagents.filterIsInstance<Subagent.Task>().associateBy { it.key }
    val listed = entries.mapNotNullTo(HashSet()) { it.item }
    return (entries.map { entryRow(it, runs[it.item]) } +
            subagents.filter { it.key !in listed }.map { subagentRow(it, title(it)) })
        .sortedBy { it.since }
}

/**
 * The rows of an open list: those it showed [before], as they are now, and those that go on. One
 * that is gone from what is known ended with its agent.
 */
internal fun shownRows(before: List<BackgroundRow>, now: List<BackgroundRow>): List<BackgroundRow> {
    val current = now.associateBy { it.key }
    val known = before.mapTo(HashSet()) { it.key }
    return before.map { row ->
        current[row.key] ?: if (row.goesOn) row.copy(state = SubagentState.STOPPED) else row
    } + now.filter { it.goesOn && it.key !in known }
}

/** The words of the pill, and whether something needs the person. */
internal data class PillWords(val text: String, val asks: Boolean, val quiet: Boolean = false)

internal fun pillWords(rows: List<BackgroundRow>): PillWords? {
    val asking = rows.count { it.state == SubagentState.ASKS }
    val running = rows.count { it.state == SubagentState.RUNNING }
    return when {
        asking == 1 -> PillWords("1 needs you", true)
        asking > 1 -> PillWords("$asking need you", true)
        running > 0 -> PillWords("$running running", false)
        else -> null
    }
}

/** The list of what runs beside one conversation, and what the person did with it. */
@Stable
internal class BackgroundBook(private val machine: MachineSessions, private val session: String) {
    val stops = Stops(machine)
    val servers
        get() = machine.browser(session).servers

    fun choose(terminal: TerminalRecord) {
        machine.shownTerminals[session] = terminal.id
    }

    var rows by mutableStateOf<List<BackgroundRow>?>(null)

    private var listed by mutableStateOf<Pair<Connected, List<SessionPort>>?>(null)

    fun ports(connection: Connected) = listed?.takeIf { it.first === connection }?.second.orEmpty()

    suspend fun lookForPorts(connection: Connected) {
        listed = null
        val found = servers.lookup(connection)
        if (found is SessionResult.Success) listed = connection to found.value
    }

    fun openPort(port: Int) = machine.browser(session).go("$port")

    fun stop(row: BackgroundRow) =
        stops.stop(row.key) {
            stopBackground(session, row.key)
        }
}

internal class BackgroundShown(
    private val book: BackgroundBook,
    private val now: List<BackgroundRow>,
    private val subagents: SubagentsShown,
    val connection: Connected?,
    private val toTerminal: () -> Unit,
    private val toBrowser: () -> Unit,
) {
    val servers =
        if (connection != null && SESSION_SERVERS in connection.features) book.servers else null
    val pill =
        pillWords(now) ?: servers?.let { PillWords("Terminals and servers", false, quiet = true) }
    val stops
        get() = book.stops

    /** The rows of the list, or null while it is closed. */
    val rows
        get() = book.rows?.let { shownRows(it, now) }

    fun open() {
        book.rows = now.filter { it.goesOn }
    }

    fun close() {
        book.rows = null
    }

    fun show(terminal: TerminalRecord) {
        book.choose(terminal)
        close()
        toTerminal()
    }

    fun keep() {
        rows?.let { if (it != book.rows) book.rows = it }
    }

    /** The commands whose ports may be asked for. */
    val commands
        get() =
            rows
                .orEmpty()
                .filter { it.goesOn && it.entry?.kind == BackgroundKind.COMMAND }
                .map { it.key }

    suspend fun lookForPorts() {
        if (servers == null && connection != null && SESSION_PORTS in connection.features)
            book.lookForPorts(connection)
    }

    fun ports(row: BackgroundRow) =
        if (servers == null && connection != null && row.goesOn)
            book.ports(connection).filter { it.background == row.key }.map { it.port }
        else emptyList()

    val opensPorts
        get() = connection != null && PORT_STREAMS in connection.features

    fun openPort(port: Int) {
        close()
        book.openPort(port)
        toBrowser()
    }

    fun canStop(row: BackgroundRow) =
        row.goesOn &&
            if (row.entry != null) connection != null && row.entry.canStop
            else row.subagent != null && subagents.canStop(row.subagent)

    fun stop(row: BackgroundRow) {
        if (row.entry != null) book.stop(row)
        else row.subagent?.let { subagents.stop(it, book.stops) }
    }
}

@Composable
internal fun rememberBackground(
    machine: MachineSessions,
    session: String,
    entries: List<SessionBackground>,
    subagents: SubagentsShown,
    connection: Connected?,
    toTerminal: () -> Unit,
    toBrowser: () -> Unit,
): BackgroundShown {
    val book = remember(machine, session) { BackgroundBook(machine, session) }
    val browser by rememberUpdatedState(toBrowser)
    val terminal by rememberUpdatedState(toTerminal)
    val shown =
        remember(book, entries, subagents, connection) {
            BackgroundShown(
                book,
                backgroundRows(entries, subagents.background, subagents::title),
                subagents,
                connection,
                { terminal() },
            ) {
                browser()
            }
        }
    SideEffect { shown.keep() }
    val commands = shown.commands
    LaunchedEffect(book, connection, commands) { if (commands.isNotEmpty()) shown.lookForPorts() }
    return shown
}
