package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_PROMPT
import io.github.wilsonwan.whaleshark.protocol.next
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.cardCorner
import java.util.Locale

internal const val AUTOMATION_UNKNOWN =
    "It has something that this version of the app does not know, so it cannot be changed here. Update the app to change it."
private const val HIDDEN_KEY =
    "A key in this automation was not kept. Add it again before you save."

private const val COUNTED_FROM = 0.9
private const val MESSAGE_LINES = 3

private val side = Modifier.padding(horizontal = 20.dp)

internal class FormActions(
    val back: (() -> Unit)?,
    /** Closes the form for good, without the changes. */
    val discard: () -> Unit,
    val recover: (AutomationDraft) -> Unit,
    val saved: (id: String) -> Unit,
    val move: (machine: String) -> Unit,
    val ask: (AutomationStart) -> Unit,
)

/** Makes an automation, or changes the one that [key] names. What is typed stays when it closes. */
@Composable
internal fun AutomationForm(
    source: HomeSource,
    sources: List<HomeSource>,
    key: AutomationKey,
    actions: FormActions,
) {
    val sessions = source.sessions
    val forms = sessions?.drafts?.automations
    val title = if (key.id == null) "New automation" else "Edit automation"
    if (sessions == null || forms == null) {
        Page(title, actions.back) { Box(side) { ConnectionStatus(source.state) } }
        return
    }
    val book = sessions.automations
    DisposableEffect(book) { onDispose(book.show()) }
    LaunchedEffect(book.saved) {
        val (form, id) = book.saved ?: return@LaunchedEffect
        if (form != key) return@LaunchedEffect
        book.saved = null
        if (forms[key] == null) actions.saved(id)
    }
    val automation = key.id?.let { book.find(source.directory, it) }
    val original = automation?.detail
    val gone =
        key.id != null &&
            original == null &&
            source.directory.cursor != null &&
            source.directory.schedule(key.id) == null
    val draft = forms[key] ?: AutomationDraft(base = original?.fingerprint())
    val changed = original != null && draft.base != original.fingerprint()
    LaunchedEffect(changed, draft.typed) {
        if (changed && !draft.typed) forms.drop(key)
    }
    if (gone && draft.typed) {
        RemovedEdit(draft, forms.fresh?.let(forms::get)?.typed == true, actions)
        return
    }
    if (book.old || gone || key.id != null && original?.known != true) {
        Page(title, actions.back) {
            when {
                gone -> Quiet(LineIcons.calendarClock, AUTOMATION_REMOVED, Modifier.weight(1f))
                book.old ->
                    NeedsNewerServer(
                        LineIcons.calendarClock,
                        AUTOMATIONS_UPDATE,
                        Modifier.weight(1f),
                    ) {
                        it.entry.id == source.id
                    }
                original != null -> Text(AUTOMATION_UNKNOWN, side.padding(vertical = 16.dp))
                else ->
                    Column(side.padding(vertical = 16.dp), Arrangement.spacedBy(8.dp)) {
                        if (automation?.failure != null) {
                            Revealed(automation.failure)
                            Action(
                                "Try again",
                                "automation-retry",
                                enabled = source.connected != null,
                            ) {
                                book.retry(automation.id)
                            }
                        } else ConnectionStatus(source.state)
                        if (draft.typed)
                            Text(
                                "What you changed is kept. It shows here once the automation was read."
                            )
                    }
            }
        }
        return
    }
    val values = remember(draft, original) { AutomationValues(draft, original) }
    val saving = book.saving == key
    fun edit(change: AutomationDraft.() -> AutomationDraft) {
        if (saving) return
        val before = forms[key] ?: draft
        val next = before.change()
        forms[key] =
            next.copy(
                typed = true,
                targetBefore =
                    if (original != null && before.target == null && next.target != null)
                        values.target
                    else before.targetBefore,
            )
    }
    val target =
        rememberAutomationTarget(source, sessions, values, !saving) { edit { copy(target = it) } }
    val now = clock(60_000)
    val words = rememberTimeWords()
    var problem by remember(key) { mutableStateOf<AutomationProblem?>(null) }
    var discarding by rememberSaveable { mutableStateOf(false) }
    val several = sources.size > 1
    fun save() {
        val found =
            automationProblem(values, System.currentTimeMillis())
                ?: target.problem?.let { AutomationProblem(AutomationField.TARGET, it) }
        problem = found
        if (found != null) return
        forms[key] = draft
        book.save(key, target.target())
    }
    Page(
        title,
        actions.back,
        menu =
            listOf(
                MenuEntry(
                    if (key.id == null) "Discard" else "Discard changes",
                    LineIcons.trash,
                    enabled = draft.typed && !saving,
                    alert = true,
                    tag = "automation-discard",
                ) {
                    discarding = true
                }
            ),
        detail =
            if (!several && original == null) null
            else
                ({
                    PlaceLine(
                        if (several) source.name else checkNotNull(original).name.oneLine(),
                        original?.name?.oneLine().takeIf { several },
                    )
                }),
        bottom = {
            Column(side.fillMaxWidth().padding(vertical = 8.dp)) {
                val failure = problem?.message ?: book.failure
                if (source.connected == null) ConnectionStatus(source.state)
                else if (failure != null)
                    Text(
                        remember(failure) { revealHidden(failure) },
                        Modifier.testTag("automation-problem").semantics {
                            liveRegion = LiveRegionMode.Polite
                        },
                        color = MaterialTheme.colorScheme.error,
                        inlineContent = marks,
                    )
                Action(
                    if (saving) "Saving…" else "Save",
                    "automation-save",
                    Modifier.fillMaxWidth(),
                    enabled = source.connected != null && !saving && !(changed && draft.typed),
                    look = Look.FILLED,
                ) {
                    save()
                }
            }
        },
    ) {
        Column(
            Modifier.weight(1f)
                .testTag("automation-form")
                .verticalScroll(rememberScrollState())
                .padding(top = 12.dp, bottom = 16.dp)
        ) {
            if (changed && draft.typed)
                Changed({ forms[key] = draft.keepChanges(original) }) {
                    forms.drop(key)
                    problem = null
                }
            if (draft.hidden) Warning(HIDDEN_KEY, "automation-hidden-key")
            if (key.id == null && !values.target.continues)
                NavRow(
                    "Create with agent",
                    "form-create-with-agent",
                    LineIcons.squarePen,
                    enabled = !saving,
                ) {
                    val hasDetails =
                        values.prompt.isNotBlank() ||
                            values.name.isNotBlank() ||
                            values.script.isNotBlank() ||
                            draft.time != null
                    actions.ask(
                        if (hasDetails) AutomationStart(agentMessage(values, words), key)
                        else AutomationStart(FIRST_WORDS)
                    )
                }
            MessageField(values.prompt, problem?.field == AutomationField.PROMPT, !saving) {
                edit { copy(prompt = it) }
            }
            val chooseTime: (TimeDraft) -> Unit = { next -> edit { chooseTime(values, next) } }
            AutomationTiming(values.time, values.timeNote, words, now, !saving, chooseTime)
            AutomationPlace(
                source,
                sources.takeIf { key.id == null && several }.orEmpty(),
                sessions,
                target,
                original?.madeBy != null,
                !saving,
                actions.move,
            ) {
                edit { copy(target = it) }
            }
            FormText(
                "Name",
                "automation-name",
                values.name,
                problem?.field == AutomationField.NAME,
                !saving,
                hint = values.suggestedName.takeUnless { values.prompt.isBlank() },
            ) {
                edit { copy(name = it.replace('\n', ' ')) }
            }
            AutomationMore(
                values,
                target,
                words,
                problem?.field,
                !saving,
                chooseTime,
                ::edit,
            )
            SwitchRow(
                onOff(values.enabled),
                "automation-form-on",
                values.enabled,
                "Does not run by itself".takeUnless { values.enabled },
                !saving,
            ) {
                edit { copy(enabled = it) }
            }
            if (values.enabled) values.nextWords(words, now)?.let { NextLine(it) }
        }
    }
    if (discarding)
        Confirm(
            if (key.id == null) "Discard this new automation?" else "Discard your changes?",
            "Discard",
            { discarding = false },
        ) {
            discarding = false
            actions.discard()
        }
}

@Composable
private fun RemovedEdit(draft: AutomationDraft, begun: Boolean, actions: FormActions) {
    var replacing by rememberSaveable { mutableStateOf(false) }
    var discarding by rememberSaveable { mutableStateOf(false) }
    fun recover() = actions.recover(draft.copy(base = null, enabled = draft.enabled ?: false))
    Page("Edit automation", actions.back) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(AUTOMATION_REMOVED, side.padding(vertical = 16.dp))
            NavRow("Use changes in a new automation", "automation-recover", LineIcons.plus) {
                if (begun) replacing = true else recover()
            }
            NavRow("Discard changes", "automation-discard", LineIcons.trash) {
                discarding = true
            }
        }
    }
    if (replacing) ReplaceBegun({ replacing = false }) { recover() }
    if (discarding)
        Confirm("Discard your changes?", "Discard", { discarding = false }, actions.discard)
}

private fun promptCount(prompt: String): String? {
    val count = prompt.codePointCount(0, prompt.length)
    if (count <= MAX_SCHEDULE_PROMPT * COUNTED_FROM) return null
    return String.format(Locale.US, "%,d of %,d characters", count, MAX_SCHEDULE_PROMPT)
}

@Composable
private fun NextLine(text: String) =
    Text(
        text,
        side.fillMaxWidth().padding(vertical = 12.dp).testTag("automation-next"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun MessageField(
    value: String,
    wrong: Boolean,
    enabled: Boolean,
    change: (String) -> Unit,
) {
    val fill = fillColor()
    val clear = Color.Transparent
    TextField(
        value,
        change,
        side
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .semantics { contentDescription = "Message" }
            .testTag("automation-message"),
        enabled = enabled,
        placeholder = { Text("Every weekday at 8:30, tell me what changed") },
        supportingText = promptCount(value)?.let { { Text(it) } },
        isError = wrong,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        minLines = MESSAGE_LINES,
        shape = RoundedCornerShape(cardCorner),
        colors =
            TextFieldDefaults.colors(
                focusedContainerColor = fill,
                unfocusedContainerColor = fill,
                disabledContainerColor = fill,
                errorContainerColor = fill,
                focusedIndicatorColor = clear,
                unfocusedIndicatorColor = clear,
                disabledIndicatorColor = clear,
            ),
    )
}

@Composable
internal fun FormText(
    label: String,
    tag: String,
    value: String,
    wrong: Boolean,
    enabled: Boolean,
    lines: Int = 1,
    note: String? = null,
    hint: String? = null,
    style: TextStyle = MaterialTheme.typography.bodyLarge,
    keyboard: KeyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
    change: (String) -> Unit,
) =
    OutlinedTextField(
        value,
        change,
        side.fillMaxWidth().padding(vertical = 4.dp).testTag(tag),
        enabled = enabled,
        textStyle = style,
        label = { Text(label) },
        placeholder = hint?.let { { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis) } },
        supportingText = note?.let { { Text(it) } },
        isError = wrong,
        keyboardOptions = keyboard,
        singleLine = lines == 1,
        minLines = lines,
    )

@Composable
internal fun Warning(text: String, tag: String) =
    Text(
        text,
        side.padding(vertical = 8.dp).testTag(tag),
        color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun Changed(keep: () -> Unit, take: () -> Unit) {
    Warning(
        "This automation was changed since you opened it. Your changes are not saved. If you keep them, everything you did not touch stays as it is now.",
        "automation-changed",
    )
    Column(side.padding(bottom = 8.dp)) {
        Action("Keep my changes", "automation-keep", Modifier.fillMaxWidth(), onClick = keep)
        Action("Take the new one", "automation-take", Modifier.fillMaxWidth(), onClick = take)
    }
}
