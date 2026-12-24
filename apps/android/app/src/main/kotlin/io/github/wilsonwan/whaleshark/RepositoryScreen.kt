package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay

private const val SEARCH_DELAY_MS = 300L
private const val UNKNOWN_CLONE = "The clone outcome is unknown. Check Projects for recent clones."
private val margin = Modifier.padding(horizontal = 16.dp)

/** Chooses a repository from GitHub, or takes the address of any other, and clones it. */
@Composable
internal fun RepositoryScreen(
    machine: MachineSessions,
    view: FolderBrowser,
    connection: Connected,
    computer: String,
    directory: DirectorySnapshot,
    others: List<Machine> = emptyList(),
) {
    val toBring = machine.bringing.list
    val alsoOn = others.alsoOn(toBring)
    val form = view.repositories
    val following = form.following
    if (form.starting || following != null) {
        Following(machine, form, following?.let(machine.clones::find), connection, others)
        return
    }
    val list = form.list
    val typed = form.text.text.toString().trim()
    val address = repositoryAddress(typed)
    val found = address as? RepositoryAddress.Found
    val query =
        when {
            address == null -> typed
            found?.label == typed -> typed
            else -> ""
        }.take(MAX_REPOSITORY_QUERY)
    LaunchedEffect(typed) { form.forgetProblem() }
    if (connection.lists) {
        LaunchedEffect(connection) { list.read(connection) }
        val projects = directory.projects().size
        LaunchedEffect(connection, projects) { list.readProjects(connection) }
        AfterGitHubSignIn(machine.gitHub.succeeded) { list.read(connection, refresh = true) }
        val asks = list.asks(query)
        LaunchedEffect(query, asks) {
            list.forgetProblem()
            if (!asks) return@LaunchedEffect
            delay(SEARCH_DELAY_MS)
            list.search(query)
        }
    }
    fun clone(address: RepositoryAddress.Found) =
        form.clone(connection, address.url, address.folder, view.home, alsoOn)
    val shown = list.matching(query)
    val rows = shown.repositories.filter { it.repository.key != found?.gitHub?.key }
    val running =
        machine.clones.open.mapNotNull {
            val from = repositoryAddress(it.url) as? RepositoryAddress.Found
            from?.gitHub?.key?.takeIf { _ -> it.state is CloneState.Running }
        }
    val refusal = list.refusal
    LazyColumn(
        Modifier.fillMaxWidth().imePadding().testTag("repositories"),
        contentPadding = PaddingValues(bottom = 16.dp),
    ) {
        item {
            val label =
                if (connection.lists) "Search your repositories, or paste an address"
                else "Address of the repository"
            Text(
                label,
                margin.padding(top = 8.dp).clearAndSetSemantics {},
                style = MaterialTheme.typography.labelLarge,
            )
            CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                SheetSearch(form.text, label, "repository", hint = "owner/name or address")
            }
            val wrong =
                form.problem(RepositoryForm.Part.ADDRESS)
                    ?: "This GitHub address does not name a repository."
                        .takeIf { address == RepositoryAddress.NoRepository }
            Problem(wrong)
            if (found != null) {
                val project = found.gitHub?.let { list.projectOf(it, directory) }
                Offered(found, project != null, computer) {
                    if (project != null) machine.projects.goTo(project) else clone(found)
                }
            }
            Problem(form.problem(RepositoryForm.Part.ALL))
            AlsoOn(others, toBring, margin.padding(vertical = 4.dp))
            Where(form, form.place(connection, view.home), found?.folder, connection.lists)
        }
        if (connection.lists && refusal != null && (address == null || query.isNotEmpty()))
            item { NoList(machine, refusal, computer) { list.read(connection, refresh = true) } }
        else if (connection.lists && (address == null || query.isNotEmpty())) {
            items(rows, { it.repository.key }) { one ->
                val project = list.projectOf(one.repository, directory)
                RepositoryRow(one, project != null, one.repository.key in running) {
                    if (project != null) machine.projects.goTo(project)
                    else clone(gitHubAddress(one.repository))
                }
            }
            item {
                val searching = list.asks(query) && list.problem == null
                val words =
                    when {
                        list.loading -> "Loading your repositories…"
                        searching -> "Searching…"
                        rows.isNotEmpty() || found != null -> null
                        query.isEmpty() ->
                            "This GitHub account has no repositories yet. Paste the address of any other one above."
                        else ->
                            "No repository of yours matches. Paste the address of any other one above."
                    }
                if (words != null)
                    Text(
                        words,
                        Modifier.rowRoom().padding(vertical = 12.dp).semantics {
                            liveRegion = LiveRegionMode.Polite
                        },
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                if (!shown.complete && !searching)
                    Text(
                        "Not every match is shown. Type more of the name.",
                        Modifier.rowRoom().padding(vertical = 12.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                Problem(list.problem)
                if (query.isEmpty() && list.more)
                    Action(
                        if (list.adding) "Loading…" else "Show more",
                        "more-repositories",
                        margin,
                        enabled = !list.adding,
                        onClick = list::readMore,
                    )
            }
        }
    }
    form.choosing?.let { PlaceChoice(it, connection, directory, form::leavePlace) }
}

@Composable
private fun Problem(message: String?) {
    if (message != null) Box(margin.padding(vertical = 4.dp)) { MessageLine(message.marked()) }
}

@Composable
private fun Offered(
    address: RepositoryAddress.Found,
    already: Boolean,
    computer: String,
    take: () -> Unit,
) {
    SheetGroup(margin.padding(vertical = 4.dp)) {
        SheetRow(
            address.label,
            "repository-offered",
            opens(open = take),
            detail = if (already) "Already a project on $computer" else null,
            aside = {
                Text(
                    if (already) "Open" else "Clone",
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge,
                )
            },
        )
    }
}

@Composable
private fun RepositoryRow(
    one: ListedRepository,
    already: Boolean,
    cloning: Boolean,
    press: () -> Unit,
) {
    val mark =
        when {
            already -> "Already a project"
            cloning -> "Cloning…"
            else -> null
        }
    SheetRow(
        one.repository.toString(),
        "repository-${one.repository.key}",
        opens(!cloning, press),
        Modifier.semantics { onClick(if (already) "Open" else "Clone", null) },
        plain = true,
        detail = one.description.oneLine().ifBlank { null },
        detailLines = 2,
        aside =
            mark?.let {
                {
                    Text(
                        it,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            },
        trailing = { if (one.private) RowEnd(LineIcons.lockKeyhole, "Private") },
    )
}

/** The sign-in to GitHub where it helps, or why the repositories could not be read. */
@Composable
private fun NoList(
    machine: MachineSessions,
    refusal: SessionResult.Failure,
    computer: String,
    read: () -> Unit,
) {
    val signedOut = refusal.code == "forge_signed_out"
    val context = LocalContext.current
    Column(
        margin.fillMaxWidth().padding(vertical = 12.dp).testTag("no-repositories"),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(
            if (signedOut)
                "Sign in to GitHub to choose from your repositories. A public one can be cloned by its address without that."
            else refusal.message.marked(),
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        if (signedOut && !machine.gitHub.offered)
            Text("Run gh auth login in a terminal on ${computer.marked()}.")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (signedOut) GitHubSignInButton(machine.gitHub, "repositories-sign-in")
            if (refusal.code == "forge_unavailable")
                Action("How to install GitHub's tool", "repositories-tool") {
                    context.openPage(GITHUB_TOOL_PAGE)
                }
            Action("Check again", "repositories-again", onClick = read)
        }
    }
}

/** Where the clone goes, closed until a person wants to change it. */
@Composable
private fun Where(
    form: RepositoryForm,
    place: String?,
    folder: String?,
    serverChooses: Boolean,
) {
    val name = form.name.trim().ifEmpty { folder.orEmpty() }
    val goes =
        when {
            place == null -> "Loading…"
            name.isEmpty() -> place
            else -> entryPath(place, name)
        }
    SheetRow(
        "Where",
        "repository-where",
        opens { form.showsWhere = !form.showsWhere },
        plain = true,
        aside = {
            Text(
                goes.marked(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        },
        trailing = {
            if (form.showsWhere) RowEnd(LineIcons.chevronDown, "Expanded")
            else RowEnd(description = "Collapsed")
        },
    )
    if (!form.showsWhere) return
    Column(margin.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        Text("In the folder", style = MaterialTheme.typography.labelLarge)
        Text((place ?: "Loading…").marked())
        Action(
            "Change…",
            "repository-place",
            Modifier.semantics { contentDescription = "Change the folder it goes in" },
            onClick = form::choosePlace,
        )
        form.problem(RepositoryForm.Part.PLACE)?.let { MessageLine(it.marked()) }
        val wrong = form.problem(RepositoryForm.Part.NAME)
        CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
            OutlinedTextField(
                form.name,
                form::rename,
                Modifier.fillMaxWidth().testTag("repository-folder"),
                label = { Text("Folder name") },
                supportingText = {
                    Text(
                        if (serverChooses)
                            "Leave it empty to use the repository's name. If that is taken, a number is added."
                        else "Leave it empty to use the repository's name."
                    )
                },
                isError = wrong != null,
                singleLine = true,
            )
        }
        wrong?.let { MessageLine(it.marked()) }
    }
}

@Composable
private fun Following(
    machine: MachineSessions,
    form: RepositoryForm,
    clone: Clone?,
    connection: Connected,
    others: List<Machine>,
) {
    val state = clone?.state
    LaunchedEffect(state) { if (state == CloneState.Cancelled) form.follow(null) }
    val lost = form.following?.let(machine.clones::lost) == true
    Column(
        margin.fillMaxWidth().padding(vertical = 12.dp).testTag("following-clone"),
        Arrangement.spacedBy(12.dp),
    ) {
        if (clone == null)
            Text(
                if (lost) UNKNOWN_CLONE else "Starting the clone…",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        else
            CloneItem(machine, clone, connection, begun = form::follow) {
                Action("Back", "clone-back") {
                    machine.clones.dismiss(clone.id)
                    form.follow(null)
                }
            }
        if (clone != null) {
            val waiting by machine.bringing.list.all.collectAsState()
            for (other in others) key(other.entry.id) {
                val entry = waiting.find {
                    it.machine == other.entry.id && it.isBroughtBy(clone)
                }
                val sessions = other.sessions
                if (entry != null && sessions != null)
                    Column {
                        Text(other.name, style = MaterialTheme.typography.titleSmall)
                        BringingState(sessions, entry, other.state() is Connected)
                    }
            }
        }
        if (lost) Action("Back", "clone-back") { form.follow(null) }
        else if (state !is CloneState.Failed)
            Text(
                "You can leave this page. The clone goes on, and the project is chosen for a new session when it is done.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
    }
}

/** Chooses the folder on the computer that a clone goes into. */
@Composable
private fun PlaceChoice(
    view: FolderBrowser,
    connection: Connected,
    directory: DirectorySnapshot,
    leave: (String?) -> Unit,
) {
    val listing = view.listing(connection, directory)
    Sheet("Where", { leave(null) }, tall = true) {
        Column(margin.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
            Text(
                listing?.path.orEmpty().marked(),
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.titleMedium,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action(
                    "Use this folder",
                    "place-use",
                    enabled = listing != null,
                    look = Look.FILLED,
                ) {
                    leave(listing?.path)
                }
                Action("Up", "place-up", enabled = view.parent != null) {
                    view.parent?.let(view::navigate)
                }
                Action("Home", "place-home", enabled = view.home != null) {
                    view.home?.let(view::navigate)
                }
            }
            if (view.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            view.error?.let { FailureLine(it.marked(), "place-retry", view::retry) }
        }
        LazyColumn(Modifier.weight(1f).testTag("place-folders")) {
            if (listing?.entries?.isEmpty() == true)
                item {
                    Text(
                        "No folders here. Hidden folders are not shown.",
                        Modifier.rowRoom().padding(vertical = 12.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            itemsIndexed(listing?.entries.orEmpty()) { index, entry ->
                val path = entryPath(listing?.path.orEmpty(), entry.name)
                SheetRow(
                    entry.name,
                    "place-$index",
                    opens(entry.readable && validClientPath(path)) { view.navigate(path) },
                    plain = true,
                    detail = if (entry.readable) null else "No access",
                    icon = { RowEnd(LineIcons.folder) },
                )
            }
        }
    }
}
