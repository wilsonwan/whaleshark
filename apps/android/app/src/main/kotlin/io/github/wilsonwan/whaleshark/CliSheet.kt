package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val CLI_TITLE = "Continue from the command line"

internal data class CliSelection(val row: CliConversation, val confirmed: Boolean = false)

internal class CliPicker(val machine: MachineSessions, val folder: String?) {
    val search = TextFieldState()
    var only by mutableStateOf(false)
    var listing by mutableStateOf<CliListing?>(null)
    var confirm by mutableStateOf<CliConversation?>(null)
    var trust by mutableStateOf<Pair<String, CliSelection>?>(null)
    var failure by mutableStateOf<String?>(null)
    var destination by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    private var job: Job? = null
    private var requestedOn: Connected? = null
    private var retry: CliSelection? = null

    fun close() = job?.cancel()

    fun retry() = request(retry)

    fun request(choice: CliSelection? = null) {
        if (busy) return
        val connection = machine.connection
        if (connection == null) {
            confirm = null
            trust = null
            failure = "Connection lost."
            retry = choice
            return
        }
        if (CLI_CONVERSATIONS !in connection.features) return
        requestedOn = connection
        failure = null
        retry = null
        confirm = null
        trust = null
        busy = true
        job =
            machine.scope.launch {
                if (choice == null) {
                    when (val result = machine.actions.write(connection) { send(listCli()) }) {
                        is SessionResult.Success -> listing = result.value
                        is SessionResult.Failure -> failure = result.message
                        null -> failure = "Connection lost."
                    }
                } else take(connection, choice)
                busy = false
            }
    }

    fun followTrust(decided: Boolean) {
        val choice = trust?.second ?: return
        if (machine.connection !== requestedOn) {
            trust = null
            lost(choice)
        } else if (decided) request(choice)
    }

    private suspend fun take(connection: Connected, choice: CliSelection) {
        val row = choice.row
        val link = machine.link
        val result =
            machine.actions.write(connection) { send(continueCli(row.id, choice.confirmed)) }
        when (result) {
            is SessionResult.Success -> {
                val key = EntityKey("session", result.value)
                combine(link.directory.snapshot, link.state, ::Pair).first { (snapshot, state) ->
                    key in snapshot.entities || state !== connection
                }
                if (machine.connection === connection) destination = result.value else lost(choice)
            }
            is SessionResult.Failure ->
                when (result.code) {
                    "conflict" -> {
                        if (
                            choice.confirmed ||
                                result.message ==
                                    "Another program has this conversation open. Close it there and try again."
                        ) {
                            failure = result.message
                            retry = choice.copy(confirmed = true)
                        } else confirm = row
                    }
                    "trust_required" -> {
                        val id = link.directory.snapshot.value.projectAt(row.folder)
                        if (id != null) trust = id to choice
                        else
                            when (
                                val added =
                                    machine.actions.write(connection) {
                                        send(addProject(row.folder))
                                    }
                            ) {
                                is SessionResult.Success -> trust = added.value.project.id to choice
                                is SessionResult.Failure -> failed(choice, added)
                                null -> lost(choice)
                            }
                    }
                    "not_found" -> {
                        failure = result.message
                        listing = listing?.let {
                            it.copy(
                                conversations =
                                    it.conversations.filterNot { item -> item.id == row.id }
                            )
                        }
                    }
                    else -> failed(choice, result)
                }
            null -> lost(choice)
        }
    }

    private fun failed(choice: CliSelection, result: SessionResult.Failure) {
        if (result.replyLost) return lost(choice)
        if (result.code == null) retry = choice
        failure = result.message
    }

    private fun lost(choice: CliSelection) {
        failure = "Connection lost. The session may already be open."
        retry = choice
    }

    val canRetry
        get() = listing == null || retry != null
}

@Composable
internal fun CliSheet(
    view: CliPicker,
    computer: Machine,
    close: () -> Unit,
    open: (String) -> Unit,
) {
    val machine = view.machine
    val connection = computer.state() as? Connected
    val directory = computer.directory()
    val enabled = CLI_CONVERSATIONS in connection?.features.orEmpty()
    RetainedEffect(view) { onRetire { view.close() } }
    if (!enabled && connection != null) {
        LaunchedEffect(view) { close() }
        return
    }
    view.destination?.let { id ->
        LaunchedEffect(view, id) {
            close()
            open(id)
        }
    }
    val scroll = rememberLazyListState()
    val trust = view.trust
    val confirm = view.confirm
    val title = if (trust == null) CLI_TITLE else "Trust this folder?"
    Sheet(title, close, tall = true) {
        when {
            trust != null -> {
                val project = directory.project(trust.first)
                val decided =
                    project != null &&
                        project.trust != ProjectTrust.ASK &&
                        !machine.projects.busy(trust.first)
                LaunchedEffect(trust, connection, decided) { view.followTrust(decided) }
                if (project == null) MessageLine("Waiting for the folder…")
                else if (project.trust == ProjectTrust.ASK)
                    TrustStep(machine.projects, trust.first, project, enabled)
            }
            confirm != null ->
                Column(
                    Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
                    Arrangement.spacedBy(12.dp),
                ) {
                    Revealed(confirm.title)
                    Text("This may still be open in a terminal. Both would write to it.")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Action("Back", "cli-back") { view.confirm = null }
                        Action(
                            "Continue anyway",
                            "cli-confirm",
                            enabled = enabled,
                            look = Look.FILLED,
                        ) {
                            view.request(CliSelection(confirm, true))
                        }
                    }
                }
            else -> CliList(view, enabled, scroll)
        }
    }
}

@Composable
private fun ColumnScope.CliList(view: CliPicker, connected: Boolean, scroll: LazyListState) {
    val listing = view.listing
    SheetSearch(view.search, "Search conversations", "cli-search")
    val folder = view.folder
    val query = view.search.text.toString().trim()
    val only = view.only
    val rows =
        if (listing == null) emptyList()
        else
            produceState<List<CliConversation>?>(null, listing, query, only) {
                    if (query.isEmpty() && !only) {
                        value = listing.conversations
                        return@produceState
                    }
                    value =
                        withContext(view.machine.worker) {
                            listing.conversations.filter { row ->
                                (!only || row.folder == folder) &&
                                    (query.isEmpty() ||
                                        row.title.contains(query, true) ||
                                        row.name.contains(query, true) ||
                                        row.folder.contains(query, true) ||
                                        foundFolder(row.folder, listing.home)
                                            .shown
                                            .contains(query, true))
                            }
                        }
                }
                .value ?: return
    val now = clock(60000)
    val error = view.failure
    if (error != null) {
        MessageLine(error)
        if (view.canRetry) Action("Try again", "cli-retry", enabled = connected) { view.retry() }
    }
    LazyColumn(Modifier.weight(1f), state = scroll) {
        item("controls") {
            if (folder != null)
                SwitchRow(
                    "Only in ${foundFolder(folder, listing?.home).shown}",
                    "cli-only",
                    view.only,
                ) {
                    view.only = it
                }
            if (error == null && !connected) MessageLine("Connection lost.")
            else if (error == null && view.busy)
                MessageLine(
                    if (listing == null) "Looking for conversations…" else "Opening conversation…"
                )
            if (listing?.missing == true)
                MessageLine("Some folders are missing. Their conversations are hidden.")
            if (listing != null && rows.isEmpty())
                MessageLine(
                    if (listing.conversations.isEmpty()) "No conversations found."
                    else "No matches."
                )
        }
        if (listing == null) return@LazyColumn
        items(rows, { it.id }) { row ->
            SheetRow(
                row.title,
                "cli-${row.id}",
                opens(connected && !view.busy) {
                    view.request(CliSelection(row))
                },
                Modifier.semantics { onClick("Continue conversation", null) },
                plain = true,
                detail = "${row.name} · ${foundFolder(row.folder, listing.home).shown}",
                detailLines = 1,
                mark = if (row.updated > 0) ago(row.updated, now) else null,
            )
        }
    }
}
