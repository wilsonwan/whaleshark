package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.protocol.RepositoryAddress
import io.github.wilsonwan.whaleshark.protocol.gitHubAddress
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.gitHubMark

private const val LEAVES_CLONE =
    "You can close this. The clone goes on, and you find the folder under “A folder on the computer” when it is done."

/** What can be added to a project. */
private enum class ContextKind(
    val label: String,
    val tag: String,
    /** Where a folder of the computer comes from, or null for files of the phone. */
    val step: ContextStep? = null,
    /** The button of the question that comes first. */
    val agrees: String = "",
) {
    FOLDER(
        "A folder on the computer",
        "project-add-folder",
        ContextStep.FOLDERS,
        "Choose a folder",
    ),
    REPOSITORY(
        "A repository on GitHub",
        "project-add-repository",
        ContextStep.REPOSITORIES,
        "Choose a repository",
    ),
    PHOTOS("Photos on this phone", "project-add-photos"),
    FILES("Files on this phone", "project-add-files"),
    COPY("A folder on this phone", "project-add-copy");

    val icon: ImageVector
        get() =
            when (this) {
                FOLDER -> LineIcons.folder
                REPOSITORY -> gitHubMark.image
                PHOTOS -> LineIcons.image
                FILES -> LineIcons.file
                COPY -> LineIcons.folderInput
            }
}

/**
 * The [folders] and the files of the project, and the way to add more. [refused] is new each time
 * the project was not made because of its files.
 */
@Composable
internal fun MissionContext(
    source: HomeSource,
    sessions: MachineSessions,
    draft: MissionDraft,
    projects: List<ProjectChoice>,
    folders: List<String>,
    enabled: Boolean,
    refused: MissionProblem? = null,
) {
    val shown by rememberUpdatedState(folders)
    val add = { folder: String -> draft.add(folder, shown) }
    fun go(step: ContextStep) = draft.go(step, sessions, add)
    fun close() = draft.close(sessions)
    RetainedEffect(draft, sessions) { onRetire { close() } }
    val plus = remember { FocusRequester() }
    fun toPlus() {
        draft.writes = null
        plus.requestFocus()
    }
    fun leaveMenu() {
        draft.step = null
        toPlus()
    }
    ContextRows(folders, draft.files, enabled, ::toPlus) { id ->
        val name = projects.find { it.id == id }?.name?.oneLine() ?: "Unknown folder"
        Row(
            missionSide.fillMaxWidth().heightIn(min = 56.dp).testTag("project-folder-$id"),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            ProjectMark(sessions, id, name)
            Text(name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            IconAction(LineIcons.x, "Take out $name", "project-folder-out-$id", enabled = enabled) {
                draft.takeOut(id, folders)
                toPlus()
            }
        }
    }
    val takesFiles = sessions.missions.keepsFiles && draft.before == null
    if (draft.before == null) {
        FileProblems(draft.files, takesFiles, refused)
        FilesInFormQuestion(draft.files)
    }
    val pickers = rememberFilePickers("") { draft.files.choose(sessions.scope, it) }
    val roomForFolders = folders.size < MissionLimits.FOLDERS
    Box(Modifier.focusRequester(plus).focusProperties { canFocus = enabled }) {
        NavRow("Add context", "project-context", LineIcons.plus, enabled = enabled) {
            draft.step = ContextStep.MENU
        }
        RoundMenu(enabled && draft.step == ContextStep.MENU, ::leaveMenu) {
            val first = remember { FocusRequester() }
            LaunchedEffect(first) { first.requestFocus() }
            Column(Modifier.focusRequester(first)) {
                for (kind in ContextKind.entries) {
                    val step = kind.step
                    if (step == null && !takesFiles) continue
                    val available =
                        if (step == null) !draft.files.looking
                        else
                            roomForFolders &&
                                (kind == ContextKind.FOLDER || source.connected != null)
                    MenuItem(kind.label, kind.icon, kind.tag, enabled = available) {
                        if (step != null) {
                            draft.after = step
                            if (draft.agreed) go(step) else draft.step = ContextStep.QUESTION
                        } else {
                            leaveMenu()
                            when (kind) {
                                ContextKind.PHOTOS -> pickers.photos()
                                ContextKind.FILES -> pickers.files()
                                else -> pickers.folder()
                            }
                        }
                    }
                }
            }
        }
    }
    FolderSteps(source, sessions, draft, projects.filter { it.id !in folders }, add)
}

private fun ContextPlace.go(step: ContextStep, sessions: MachineSessions, take: (String) -> Unit) {
    if (step == ContextStep.REPOSITORIES || step == ContextStep.FINDER) {
        val adders = sessions.projects
        adders.closeAdder()
        adders.add(opensSession = false, taken = take)
        if (adders.adder == null) return
    }
    this.step = step
}

private fun ContextPlace.close(sessions: MachineSessions) {
    val adders = sessions.projects
    if (adders.adder?.taken != null) adders.closeAdder()
    step = null
}

private val ContextStep.kind
    get() = ContextKind.entries.first { it.step == this }

@Composable
internal fun AddMissionFolder(
    source: HomeSource,
    settings: MissionSettings,
    others: List<ProjectChoice>,
    enabled: Boolean,
) {
    val sessions = settings.machine
    val place = settings.context
    fun take(folder: String) {
        place.step = null
        settings.addFolder(folder)
    }
    RetainedEffect(place, sessions) { onRetire { place.close(sessions) } }
    Box {
        NavRow("Add a folder", "project-context", LineIcons.folderPlus, enabled = enabled) {
            place.step = ContextStep.MENU
        }
        RoundMenu(enabled && place.step == ContextStep.MENU, { place.step = null }) {
            for (step in listOf(ContextStep.FOLDERS, ContextStep.REPOSITORIES)) {
                val kind = step.kind
                MenuItem(
                    kind.label,
                    kind.icon,
                    kind.tag,
                    enabled = kind == ContextKind.FOLDER || source.connected != null,
                ) {
                    place.after = step
                    if (place.agreed) place.go(step, sessions, ::take)
                    else place.step = ContextStep.QUESTION
                }
            }
        }
    }
    FolderSteps(source, sessions, place, others, ::take)
}

@Composable
private fun FolderSteps(
    source: HomeSource,
    sessions: MachineSessions,
    place: ContextPlace,
    others: List<ProjectChoice>,
    take: (String) -> Unit,
) {
    val adder = sessions.projects.adder?.takeIf { it.taken != null }
    fun close() = place.close(sessions)
    fun go(step: ContextStep) = place.go(step, sessions, take)
    when (place.step) {
        ContextStep.QUESTION ->
            FolderQuestion(source.name, place.after.kind.agrees, ::close) {
                place.agreed = true
                go(place.after)
            }
        ContextStep.FOLDERS ->
            KnownFolders(sessions, others, source, ::close, { go(ContextStep.FINDER) }, take)
        ContextStep.FINDER,
        ContextStep.REPOSITORIES ->
            if (adder != null) AdderSheet(adder, source, sessions, place.step, ::close)
            else LaunchedEffect(place.step) { place.step = null }
        else -> Unit
    }
}

/** Says what it means to give a project a folder, before one is chosen. Leaving is "Not now". */
@Composable
internal fun FolderQuestion(
    computer: String,
    agrees: String,
    leave: () -> Unit,
    go: () -> Unit,
) =
    Sheet("Let the project work in a folder?", leave) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp)
                .testTag("project-folder-question"),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Every thread of this project can read and change the files in it and run commands there, within the permissions of the project. That goes on while you are away."
            )
            Text(
                "It lasts until you take the folder out of the project or archive the project. The folder is on ${computer.marked()}."
            )
            Text(
                "A folder is a place to work in, not a wall. What else an agent can reach depends on the agent and its permissions."
            )
        }
        val focus = remember { FocusRequester() }
        LaunchedEffect(focus) { focus.requestFocus() }
        FlowRow(
            Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Action(
                "Not now",
                "project-folder-not-now",
                // Also while the person touches the screen, when a button takes no focus itself.
                Modifier.focusRequester(focus).focusProperties { canFocus = true },
                onClick = leave,
            )
            Action(agrees, "project-folder-agree", look = Look.FILLED, onClick = go)
        }
    }

@Composable
private fun KnownFolders(
    sessions: MachineSessions,
    projects: List<ProjectChoice>,
    source: HomeSource,
    close: () -> Unit,
    elsewhere: () -> Unit,
    take: (String) -> Unit,
) =
    Sheet("Choose a folder", close, tall = true) {
        val search = rememberTextFieldState()
        SheetSearch(search, "Search the folders", "project-folder-search")
        val words = search.text.toString().trim().split(' ').filter { it.isNotEmpty() }
        val found = projects.filter { one ->
            val path = one.id?.let(source.directory::project)?.path.orEmpty()
            words.all { one.name.contains(it, true) || path.contains(it, true) }
        }
        CompositionLocalProvider(LocalRowRoom provides roomUnderGroups) {
            LazyColumn(
                Modifier.weight(1f).fillMaxWidth().testTag("project-folders"),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                if (found.isEmpty())
                    item("none") {
                        FinderWords(
                            when {
                                words.isNotEmpty() -> "No folder has that name."
                                projects.isEmpty() -> "There is no other folder yet."
                                else -> ""
                            }
                        )
                    }
                items(found, { "folder ${it.id}" }) { one ->
                    val id = checkNotNull(one.id)
                    SheetRow(
                        one.name,
                        "project-in-$id",
                        opens(true) { take(id) },
                        plain = true,
                        detail = source.directory.project(id)?.path,
                        icon = { ProjectMark(sessions, id, one.name) },
                    )
                }
                item("elsewhere") {
                    SheetRow(
                        "Another folder on ${source.name.marked()}",
                        "project-folder-elsewhere",
                        opens(source.connected != null, elsewhere),
                        plain = true,
                        icon = { RowIcon(LineIcons.folderPlus) },
                    )
                }
            }
        }
    }

/** Finds a folder or a repository that the computer does not have yet. */
@Composable
private fun AdderSheet(
    adder: ProjectAdder,
    source: HomeSource,
    sessions: MachineSessions,
    step: ContextStep?,
    close: () -> Unit,
) {
    val directory = source.directory
    val trusting = adder.trusting?.let { id -> directory.project(id)?.let { id to it } }
    val withoutCommit = adder.withoutCommit?.noCommit
    val title =
        when {
            withoutCommit != null -> "No first commit yet"
            trusting != null -> "Trust this folder?"
            step == ContextStep.REPOSITORIES -> "Choose a repository"
            else -> "Add a folder"
        }
    Sheet(title, close, tall = true) {
        BackHandler(adder.looksElsewhere && trusting == null) { adder.goesBack() }
        val connection = source.connected
        if (connection == null) Box(missionSide) { ConnectionStatus(source.state) }
        when {
            withoutCommit != null ->
                FirstCommitStep(
                    withoutCommit,
                    source.name,
                    connection != null && !sessions.projects.adding,
                ) {
                    connection?.let(sessions.projects::goOn)
                }
            trusting != null ->
                TrustStep(sessions.projects, trusting.first, trusting.second, connection != null)
            step == ContextStep.REPOSITORIES ->
                Repositories(adder, sessions, source.name, connection, directory)
            adder.looksElsewhere -> FolderScreen(adder.folders, sessions, connection, directory)
            else -> FindProject(adder, sessions, source.name, connection, directory, emptyList())
        }
    }
}

@Composable
private fun ColumnScope.Repositories(
    adder: ProjectAdder,
    machine: MachineSessions,
    computer: String,
    connection: Connected?,
    directory: DirectorySnapshot,
) {
    val finder = adder.finder
    if (connection != null && (finder.starting || finder.following != null))
        return FollowedClone(machine, finder, connection, emptyList(), LEAVES_CLONE)
    val list = finder.list
    val text = finder.typed
    val typed = remember(text) { Typed(text) }
    val words = typed.words
    if (connection != null)
        Asking(machine, finder, connection, directory, typed, repositories = true)
    val lists = connection?.lists == true
    Row(Modifier.padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) {
            CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                SheetSearch(finder.text, "A repository, or owner/name on GitHub", "find-repository")
            }
        }
        IconAction(
            LineIcons.refreshCw,
            "Refresh",
            "repositories-refresh",
            enabled = lists && !list.loading,
        ) {
            if (connection != null) list.read(connection, refresh = true)
        }
    }
    val offered = typed.offered
    val shown =
        if (text.isNotEmpty() && words.isEmpty()) emptyList()
        else
            list.matching(words).repositories.filter {
                it.repository.key != offered?.gitHub?.key
            }
    val running = machine.clones.running
    fun state(address: RepositoryAddress.Found) =
        when {
            address.gitHub?.let { list.projectOf(it, directory) } != null -> ALREADY
            address.label.lowercase() in running -> CLONING
            else -> null
        }
    fun choose(address: RepositoryAddress.Found) {
        val project = address.gitHub?.let { list.projectOf(it, directory) }
        if (project != null) machine.projects.goTo(project)
        else if (connection != null)
            finder.clone(connection, address, adder.folders.home, emptyList())
    }
    val problem = finder.problem(text) ?: typed.problem ?: list.problem
    val searching = lists && (list.loading || list.asks(words))
    if (problem != null) Box(Modifier.padding(horizontal = 16.dp)) { MessageLine(problem.marked()) }
    if (searching && list.problem == null)
        LinearProgressIndicator(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("repositories-loading")
        )
    CompositionLocalProvider(LocalRowRoom provides roomUnderGroups) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("repositories"),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            if (offered != null)
                item("offered") {
                    OfferedRow(
                        offered,
                        offered.gitHub?.let(finder::lookup),
                        PROJECT_PLACES in connection?.features.orEmpty(),
                        computer,
                        state(offered),
                        connection != null,
                    ) {
                        choose(offered)
                    }
                }
            items(shown, { "own ${it.repository.key}" }) { one ->
                val address = gitHubAddress(one.repository)
                RepositoryRow(address, one, one.description, state(address), connection != null) {
                    choose(address)
                }
            }
            val refusal = list.refusal
            when {
                connection == null -> Unit
                !lists ->
                    if (offered == null) item("typed") { FinderWords("Type the address of one.") }
                refusal != null ->
                    item("sign-in") {
                        NoList(machine, refusal, computer) { list.read(connection, refresh = true) }
                    }
                searching || problem != null -> Unit
                shown.isEmpty() && offered == null ->
                    item("none") {
                        FinderWords(
                            if (text.isEmpty()) "There is no repository in this account."
                            else "No repository of yours has that name."
                        )
                    }
                text.isEmpty() && list.more ->
                    item("more") {
                        LaunchedEffect(shown.size) { list.readMore() }
                        FinderWords("Loading more…")
                    }
            }
            if (list.problem != null && text.isEmpty() && list.more)
                item("again") {
                    Action("Show more", "repositories-more", Modifier.padding(16.dp)) {
                        list.readMore()
                    }
                }
        }
    }
}
