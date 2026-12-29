package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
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
import androidx.compose.ui.platform.LocalContext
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

/** How many times the files that a project can have are looked at in a chosen folder. */
private const val FOLDER_TIMES = 2

/** Draws this over the end of what stands above it and takes no room itself. */
private fun Modifier.overWhatIsAbove() = layout { measurable, constraints ->
    val placed = measurable.measure(constraints.copy(minHeight = 0))
    layout(placed.width, 0) { placed.place(0, -placed.height) }
}

/** The round button that adds to the open folder, with the dialogs that belong to it. */
@Composable
internal fun LibraryPlus(tab: LibraryTab, folders: (() -> Unit)?) {
    val host = tab.host
    val desk = host.desk
    val adding = desk.adding
    Box(
        Modifier.semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = adding.said
        }
    )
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
    adding.question?.let { ReplaceQuestion(adding, it) }
}

@Composable
private fun PlusButton(
    host: LibraryHost,
    folder: String,
    folders: (() -> Unit)?,
    newFolder: () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val adding = host.desk.adding
    val scope = rememberCoroutineScope()
    val floating = LocalFloatingPlace.current
    fun say(words: String) {
        scope.launch { floating?.announcements?.showSnackbar(words) }
    }
    var open by rememberSaveable { mutableStateOf(false) }
    var into by rememberSaveable { mutableStateOf("") }
    fun files(uris: List<Uri>) {
        val target = into
        if (uris.isNotEmpty()) adding.choose { readFiles(context, uris, target) }
    }
    val photos = rememberLauncherForActivityResult(PickMultipleVisualMedia(), ::files)
    val documents = rememberLauncherForActivityResult(OpenMultipleDocuments(), ::files)
    val tree =
        rememberLauncherForActivityResult(OpenDocumentTree()) { uri ->
            val target = into
            if (uri != null)
                adding.choose { limits ->
                    readFolder(context, uri, target, limits.files * FOLDER_TIMES)
                }
        }
    fun pick(launch: () -> Unit) {
        open = false
        into = folder
        try {
            launch()
        } catch (_: ActivityNotFoundException) {
            say("This phone has no app to choose files with.")
        }
    }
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
                pick { photos.launch(PickVisualMediaRequest(PickVisualMedia.ImageAndVideo)) }
            }
            MenuItem("Files", LineIcons.file, "add-files") {
                pick { documents.launch(arrayOf("*/*")) }
            }
            MenuItem("Whole folder", LineIcons.folder, "add-folder") {
                pick { tree.launch(null) }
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

@Composable
private fun ReplaceQuestion(adding: LibraryAdding, question: AddingQuestion) {
    val choice = question.choice
    val name = nameOf(choice.taken.first())
    AlertDialog(
        onDismissRequest = adding::cancelQuestion,
        modifier = Modifier.testTag("replace-question"),
        title = {
            FileWords(
                if (question.all == 1) "“$name” is already here. Replace it?"
                else "${choice.taken.size} of ${question.all} files are already here.",
                MaterialTheme.typography.titleLarge,
                lines = 4,
            )
        },
        text = {
            Text(
                if (question.all == 1) "The old one can be brought back."
                else "The old ones can be brought back."
            )
        },
        confirmButton = {
            Action("Replace", "replace-all", look = Look.FILLED) { adding.answer(replace = true) }
        },
        dismissButton = {
            if (question.all > choice.taken.size)
                Action("Leave them out", "replace-none") { adding.answer(replace = false) }
            Action("Cancel", "replace-cancel", onClick = adding::cancelQuestion)
        },
    )
}
