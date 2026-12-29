package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.gitHubMark
import kotlinx.coroutines.delay

private const val SEARCH_DELAY_MS = 300L
private const val LOOKUP_DELAY_MS = 400L
private const val SHOWN_AT_FIRST = 5
private const val MOST_MATCHES = 20

/** Lines the rows up with the titles of their groups. */
internal val roomUnderGroups =
    RowRoom(PaddingValues(horizontal = 8.dp), PaddingValues(horizontal = 12.dp))
internal const val ALREADY = "Already added"
private val margin = Modifier.padding(horizontal = 16.dp)

/** What a typed text asks for. */
internal class Typed(val text: String) {
    val place = typedPlace(text)
    private val address = if (place != null || text.isEmpty()) null else repositoryAddress(text)
    val offered = address as? RepositoryAddress.Found
    val problem =
        "This GitHub address does not name a repository."
            .takeIf { address == RepositoryAddress.NoRepository }

    /** What to search names for, empty for a path or a whole address. */
    val words =
        when {
            place != null || problem != null -> ""
            offered != null && offered.label != text -> ""
            else -> text.take(MAX_REPOSITORY_QUERY)
        }
}

/** One field for a folder of the computer or a repository on GitHub, and what it finds. */
@Composable
internal fun FindProject(
    adder: ProjectAdder,
    machine: MachineSessions,
    computer: String,
    connection: Connected?,
    directory: DirectorySnapshot,
    others: List<Machine>,
) {
    val finder = adder.finder
    if (connection != null && (finder.starting || finder.following != null))
        return FollowedClone(machine, finder, connection, others)
    val text = finder.typed
    val typed = remember(text) { Typed(text) }
    val words = typed.words
    val features = connection?.features.orEmpty()
    val newFolder = folderName(words).takeIf { typed.offered == null && NEW_FOLDER in features }
    if (connection != null) Asking(machine, finder, connection, directory, typed)
    if (connection != null && newFolder != null && NEW_FOLDER_COMMIT in features)
        AskingFreeName(finder, connection, newFolder, !machine.projects.adding)
    val list = finder.list
    val projects = machine.projects
    val enabled = connection != null && !projects.adding
    val alsoOn = others.alsoOn(machine.bringing.list)
    val lists = connection?.lists == true
    val places = finder.places
    val usual = finder.usual
    val known = remember(places, directory) { places.folders(directory) }
    val all = remember(known) { known.before + known.inUsual }
    val matches = remember(all, words) { all.matches(words) }
    val ranks = directory.pinRanks(connection)
    fun archived(repository: RepositoryName) =
        adder.opensSession &&
            list.projectOf(repository, directory)?.let { directory.project(it)?.archived } == true
    val added =
        remember(directory, ranks, places, words, adder) {
            if (words.isEmpty()) emptyList()
            else
                directory
                    .projects()
                    .filterNot { adder.opensSession && it.data.archived }
                    .filter { adder.taken == null || !it.data.withoutFolder }
                    .map {
                        foundFolder(it.data.path, places?.home)
                            .copy(name = it.data.name, pinRank = ranks[it.id] ?: Int.MAX_VALUE)
                    }
                    .matching(words)
                    .sortedBy { it.pinRank }
                    .take(MOST_MATCHES)
        }
    val listing = typed.place?.let(finder::listing)?.second
    val inFolder =
        remember(listing, typed, directory, adder) {
            (listing as? SessionResult.Success)
                ?.value
                ?.let { typed.place.foldersIn(it) }
                .orEmpty()
                .filterNot { (one, _) ->
                    adder.opensSession &&
                        directory.projectAt(one.path)?.let { directory.project(it)?.archived } ==
                            true
                }
                .take(MOST_MATCHES)
        }
    val offered = typed.offered?.takeUnless { it.gitHub?.let(::archived) == true }
    val shown = if (words.isEmpty()) null else list.matching(words)
    val own =
        shown?.repositories.orEmpty().filter {
            it.repository.key != offered?.gitHub?.key && !archived(it.repository)
        }
    val folder = newFolder?.let { name ->
        finder.freeName(name) ?: name.takeIf { matches.none { it.name == name } }
    }
    val running = machine.clones.running
    val searching = words.isNotEmpty() && lists && (list.loading || list.asks(words))
    val found = matches.size + added.size + inFolder.size + own.size > 0 || offered != null
    val problem =
        finder.problem(text)
            ?: typed.problem
            ?: (listing as? SessionResult.Failure)?.message
            ?: list.problem.takeIf { words.isNotEmpty() }
            ?: finder.placesProblem.takeIf { connection != null && text.isEmpty() }
    val status =
        when {
            text.isEmpty() ->
                "Looking for folders…"
                    .takeIf {
                        PROJECT_PLACES in features &&
                            places?.complete != true &&
                            finder.placesProblem == null
                    }
            typed.place != null && listing == null -> "Looking…"
            searching && list.problem == null -> "Searching…"
            found || problem != null -> null
            typed.place != null -> "There is no such folder."
            else -> "No folder or repository of yours has that name."
        }

    val take = { path: String ->
        if (connection != null) projects.addFound(connection, path, alsoOn)
    }
    val clone = { address: RepositoryAddress.Found ->
        val project = address.gitHub?.let { list.projectOf(it, directory) }
        if (project != null) projects.goTo(project)
        else if (connection != null) finder.clone(connection, address, adder.folders.home, alsoOn)
    }
    fun state(address: RepositoryAddress.Found) =
        when {
            address.gitHub?.let { list.projectOf(it, directory) } != null -> ALREADY
            address.label.lowercase() in running -> CLONING
            else -> null
        }

    CompositionLocalProvider(LocalRowRoom provides roomUnderGroups) {
        LazyColumn(
            Modifier.fillMaxWidth().imePadding().testTag("find-project"),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            item("field") {
                CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                    SheetSearch(finder.text, "A folder, or owner/name on GitHub", "find")
                }
                if (problem != null)
                    Box(margin.padding(vertical = 4.dp)) { MessageLine(problem.marked()) }
                if (projects.adding)
                    LinearProgressIndicator(margin.fillMaxWidth().testTag("adding-project"))
                AlsoOn(others, machine.bringing.list, margin, enabled)
            }
            if (offered != null)
                item("offered") {
                    Group("Clone into ${(if (lists) usual else "~").marked()}")
                    OfferedRow(
                        offered,
                        offered.gitHub?.let(finder::lookup),
                        PROJECT_PLACES in features,
                        computer,
                        state(offered),
                        enabled,
                    ) {
                        clone(offered)
                    }
                }
            if (text.isEmpty()) {
                folders("Agents worked here before", known.before, enabled, take)
                folders(usual.marked(), known.inUsual, enabled, take)
            }
            if (matches.isNotEmpty() || added.isNotEmpty()) {
                item("folders") { Group("Folders") }
                items(matches, { "folder ${it.path}" }) { FolderRow(it, enabled) { take(it.path) } }
                items(added, { "project ${it.path}" }) { one ->
                    FolderRow(one, enabled, ALREADY) {
                        directory.projectAt(one.path)?.let(projects::goTo)
                    }
                }
            }
            items(inFolder, { "typed ${it.folder.path}" }) { (one, readable) ->
                val project = directory.projectAt(one.path)
                FolderRow(
                    one,
                    enabled && readable,
                    when {
                        project != null -> ALREADY
                        readable -> null
                        else -> "No access"
                    },
                ) {
                    if (project != null) projects.goTo(project) else take(one.path)
                }
            }
            if (own.isNotEmpty()) {
                item("own") { Group("Your repositories") }
                items(own, { "own ${it.repository.key}" }) { one ->
                    val address = gitHubAddress(one.repository)
                    RepositoryRow(address, one, one.description, state(address), enabled) {
                        clone(address)
                    }
                }
                if (shown?.complete == false && !searching)
                    item("more") { FinderWords("Not every match is shown. Type more of the name.") }
            }
            if (status != null) item("status") { FinderWords(status) }
            item("other ways") { Spacer(Modifier.height(12.dp)) }
            if (folder != null)
                item("make") {
                    SheetRow(
                        "Make a new folder ${folder.marked()}",
                        "make-folder",
                        opens(enabled) {
                            connection?.let { projects.create(it, checkNotNull(newFolder)) }
                        },
                        plain = true,
                        detail = entryPath(usual, folder),
                        icon = { RowIcon(LineIcons.folderPlus) },
                    )
                }
            item("elsewhere") {
                SheetRow(
                    "Look elsewhere on ${computer.marked()}",
                    "look-elsewhere",
                    opens(enabled) { adder.looksElsewhere = true },
                    plain = true,
                    icon = { RowIcon(LineIcons.house) },
                )
            }
            val refusal = list.refusal
            if (connection != null && words.isNotEmpty() && refusal != null)
                item("sign-in") {
                    NoList(machine, refusal, computer) {
                        list.read(connection, refresh = true)
                    }
                }
        }
    }
}

/**
 * Asks the computer for what the page shows, each thing once the typing has paused. The
 * [repositories] can be shown before anything is typed.
 */
@Composable
internal fun Asking(
    machine: MachineSessions,
    finder: ProjectFinder,
    connection: Connected,
    directory: DirectorySnapshot,
    typed: Typed,
    repositories: Boolean = false,
) {
    val list = finder.list
    val offersPlaces = PROJECT_PLACES in connection.features
    LaunchedEffect(connection) { if (offersPlaces) finder.readPlaces(connection) }
    AfterGitHubSignIn(machine.gitHub.succeeded) {
        finder.forgetFailedLookups()
        if (connection.lists) list.read(connection, refresh = true)
    }
    val place = typed.place
    LaunchedEffect(connection, place?.folder, place?.hidden) {
        if (place == null || finder.listing(place) != null) return@LaunchedEffect
        delay(SEARCH_DELAY_MS)
        finder.readFolder(connection, place)
    }
    if (connection.lists) {
        val projects = directory.projects().size
        val asksProjects = repositories || typed.text.isNotEmpty()
        LaunchedEffect(connection, asksProjects, projects) {
            if (asksProjects) list.readProjects(connection)
        }
        val words = typed.words
        val reads = repositories || words.isNotEmpty()
        LaunchedEffect(connection, reads) {
            if (reads) list.read(connection)
        }
        val asks = list.asks(words)
        LaunchedEffect(words, asks) {
            list.forgetProblem()
            if (!asks) return@LaunchedEffect
            delay(SEARCH_DELAY_MS)
            list.search(words)
        }
    }
    val repository = typed.offered?.gitHub
    val unknown = repository != null && finder.lookup(repository) == null
    LaunchedEffect(connection, repository?.key, unknown) {
        if (!offersPlaces || repository == null || !unknown) return@LaunchedEffect
        delay(LOOKUP_DELAY_MS)
        finder.look(connection, repository)
    }
}

/** Asks which name is free for a folder [typed] once the typing has paused, and while [asks]. */
@Composable
private fun AskingFreeName(
    finder: ProjectFinder,
    connection: Connected,
    typed: String,
    asks: Boolean,
) {
    val unknown = asks && !finder.askedFor(typed)
    LaunchedEffect(connection, typed, finder.usual, unknown) {
        if (!unknown) return@LaunchedEffect
        delay(LOOKUP_DELAY_MS)
        finder.askFreeName(connection, typed)
    }
}

private class KnownFolders(val before: List<FoundFolder>, val inUsual: List<FoundFolder>)

private fun ProjectPlaces?.folders(directory: DirectorySnapshot): KnownFolders {
    if (this == null) return KnownFolders(emptyList(), emptyList())
    val taken = directory.projects().mapTo(mutableSetOf()) { it.data.path }
    fun List<PlaceFolder>.free() = filter {
        it.path !in taken
    }
        .map { foundFolder(it.path, home, it.used) }
    return KnownFolders(before.free(), inUsual.free())
}

private fun List<FoundFolder>.matches(words: String) =
    if (words.isEmpty()) emptyList() else matching(words).take(MOST_MATCHES)

private data class ListedFolder(val folder: FoundFolder, val readable: Boolean)

/** The folders that the typed path may mean, the one it names exactly first. */
private fun TypedPlace.foldersIn(listing: FolderListing): List<ListedFolder> {
    if (start == null) {
        val itself = ListedFolder(foundFolder(listing.path, listing.home), true)
        return listOf(itself) + listing.entries.map { it.listedIn(listing) }
    }
    val (exact, longer) =
        listing.entries
            .filter { it.name.startsWith(start, ignoreCase = true) }
            .partition { it.name == start }
    return (exact + longer).map { it.listedIn(listing) }
}

private fun FolderEntry.listedIn(listing: FolderListing): ListedFolder {
    val path = entryPath(listing.path, name)
    return ListedFolder(foundFolder(path, listing.home), readable && validClientPath(path))
}

/** Folders under a title, the first few until the person asks for all. */
private fun LazyListScope.folders(
    title: String,
    folders: List<FoundFolder>,
    enabled: Boolean,
    take: (String) -> Unit,
) {
    if (folders.isEmpty()) return
    item(title) { Group(title) }
    item("$title first") {
        var all by remember { mutableStateOf(folders.size <= SHOWN_AT_FIRST) }
        for (folder in if (all) folders else folders.take(SHOWN_AT_FIRST)) key(folder.path) {
            FolderRow(folder, enabled) { take(folder.path) }
        }
        if (!all && folders.size > SHOWN_AT_FIRST)
            Action("Show all ${folders.size}", "show-all", margin, look = Look.TONAL) {
                all = true
            }
    }
}

@Composable
private fun FolderRow(
    folder: FoundFolder,
    enabled: Boolean,
    state: String? = null,
    take: () -> Unit,
) {
    val used = folder.used?.let { at -> remember(at) { daysAgo(at, System.currentTimeMillis()) } }
    SheetRow(
        folder.name,
        "found-${folder.path}",
        opens(enabled, take),
        plain = true,
        detail = listOfNotNull(folder.shown, used).joinToString(" · "),
        icon = { RowIcon(LineIcons.folder) },
        aside = state?.let { { Aside(it) } },
    )
}

/** A repository that was typed, which can be cloned whether or not GitHub shows it. */
@Composable
internal fun OfferedRow(
    address: RepositoryAddress.Found,
    lookup: Lookup?,
    looksUp: Boolean,
    computer: String,
    state: String?,
    enabled: Boolean,
    press: () -> Unit,
) {
    val found = (lookup as? Lookup.Found)?.repository
    val detail =
        when (lookup) {
            is Lookup.Found -> lookup.repository.description
            is Lookup.Failed ->
                if (lookup.missing)
                    "GitHub shows no such repository to ${computer.marked()}. You can still try to clone it."
                else "${lookup.message.marked()} You can still clone it."
            null -> if (looksUp && address.gitHub != null) "Looking it up…" else ""
        }
    RepositoryRow(address, found, detail, state, enabled, press)
}

@Composable
internal fun RepositoryRow(
    address: RepositoryAddress.Found,
    repository: ListedRepository?,
    detail: String,
    state: String?,
    enabled: Boolean,
    press: () -> Unit,
) {
    val access = repository?.let { if (it.private) "Private" else "Public" }
    val end = listOfNotNull(state, access).joinToString(" · ")
    SheetRow(
        repository?.repository?.toString() ?: address.label,
        "repository-${address.gitHub?.key ?: address.url}",
        opens(enabled && state != CLONING, press),
        Modifier.semantics { onClick(if (state == ALREADY) "Open" else "Clone", null) },
        plain = true,
        detail = detail.oneLine().ifBlank { null },
        detailLines = 3,
        icon = { RowIcon(if (address.gitHub == null) LineIcons.gitBranch else gitHubMark.image) },
        aside = if (end.isEmpty()) null else ({ Aside(end) }),
    )
}

internal const val CLONING = "Cloning…"

@Composable
internal fun RowIcon(icon: ImageVector) =
    Icon(icon, contentDescription = null, Modifier.size(20.dp))

@Composable
private fun Aside(text: String) =
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
internal fun FinderWords(text: String) =
    Text(
        text,
        Modifier.rowRoom().padding(vertical = 12.dp).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

/** The sign-in to GitHub where it helps, or why the repositories could not be read. */
@Composable
internal fun NoList(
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

/** The repositories that are being cloned now. */
internal val MachineClones.running
    get() =
        open.mapNotNullTo(mutableSetOf()) {
            (repositoryAddress(it.url) as? RepositoryAddress.Found)?.label?.lowercase()?.takeIf { _
                ->
                it.state is CloneState.Running
            }
        }
