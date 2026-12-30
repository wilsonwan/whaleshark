package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Locale

private val sheetSide = Modifier.padding(horizontal = 20.dp)

private val roomForTask = 120.dp

/** From this length on, the sheet says how long the task is. */
private const val COUNTS_FROM = 3_600

internal const val NO_TASK = "No task was written. The agent gets only the name."
internal const val CHANGED_ELSEWHERE = "The task was changed elsewhere."

/** The task of a suggestion as it was read, and what the person makes of it. */
@Stable
internal class TaskDraft(
    known: String? = null,
    private var knownAt: Long = -1,
    base: String? = null,
    conflict: Boolean = false,
    val field: TextFieldState = TextFieldState(),
) {
    /** The task as last read or saved. */
    var known by mutableStateOf(known)
        private set

    /** The task that the person began to change, or null while it is only read. */
    var base by mutableStateOf(base)
        private set

    /** Whether the task became another one while the person was changing it. */
    var conflict by mutableStateOf(conflict)

    val text
        get() = field.text.toString()

    val changed
        get() = base?.let { it != text } == true

    val codePoints
        get() = field.text.let { Character.codePointCount(it, 0, it.length) }

    val valid
        get() = field.text.isNotBlank() && codePoints <= MissionLimits.DETAIL

    fun begin() {
        val task = known ?: return
        field.setTextAndPlaceCursorAtEnd(task)
        base = task
    }

    /** Takes the [task] that the project had [at] this time. */
    fun learn(task: String, at: Long, saving: Boolean) {
        if (at < knownAt) return
        knownAt = at
        val other = task != known
        known = task
        when {
            base == null || !other -> Unit
            task == base -> conflict = false
            saving -> conflict = task != text
            !changed || task == text -> {
                if (task != text) field.setTextAndPlaceCursorAtEnd(task)
                base = task
                conflict = false
            }
            else -> conflict = true
        }
    }

    /** Whether the saved words are still the ones the person asked to start with. */
    fun saved(task: String, before: String?): Boolean {
        if (known != before && known != task) {
            conflict = true
            return false
        }
        known = task
        if (task != text) {
            base = task
            conflict = false
            return false
        }
        leave()
        return true
    }

    /** Drops what the person wrote. */
    fun leave() {
        base = null
        conflict = false
    }

    fun saved(): List<Any?> =
        arrayListOf(
            known,
            knownAt,
            base,
            conflict,
            text,
            field.selection.start,
            field.selection.end,
        )

    companion object {
        fun of(saved: List<*>) =
            TaskDraft(
                saved[0] as String?,
                saved[1] as Long,
                saved[2] as String?,
                saved[3] as Boolean,
                TextFieldState(saved[4] as String, TextRange(saved[5] as Int, saved[6] as Int)),
            )
    }
}

/** The task of a [thread] while it is open in a sheet. */
@Stable
internal class OpenTask(val thread: ThreadMention, val draft: TaskDraft = TaskDraft()) {
    /** Whether the person is asked if what they wrote can go. */
    var discarding by mutableStateOf(false)

    /** Whether the thread is to be opened after that. */
    var opensThread by mutableStateOf(false)

    /** What a Bundle takes. */
    fun saved(): List<Any?> = arrayListOf(thread.id, thread.title, thread.about, draft.saved())

    companion object {
        fun of(saved: List<*>) =
            OpenTask(
                ThreadMention(saved[0] as String, null, saved[1] as String, saved[2] as String?),
                TaskDraft.of(saved[3] as List<*>),
            )
    }
}

/** The sheet of the suggestion that the person reads, if there is one. */
@Composable
internal fun SuggestionReader(suggestions: ChatSuggestions) {
    val open = suggestions.reading ?: return
    key(open) { SuggestionSheet(suggestions, open) }
}

@Composable
private fun SuggestionSheet(suggestions: ChatSuggestions, open: OpenTask) {
    val thread = open.thread
    val draft = open.draft
    val machine = suggestions.machine
    val desk = machine.missions.desk(suggestions.mission)
    val face by remember(suggestions, thread) { derivedStateOf { suggestions.face(thread) } }
    DisposableEffect(machine, suggestions.connected) {
        onDispose(machine.missions.open(suggestions.mission))
    }
    val part = desk.detail?.parts?.find { it.id == thread.id }
    LaunchedEffect(part?.detail, part?.updatedAt) {
        if (part != null) draft.learn(part.detail, part.updatedAt, face.act == SuggestionAct.CHANGE)
    }
    fun close() {
        suggestions.close()
        if (open.opensThread) face.session?.let(suggestions.open)
    }
    fun leave(opensThread: Boolean = false) {
        open.opensThread = opensThread
        if (draft.changed) open.discarding = true else close()
    }
    val acts = SheetActs(suggestions, open, desk::retry)
    val density = LocalDensity.current
    var head by remember { mutableIntStateOf(0) }
    var foot by remember { mutableIntStateOf(0) }
    var room by remember { mutableIntStateOf(Int.MAX_VALUE) }
    val scrollTitle = room - head - foot < with(density) { roomForTask.roundToPx() }
    val scrollButtons = room - foot < with(density) { touchTarget.roundToPx() }
    val top =
        @Composable {
            SheetTop(face, Modifier.onSizeChanged { head = it.height }) { leave() }
        }
    Sheet(
        revealHidden(face.title.oneLine()).text,
        { leave() },
        heading = false,
        under = {
            BoxWithConstraints {
                val available = constraints.maxHeight
                SideEffect { room = available }
                if (!scrollTitle) top()
            }
        },
    ) {
        SuggestionOutcome(suggestions)
        val whole = rememberScrollState()
        val body = rememberScrollState()
        Column(
            Modifier.weight(1f, fill = false)
                .then(if (scrollButtons) Modifier.verticalScroll(whole) else Modifier)
                .testTag("suggestion-sheet")
        ) {
            Column(
                if (scrollButtons) Modifier
                else Modifier.weight(1f, fill = false).verticalScroll(body)
            ) {
                if (scrollTitle) top()
                Column(
                    Modifier.testTag("suggestion-body")
                        .then(sheetSide)
                        .fillMaxWidth()
                        .padding(top = 8.dp, bottom = 12.dp),
                    Arrangement.spacedBy(12.dp),
                ) {
                    Task(suggestions, desk, face, draft)
                }
            }
            Column(
                Modifier.onSizeChanged { foot = it.height }
                    .then(sheetSide)
                    .fillMaxWidth()
                    .padding(bottom = 12.dp)
            ) {
                SheetFoot(suggestions, thread.id, face, draft, acts) { leave(opensThread = true) }
            }
        }
    }
    if (open.discarding)
        Confirm(
            "Discard your changes?",
            "Discard",
            { open.discarding = false },
            problem = null,
            cancel = "Keep writing",
        ) {
            close()
        }
}

/** What the buttons of the sheet do. */
private class SheetActs(
    private val suggestions: ChatSuggestions,
    private val open: OpenTask,
    private val readAgain: () -> Unit,
) {
    private val thread = open.thread.id
    private val draft = open.draft
    private val acts = suggestions.acts
    private val mission = suggestions.mission

    /** Saves over the task that the change was made from, or with [over] over any other. */
    fun save(over: Boolean = false, then: () -> Unit = { suggestions.taskSaved(thread) }) {
        val task = draft.text
        val before = draft.known
        acts.change(
            mission,
            thread,
            task,
            draft.base.takeUnless { over },
            {
                draft.conflict = true
                readAgain()
            },
        ) {
            if (draft.saved(task, before)) then()
        }
    }

    fun start() {
        if (draft.changed) return save { if (suggestions.reading === open) startAsRead() }
        draft.leave()
        startAsRead()
    }

    private fun startAsRead() =
        suggestions.start(listOf(thread)) {
            if (suggestions.reading === open) suggestions.close()
        }

    fun putAway(away: Boolean) = suggestions.putAway(thread, away)
}

@Composable
private fun SheetTop(face: SuggestionFace, modifier: Modifier, leave: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val failed = face.stand == SuggestionStand.FAILED
    Column(modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, bottom = 4.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Text(
                remember(face.title) { revealHidden(face.title.oneLine()) },
                Modifier.weight(1f).padding(vertical = 10.dp).semantics { heading() },
                inlineContent = marks,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleLarge,
            )
            IconAction(LineIcons.x, "Close", "close-suggestion", onClick = leave)
        }
        if (face.about.isNotBlank())
            Text(
                remember(face.about) { revealHidden(face.about.oneLine()) },
                Modifier.padding(end = 12.dp).testTag("suggestion-about"),
                color = if (failed) colors.error else colors.onSurfaceVariant,
                inlineContent = marks,
                style = quietText,
            )
    }
}

private val SuggestionStand.sentence
    get() =
        when (this) {
            SuggestionStand.STARTED -> "It has started."
            SuggestionStand.STARTING -> "Starting"
            SuggestionStand.IN_LINE -> STARTS_LATER
            SuggestionStand.PUT_AWAY -> "Put away. It will not start."
            SuggestionStand.RESOLVED -> "Resolved"
            SuggestionStand.GONE -> "$NOT_SUGGESTED."
            else -> null
        }

@Composable
private fun Task(
    suggestions: ChatSuggestions,
    desk: MissionDesk,
    face: SuggestionFace,
    draft: TaskDraft,
) {
    val stand = face.stand
    (face.place ?: stand.sentence)?.let { sentence ->
        Row(
            Modifier.testTag("suggestion-stand"),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            val sign =
                when (stand) {
                    SuggestionStand.STARTING -> ThreadState.WORKING
                    SuggestionStand.IN_LINE -> ThreadState.QUEUED
                    else -> null
                }
            if (sign != null) ThreadSign(sign, still = !suggestions.connected)
            Text(remember(sentence) { revealHidden(sentence) }, inlineContent = marks)
        }
    }
    val failure = desk.failure
    if (failure != null && draft.known != null && suggestions.connected)
        FailureLine(failure, "read-task-again") { desk.retry() }
    if (draft.base != null && stand.startable)
        return TaskField(draft, !suggestions.able || face.act != null)
    if (draft.changed) {
        Written("What you wrote", draft.text, "suggestion-written")
        draft.known?.let { Written("The task", it.ifBlank { NO_TASK }, "suggestion-task") }
        return
    }
    val task = draft.known
    when {
        task != null && task.isNotBlank() -> TaskText(task, "suggestion-task")
        task != null -> QuietWords(NO_TASK)
        stand == SuggestionStand.PUT_AWAY -> QuietWords("Bring it back to read its task.")
        stand == SuggestionStand.GONE -> Unit
        !suggestions.connected -> QuietWords("Without a connection, the task cannot be read.")
        else -> {
            if (failure == null) QuietWords("Loading the task…")
            else FailureLine(failure, "read-task-again") { desk.retry() }
        }
    }
}

@Composable
private fun Written(name: String, text: String, tag: String) =
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            name,
            Modifier.semantics { heading() },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge,
        )
        TaskText(text, tag)
    }

@Composable
private fun TaskText(text: String, tag: String) = Selectable {
    Text(
        remember(text) { revealHidden(text, verbatim = true) },
        Modifier.testTag(tag),
        inlineContent = marks,
    )
}

@Composable
private fun TaskField(draft: TaskDraft, readOnly: Boolean) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(focus) {
        if (readOnly) return@LaunchedEffect
        withFrameNanos {}
        focus.requestFocus()
        keyboard?.show()
    }
    val codePoints = draft.codePoints
    val tooLong = codePoints > MissionLimits.DETAIL
    Column {
        OutlinedTextField(
            draft.field,
            Modifier.fillMaxWidth()
                .heightIn(min = 96.dp)
                .focusRequester(focus)
                .testTag("suggestion-field")
                .semantics { contentDescription = "The task" },
            readOnly = readOnly,
            outputTransformation = {
                for (offset in length - 1 downTo 0) {
                    val mark = charAt(offset)
                    if (mark in hiddenCharacters) replace(offset, offset + 1, hiddenMark(mark))
                }
            },
            placeholder = { Text("What should the agent do?") },
            isError = tooLong,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        )
        if (codePoints >= COUNTS_FROM)
            Text(
                if (tooLong)
                    "The task is too long. It has %,d characters and may have %,d."
                        .format(Locale.US, codePoints, MissionLimits.DETAIL)
                else "%,d of %,d characters".format(Locale.US, codePoints, MissionLimits.DETAIL),
                Modifier.padding(top = 4.dp).testTag("suggestion-length").semantics {
                    if (tooLong) liveRegion = LiveRegionMode.Polite
                },
                color =
                    if (tooLong) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
    }
}

@Composable
private fun SheetFoot(
    suggestions: ChatSuggestions,
    id: String,
    face: SuggestionFace,
    draft: TaskDraft,
    acts: SheetActs,
    open: () -> Unit,
) {
    val stand = face.stand
    for (failure in suggestions.acts.failuresOf(listOf(id))) key(failure) {
        SuggestionProblem(suggestions, failure, named = false) { face.title }
    }
    val able = suggestions.able && face.act == null
    val canPutAway = suggestions.canPutAway && face.act == null
    val conflict = draft.conflict && stand.startable
    if (conflict) MessageLine(CHANGED_ELSEWHERE)
    if (suggestions.paused && suggestions.starts)
        ProjectPausedNote(suggestions.machine, suggestions.mission)
    FlowRow(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(8.dp, Alignment.End),
    ) {
        if ((stand.startable || stand == SuggestionStand.IN_LINE) && suggestions.putsAway)
            Action("Put away", "put-away", enabled = canPutAway) { acts.putAway(true) }
        when {
            conflict -> {
                Action(
                    "Take the other one",
                    "take-other",
                    enabled = able && draft.known != draft.base,
                    look = Look.TONAL,
                    onClick = draft::leave,
                )
                Action(
                    "Keep mine",
                    "keep-mine",
                    enabled = able && draft.valid,
                    look = Look.FILLED,
                ) {
                    acts.save(over = true)
                }
            }
            stand.startable -> {
                if (draft.base == null)
                    Action(
                        "Change the task",
                        "change-task",
                        enabled = able && draft.known != null,
                        look = Look.TONAL,
                        onClick = draft::begin,
                    )
                else
                    Action(
                        "Save",
                        "save-task",
                        enabled = able && draft.changed && draft.valid,
                        look = Look.TONAL,
                    ) {
                        acts.save()
                    }
                Action(
                    if (stand == SuggestionStand.FAILED) "Try again" else "Start",
                    "start-suggestion",
                    enabled = able && (!draft.changed || draft.valid),
                    look = Look.FILLED,
                    onClick = acts::start,
                )
            }
            stand == SuggestionStand.PUT_AWAY && suggestions.putsAway ->
                Action(
                    "Bring back",
                    "bring-back",
                    enabled = canPutAway,
                    look = Look.FILLED,
                ) {
                    acts.putAway(false)
                }
            stand == SuggestionStand.STARTED && face.session != null ->
                Action("Open the thread", "open-thread", look = Look.FILLED, onClick = open)
        }
    }
}
