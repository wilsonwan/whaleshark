package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Locale

private const val ELSEWHERE = "This was changed elsewhere"
private const val GONE = "This file is gone"
private const val GOAL_STAYS = "A goal that was given cannot be taken away."

private fun counted(number: Int) = String.format(Locale.US, "%,d", number)

internal class MissionPage(
    private val settings: MissionSettings,
    private val place: SettingsPlace,
    val key: String,
) {
    private val file
        get() = settings.desk.detail?.files?.find { it.name == key }

    val isFile
        get() = key != GOAL_PAGE && key != RULES_PAGE

    val title
        get() =
            when (key) {
                GOAL_PAGE -> "Goal"
                RULES_PAGE -> "Rules"
                else -> memoryName(key)
            }

    val limit
        get() =
            when (key) {
                GOAL_PAGE -> MissionLimits.GOAL
                RULES_PAGE -> MissionLimits.RULES
                MISSION_INDEX -> MissionLimits.INDEX
                else -> MissionLimits.FILE
            }

    /** Whether it was removed. The index of the memory is only empty then. */
    val gone
        get() = isFile && key != MISSION_INDEX && settings.desk.detail != null && file == null

    /** The text that the project has, or null until it was read and when it is [gone]. */
    val saved: String?
        get() {
            val mission = settings.mission ?: return null
            return when {
                key == GOAL_PAGE -> settings.goal.value(mission)
                key == RULES_PAGE -> settings.rules.value(mission)
                file != null -> settings.desk.text(key)?.text
                gone -> null
                else -> ""
            }
        }

    val stamp
        get() = file?.updatedAt.takeIf { isFile }

    val changedSinceOpening
        get() = place.openedAt == null || stamp != place.openedAt

    var readProblem by mutableStateOf<String?>(null)
        private set

    suspend fun read() {
        readProblem = null
        readProblem = settings.desk.readText(key)
    }

    fun retry() {
        settings.later { read() }
    }

    val typed
        get() = place.typed

    private var saving = false

    val text
        get() = typed?.text ?: saved

    val changed
        get() = typed?.let { it.text != saved } == true

    val elsewhere
        get() =
            changed &&
                saved?.let { it != typed?.original || isFile && stamp != typed?.since } == true

    /** How many characters are too many, or a negative number. */
    val over
        get() = text.orEmpty().points() - limit

    val problem
        get() =
            when {
                over > 0 -> "It is ${counted(over)} characters too long."
                key == GOAL_PAGE && !saved.isNullOrBlank() && typed?.text?.isBlank() == true ->
                    GOAL_STAYS
                else -> null
            }

    fun type(next: String) {
        val before = typed
        place.typed =
            when {
                before == null -> saved?.let { TypedText(next, it, stamp) }
                !saving && next == saved -> null
                else -> before.copy(text = next)
            }
    }

    fun discard() = typed.also { place.typed = null }

    fun restore(dropped: TypedText) {
        place.typed = dropped
    }

    /** What is typed counts as written over the present text. */
    fun overwrite() {
        val now = saved ?: return
        place.typed = typed?.copy(original = now, since = stamp)
    }

    fun writeAnew() {
        place.typed = typed?.copy(original = "", since = null)
    }

    /** Saves what is typed, and says why that is not possible. */
    suspend fun save(anew: Boolean = false): String? {
        val sent = typed ?: return null
        if (!changed || key == GOAL_PAGE && saved == "" && sent.text.isBlank()) {
            place.typed = null
            return null
        }
        problem?.let {
            return it
        }
        if (gone && !anew) return "$GONE."
        if (elsewhere) return "$ELSEWHERE."
        if (!settings.reachable) return "Not connected"
        if (settings.archived) return PROJECT_ARCHIVED_LINE
        if (!anew && saved == null) return readProblem ?: "Wait for the text to load."
        saving = true
        val result =
            try {
                when (key) {
                    GOAL_PAGE -> settings.goal.save(sent.original, sent.text.trim())
                    RULES_PAGE -> settings.rules.save(sent.original, sent.text)
                    else -> settings.write(key, sent.text, sent.since)
                }
            } finally {
                saving = false
            }
        if (result is SessionResult.Failure)
            return if (result.conflicts) "$ELSEWHERE." else result.missionMessage()
        if (isFile && saved == sent.text) place.openedAt = stamp
        val now = typed
        place.typed =
            if (now == null || now.text == sent.text) null
            else
                now.copy(
                    original = if (key == GOAL_PAGE) sent.text.trim() else sent.text,
                    since = stamp,
                )
        return null
    }

    /** Removes the file unless someone changed it since it was read. */
    suspend fun remove(): SessionResult<Unit> {
        val text = saved ?: return SessionResult.Failure("The file was not read yet.")
        if (changedSinceOpening) return SessionResult.Failure("This file changed.", "conflict")
        val result = settings.write(key, null, place.openedAt)
        if (result is SessionResult.Success) {
            settings.removedFiles[key] = text
            settings.fileProblems -= key
        }
        return result
    }
}

/** The page of one text, which can be changed at once. [save] stays on the page. */
@Composable
internal fun ColumnScope.MissionTextPage(
    page: MissionPage,
    able: Boolean,
    busy: Boolean,
    note: String?,
    toRules: () -> Unit,
    save: (anew: Boolean) -> Unit,
    typed: () -> Unit,
) {
    var dropped by
        rememberSaveable(page.key, stateSaver = typedSaver) { mutableStateOf<TypedText?>(null) }
    var showsOther by rememberSaveable(page.key) { mutableStateOf(false) }
    val text = page.text
    val over = page.over
    Column(
        Modifier.weight(1f)
            .fillMaxWidth()
            .testTag("text-page")
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Hint(page, toRules)
        if (note != null) MessageLine(note)
        if (note == NOT_REMOVED && page.changed)
            page.saved?.let { SelectionContainer { Revealed(it) } }
        if (page.elsewhere)
            Notice(ELSEWHERE, "changed-elsewhere") {
                Chip("Show it", "show-other") { showsOther = true }
                Chip(
                    "Save mine",
                    "save-mine",
                    enabled = able && !busy && page.problem == null,
                    filled = true,
                ) {
                    page.overwrite()
                    save(false)
                }
            }
        else if (page.gone)
            Notice(GONE, "file-gone") {
                val mine = page.typed?.text ?: return@Notice
                CopyChip(mine)
                Chip(
                    "Save as the file again",
                    "save-again",
                    enabled = able && !busy && over <= 0,
                    filled = true,
                ) {
                    page.writeAnew()
                    save(true)
                }
            }
        if (page.isFile && page.saved == null && !page.gone) {
            val reason = page.readProblem
            when {
                reason != null -> {
                    MessageLine(reason)
                    Action("Try again", "read-file-again", enabled = able, onClick = page::retry)
                }
                !able && text == null ->
                    QuietWords("This file has not been read on this phone yet.")
                else -> LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        }
        if (text == null) return@Column
        val field = remember(page) { TextFieldState(text) }
        fun edit(next: String) {
            if (next == page.text) return
            dropped = null
            typed()
            page.type(next)
        }
        LaunchedEffect(field, text) {
            val latest = page.text ?: return@LaunchedEffect
            if (field.text.toString() != latest) field.setTextAndPlaceCursorAtEnd(latest)
        }
        LaunchedEffect(field) {
            // Keyboard undo and redo bypass the input transformation.
            snapshotFlow { field.text.toString() }.collect { edit(it) }
        }
        BasicTextField(
            field,
            Modifier.fillMaxWidth()
                .clip(MaterialTheme.shapes.medium)
                .background(fillColor())
                .padding(12.dp)
                .heightIn(min = 160.dp)
                .testTag("text-field")
                .semantics { contentDescription = page.title },
            readOnly = !able || page.gone,
            inputTransformation = { edit(asCharSequence().toString()) },
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        )
    }
    val counts = text != null && over >= -page.limit / 5
    val stays = page.problem?.takeIf { over <= 0 }
    if (!counts && !page.changed && dropped == null) return
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp).testTag("text-bar")
    ) {
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (stays != null) MessageLine(stays)
        FlowRow(
            Modifier.fillMaxWidth(),
            Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            if (page.changed && !page.gone) {
                Chip(
                    "Save",
                    "save-text",
                    enabled =
                        able &&
                            !busy &&
                            page.saved != null &&
                            page.problem == null &&
                            !page.elsewhere,
                    filled = true,
                ) {
                    save(false)
                }
                Chip("Discard", "discard-text", enabled = !busy) { dropped = page.discard() }
            }
            dropped
                ?.takeIf { !page.changed }
                ?.let {
                    Text("Discarded", style = MaterialTheme.typography.bodyMedium)
                    Chip("Undo", "undo-discard", filled = true) {
                        page.restore(it)
                        dropped = null
                    }
                }
            if (counts)
                Text(
                    if (over > 0) "${counted(over)} too many"
                    else "${counted(over + page.limit)} of ${counted(page.limit)}",
                    Modifier.testTag("text-count").semantics {
                        if (over > 0) liveRegion = LiveRegionMode.Polite
                    },
                    color =
                        if (over > 0) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
    }
    val other = page.saved
    if (showsOther && page.elsewhere && other != null)
        Sheet("The other text", { showsOther = false }) {
            Column(
                Modifier.weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 8.dp)
            ) {
                SelectionContainer(Modifier.testTag("other-text")) { Revealed(other) }
                CopyChip(other)
            }
        }
}

@Composable
private fun Hint(page: MissionPage, toRules: () -> Unit) {
    val words =
        when (page.key) {
            GOAL_PAGE ->
                "What should be true in the end. How the work is done belongs in the rules."
            RULES_PAGE ->
                "What holds for every thread, such as how to test, what to ask first and how to write."
            else -> "What the coordinator noted for itself. It reads it again later."
        }
    Column {
        QuietWords(words)
        if (page.key == GOAL_PAGE) Chip("Open the rules", "goal-to-rules", onClick = toRules)
    }
}

@Composable
private fun Notice(words: String, tag: String, actions: @Composable () -> Unit) =
    Column(
        Modifier.fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(fillColor())
            .padding(12.dp)
            .testTag(tag)
    ) {
        Text(
            words,
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyLarge,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { actions() }
    }

/** Asks before something typed is lost. Going back means [stay], which has the focus. */
@Composable
internal fun KeepWriting(problem: String, stay: () -> Unit, discard: () -> Unit) =
    Question(
        {
            Text("What you wrote is not saved. $problem")
        },
        stay = "Keep writing",
        go = "Discard",
        dismiss = stay,
        danger = true,
        act = discard,
    )

@Composable
internal fun ReadPage(settings: MissionSettings, page: MissionPage) {
    val connection = settings.machine.connection
    LaunchedEffect(page, page.stamp, connection) {
        if (page.isFile) page.read()
    }
}

@Composable
internal fun rememberPage(settings: MissionSettings, place: SettingsPlace, key: String) =
    remember(settings, place, key) { MissionPage(settings, place, key) }

@Composable
private fun CopyChip(text: String) {
    val context = LocalContext.current
    var copied by remember(text) { mutableStateOf(false) }
    Chip(if (copied) "Copied" else "Copy", "copy-text") { copied = context.copyText(text) }
}
