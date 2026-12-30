package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionLibrary
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

internal val plusSize = 56.dp
internal val plusMargin = 16.dp

/** Draws this over the end of what stands above it and takes no room itself. */
private fun Modifier.overWhatIsAbove() = layout { measurable, constraints ->
    val placed = measurable.measure(constraints.copy(minHeight = 0))
    layout(placed.width, 0) { placed.place(0, -placed.height) }
}

/** Says each change in the page that is on the screen when it comes. */
@Composable
internal fun AddingAnnouncement(adding: LibraryAdding) {
    var words by remember(adding) { mutableStateOf("") }
    LaunchedEffect(adding, adding.said) {
        if (adding.said.isEmpty()) return@LaunchedEffect
        words = revealHidden(adding.said).text
        adding.spoken()
    }
    Box(
        Modifier.semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = words
        }
    )
}

/** The round button that adds to the open folder, with the dialogs that belong to it. */
@Composable
internal fun LibraryPlus(tab: LibraryTab, folders: (() -> Unit)?) {
    val host = tab.host
    val desk = host.desk
    val adding = desk.adding
    DisposableEffect(desk) { onDispose(desk.shows()) }
    AddingAnnouncement(adding)
    BackHandler(tab.trail.deep && tab.trail.search == null, tab.trail::back)
    if (tab.archived) return
    var naming by rememberSaveable { mutableStateOf<String?>(null) }
    Box(
        Modifier.overWhatIsAbove().fillMaxWidth().keepsLinesAbove().padding(plusMargin),
        Alignment.CenterEnd,
    ) {
        PlusButton(host, tab.trail.folder, folders) { naming = tab.trail.folder }
    }
    naming?.let { NewFolder(desk, it) { naming = null } }
    adding.question?.let { question ->
        val choice = question.choice
        val one = question.all == 1
        val name = nameOf(choice.taken.first())
        ReplaceQuestion(
            if (one) "“$name” is already here. Replace it?"
            else "${choice.taken.size} of ${question.all} files are already here.",
            if (one) "The old one can be brought back." else "The old ones can be brought back.",
            "Leave them out".takeIf { question.others },
            adding::cancelQuestion,
            adding::answer,
        )
    }
}

@Composable
private fun PlusButton(
    host: LibraryHost,
    folder: String,
    folders: (() -> Unit)?,
    newFolder: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val floating = LocalFloatingPlace.current
    fun say(words: String) {
        scope.launch { floating?.announcements?.showSnackbar(words) }
    }
    var open by rememberSaveable { mutableStateOf(false) }
    val pickers = rememberFilePickers(folder, host.desk.adding::choose)
    Box {
        FloatingAction(
            "Add to the files",
            "files-add",
            LineIcons.plus,
            host.connected,
            round = true,
            refused = { say(NEEDS_CONNECTION) },
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            MenuItem("Photos", LineIcons.image, "add-photos") {
                open = false
                pickers.photos()
            }
            MenuItem("Files", LineIcons.file, "add-files") {
                open = false
                pickers.files()
            }
            MenuItem("Whole folder", LineIcons.folder, "add-folder") {
                open = false
                pickers.folder()
            }
            MenuItem("New folder", LineIcons.folderPlus, "new-folder") {
                open = false
                newFolder()
            }
            if (folders != null)
                MenuItem("Folders on the computer", LineIcons.pencil, "computer-folders") {
                    open = false
                    folders()
                }
        }
    }
}

@Composable
private fun NewFolder(desk: LibraryDesk, folder: String, close: () -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    val shelf = desk.shelf ?: return
    val problem = folderNameProblem(name, folder, shelf) ?: failure
    val able = name.isNotBlank() && problem == null && !busy
    fun create() {
        if (!able) return
        busy = true
        scope.launch {
            val path = within(folder, name.trim())
            when (val result = desk.act(MissionLibrary.makeFolder(desk.id, path))) {
                is SessionResult.Success -> close()
                is SessionResult.Failure -> failure = result.message
            }
            busy = false
        }
    }
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("new-folder-dialog"),
        title = { Text("New folder") },
        text = {
            LaunchedEffect(Unit) { focus.requestFocus() }
            OutlinedTextField(
                name,
                {
                    name = it
                    failure = null
                },
                Modifier.fillMaxWidth().focusRequester(focus).testTag("new-folder-name"),
                label = { Text("Name") },
                supportingText = problem?.let { { Text(it) } },
                isError = problem != null,
                singleLine = true,
                keyboardOptions =
                    KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = ImeAction.Done,
                    ),
                keyboardActions = KeyboardActions { create() },
            )
        },
        confirmButton = {
            Action("Create", "new-folder-create", enabled = able, look = Look.FILLED) { create() }
        },
        dismissButton = { Action("Cancel", "new-folder-cancel", onClick = close) },
    )
}

/** Asks what to do with chosen files whose paths are taken. [others] leaves only those out. */
@Composable
internal fun ReplaceQuestion(
    title: String,
    detail: String,
    others: String?,
    cancel: () -> Unit,
    answer: (replace: Boolean) -> Unit,
) =
    AlertDialog(
        onDismissRequest = cancel,
        modifier = Modifier.testTag("replace-question"),
        title = { FileWords(title, MaterialTheme.typography.titleLarge, lines = 4) },
        text = { FileWords(detail, MaterialTheme.typography.bodyMedium, lines = 4) },
        confirmButton = {
            Action("Replace", "replace-all", look = Look.FILLED) { answer(true) }
        },
        dismissButton = {
            if (others != null) Action(others, "replace-none") { answer(false) }
            Action("Cancel", "replace-cancel", onClick = cancel)
        },
    )
