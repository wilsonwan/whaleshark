package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits

/** What the person is asked before something is done to the projects with these keys. */
@Stable
internal class MissionQuestion(
    val choice: MissionChoice,
    val keys: List<String>,
    /** The value that the person sees at first, where there is one to change. */
    val before: String = "",
    text: TextFieldValue = TextFieldValue(before, TextRange(0, before.length)),
) {
    var text by mutableStateOf(text)

    companion object {
        val saver: Saver<MissionQuestion?, Any> =
            listSaver(
                save = { question ->
                    if (question == null) emptyList()
                    else
                        listOf(question.choice.name, question.before, question.text.text) +
                            question.keys
                },
                restore = { saved ->
                    val text = saved[2]
                    MissionQuestion(
                        MissionChoice.valueOf(saved[0]),
                        saved.drop(3),
                        saved[1],
                        TextFieldValue(text, TextRange(text.length)),
                    )
                },
            )
    }
}

/** What to ask before this is done to [rows], or null when it is done at once. */
internal fun MissionChoice.question(rows: List<MissionRow>) =
    when (this) {
        MissionChoice.RENAME -> MissionQuestion(this, rows.map { it.key }, rows.single().title)
        MissionChoice.ICON,
        MissionChoice.NOTICES,
        MissionChoice.RESTART,
        MissionChoice.ARCHIVE -> MissionQuestion(this, rows.map { it.key })
        else -> null
    }

/** Asks the [question] about [rows]. [close] is told whether something was done. */
@Composable
internal fun AskMissions(
    question: MissionQuestion,
    rows: List<MissionRow>,
    changes: (MissionRow) -> MissionChanges?,
    act: (MissionChoice, List<MissionRow>) -> Unit,
    close: (done: Boolean) -> Unit,
) {
    val row = rows.firstOrNull()
    if (row == null) {
        LaunchedEffect(question) { close(false) }
        return
    }
    when (question.choice) {
        MissionChoice.RENAME -> RenameDialog(question, row, changes(row), close)
        MissionChoice.ICON -> LookSheet(row, changes(row), close)
        MissionChoice.NOTICES ->
            NoticesSheet(row.notify, row.reachable, { close(false) }) { notices ->
                if (notices.wire != row.notify) changes(row)?.setNotices(row, notices)
                close(true)
            }
        MissionChoice.RESTART ->
            RestartQuestion(row.reachable, { close(false) }) {
                act(MissionChoice.RESTART, rows)
                close(true)
            }
        else ->
            Confirm(
                archiveQuestion(rows),
                "Archive",
                { close(false) },
                "Not connected".takeIf { rows.any { !it.reachable } },
            ) {
                act(MissionChoice.ARCHIVE, rows)
                close(true)
            }
    }
}

internal fun archiveQuestion(rows: List<MissionRow>): String {
    val one = rows.singleOrNull()
    val what =
        if (one == null) "${rows.size} projects" else "\u201c${revealHidden(one.name).text}\u201d"
    val their = if (one == null) "Their" else "Its"
    return "Archive $what? $their sessions stop and are archived too. An answer in progress is " +
        "cut off and does not go on by itself. $their automations do not run.\n\n" +
        "Nothing is deleted. You can bring ${if (one == null) "them" else "it"} back under " +
        "Projects, with the filter Archived."
}

@Composable
private fun RenameDialog(
    question: MissionQuestion,
    row: MissionRow,
    changes: MissionChanges?,
    close: (done: Boolean) -> Unit,
) {
    val saving = changes?.saving?.takeIf { it.id == row.id }
    val title = question.text.text.trim()
    val long = title.points() > MissionLimits.TITLE
    val able =
        row.reachable && saving?.busy != true && title.isNotEmpty() && title != row.title && !long
    fun leave(done: Boolean) {
        changes?.forgetSaving()
        close(done)
    }
    fun save() {
        if (able) changes?.rename(row, title)
    }
    LaunchedEffect(saving?.done) { if (saving?.done == true) leave(true) }
    val focus = remember { FocusRequester() }
    val changed = row.title != question.before && row.title != title
    val problem =
        when {
            long -> "Take at most ${MissionLimits.TITLE} characters."
            !row.reachable -> "Not connected"
            saving?.conflict == true -> "The name was changed in the meantime.".takeIf { !changed }
            else -> saving?.problem
        }
    CoverConversation()
    AlertDialog(
        onDismissRequest = { leave(false) },
        title = { Text("Rename the project") },
        text = {
            LaunchedEffect(Unit) { focus.requestFocus() }
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(
                    question.text,
                    { question.text = it.copy(it.text.oneLine()) },
                    Modifier.fillMaxWidth()
                        .focusRequester(focus)
                        .testTag("rename-project")
                        .semantics { contentDescription = "Name" },
                    isError = long,
                    keyboardOptions =
                        KeyboardOptions(
                            KeyboardCapitalization.Sentences,
                            imeAction = ImeAction.Done,
                        ),
                    keyboardActions = KeyboardActions { save() },
                    singleLine = true,
                )
                if (changed)
                    MessageLine(
                        "It is now called \u201c${revealHidden(row.name).text}\u201d.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                if (problem != null) MessageLine(problem)
            }
        },
        confirmButton = {
            Action("Save", "rename-save", enabled = able, look = Look.FILLED, onClick = ::save)
        },
        dismissButton = { Action("Cancel", "cancel") { leave(false) } },
    )
}

@Composable
private fun LookSheet(
    row: MissionRow,
    changes: MissionChanges?,
    close: (done: Boolean) -> Unit,
) {
    if (changes != null) DisposableEffect(changes, row.id) { onDispose(changes.showLook(row.id)) }
    val problem = changes?.lookProblems?.get(row.id)
    // What was pressed last, until the server says the same or refuses it.
    var pressed by remember { mutableStateOf(LookChange()) }
    val saved = row.color?.wire.orEmpty()
    LaunchedEffect(pressed, row.icon, saved) {
        pressed =
            LookChange(
                pressed.icon?.takeIf { it != row.icon },
                pressed.color?.takeIf { it != saved },
            )
    }
    LaunchedEffect(problem) {
        val refused = problem?.change ?: return@LaunchedEffect
        pressed =
            LookChange(
                pressed.icon.takeIf { refused.icon == null },
                pressed.color.takeIf { refused.color == null },
            )
    }
    val icon = pressed.icon ?: row.icon
    val color = pressed.color ?: saved
    MissionLook(
        MissionLooks(icon, MissionColor.entries.find { it.wire == color }),
        row.colors,
        if (row.reachable) problem?.text else "Not connected",
        row.reachable,
        { change ->
            val next =
                LookChange(
                    change.icon?.takeIf { it != icon },
                    change.color?.takeIf { it != color },
                )
            if (row.reachable && next != LookChange()) {
                pressed = LookChange(next.icon ?: pressed.icon, next.color ?: pressed.color)
                changes?.setLook(row, next)
            }
        },
    ) {
        close(true)
    }
}

/** What can be done to one project from its own pages. */
internal class OwnChoices(
    private val row: MissionRow,
    /** Null when the server cannot restart a coordinator. */
    val restart: MenuEntry?,
    private val choose: (MissionChoice) -> Unit,
) {
    /**
     * The choices that are not about its chat being read, which it is there, and have no other
     * place in the menu.
     */
    val entries
        get() =
            listOf(row)
                .choices()
                .minus(
                    setOf(
                        MissionChoice.READ,
                        MissionChoice.UNREAD,
                        MissionChoice.NOTICES,
                        MissionChoice.ARCHIVE,
                    )
                )
                .map { entry(it) }

    val settings
        get() = entry(MissionChoice.SETTINGS)

    val waiting
        get() =
            listOfNotNull(
                settings,
                if (!row.archived && row.notify != null) entry(MissionChoice.NOTICES) else null,
                if (!row.archived && row.canPause)
                    entry(if (row.paused) MissionChoice.RESUME else MissionChoice.PAUSE)
                else null,
                archive,
            )

    /** Archives the project after a question, or brings it back without one. */
    val archive
        get() =
            entry(
                if (row.archived) MissionChoice.BRING_BACK else MissionChoice.ARCHIVE,
                "project-archive",
            )

    private fun entry(choice: MissionChoice, tag: String = "project-${choice.name.lowercase()}") =
        choice.entry(listOf(row), tag) { choose(choice) }
}

/** The choices for an open project, with the questions that belong to them. */
@Composable
internal fun ownChoices(source: HomeSource, id: String, mission: EntityData.Mission): OwnChoices {
    var question by
        rememberSaveable(stateSaver = MissionQuestion.saver) {
            mutableStateOf<MissionQuestion?>(null)
        }
    val row = remember(source, id, mission) { source.missionRow(id, mission, several = false) }
    val changes = source.sessions?.missions?.changes
    val settings = LocalSettingsPlace.current
    val pause = source.sessions?.missions?.pauses?.of(id)
    question?.let { asked ->
        AskMissions(
            asked,
            listOf(row).filter { !it.archived },
            { changes },
            { choice, rows -> changes?.act(choice, rows) },
        ) {
            question = null
        }
    }
    val restart =
        restartEntry(source, id, mission) { question = MissionChoice.RESTART.question(listOf(row)) }
    return OwnChoices(row, restart) { choice ->
        question = choice.question(listOf(row))
        when {
            question != null -> Unit
            choice == MissionChoice.SETTINGS -> settings?.openSettings(source.id, id)
            choice == MissionChoice.PAUSE -> pause?.set(true)
            choice == MissionChoice.RESUME -> pause?.set(false)
            else -> changes?.act(choice, listOf(row))
        }
    }
}
