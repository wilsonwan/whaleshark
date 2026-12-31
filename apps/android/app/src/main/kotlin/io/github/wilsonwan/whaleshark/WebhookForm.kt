package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*

private val side = Modifier.padding(horizontal = 20.dp)

internal fun WebhookSender.label() = if (this == WebhookSender.GITHUB) "GitHub" else "Other"

private class WebhookDraft(plan: WebhookPlan?) {
    var name by mutableStateOf(plan?.name.orEmpty())
    var prompt by mutableStateOf(plan?.prompt.orEmpty())
    var sender by mutableStateOf(plan?.sender ?: WebhookSender.GITHUB)
    var on by mutableStateOf(plan?.enabled ?: false)
    var runs by mutableStateOf((plan?.perHour ?: Webhooks.DEFAULT_RUNS).toString())
    var group by mutableStateOf(plan?.coalesce?.path.orEmpty())
    var seconds by mutableStateOf((plan?.coalesce?.seconds ?: 120).toString())
    val events = mutableStateListOf<String>().apply { addAll(plan?.filter?.events.orEmpty()) }
    val conditions =
        mutableStateListOf<WebhookCondition>().apply {
            addAll(plan?.filter?.conditions.orEmpty())
        }
    var target by
        mutableStateOf(
            TargetDraft(
                project = plan?.project,
                agent = plan?.agent,
                choice = ModelChoice(plan?.model, plan?.thinkingLevel),
                mode = plan?.mode ?: PermissionMode.ASK,
                worktree = true,
            )
        )

    fun problem(place: AutomationTarget, extended: Boolean): String? =
        when {
            !name.trim().within(Webhooks.MAX_NAME) ->
                "Enter a name of up to ${Webhooks.MAX_NAME} characters."
            prompt.isBlank() || !prompt.within(Webhooks.MAX_PROMPT) ->
                "Enter a message of up to ${Webhooks.MAX_PROMPT} characters."
            runs.toIntOrNull() !in 1..Webhooks.MAX_RUNS ->
                "Choose 1 to ${Webhooks.MAX_RUNS} runs an hour."
            events.any { it.isBlank() || !it.within(256) } ->
                "Enter an event name of up to 256 characters."
            conditions.any { !Webhooks.validPath(it.path) } ->
                "Enter a path such as issue.labels.0.name."
            conditions.any { it.text.length > 1024 } ->
                "Use up to 1024 characters for each condition."
            extended && group.isNotBlank() && !Webhooks.validPath(group) ->
                "Enter a group path such as issue.id."
            extended &&
                group.isNotBlank() &&
                (seconds.any { it !in '0'..'9' } || seconds.toIntOrNull() !in 10..3600) ->
                "Wait must be 10 to 3600 whole seconds."
            target.mode == null || target.mode == PermissionMode.FULL_ACCESS ->
                "Choose permissions."
            place.place.failure?.code == ErrorCodes.NOT_A_REPOSITORY ->
                "Choose a Git repository on the hub."
            place.place.failure != null -> place.place.failure?.worktreeProblem()
            place.place.bases?.needsFirstCommit == true -> "The folder needs a first commit."
            place.place.bases == null && place.project != null -> "Checking the folder."
            else -> place.problem
        }

    fun plan(place: AutomationTarget, extended: Boolean, previous: WebhookGroup?): WebhookPlan {
        val choice = place.choices.choice
        return WebhookPlan(
            name.trim(),
            checkNotNull(place.project?.id),
            prompt,
            checkNotNull(place.agent).id,
            checkNotNull(target.mode),
            sender,
            on,
            choice.model,
            choice.level,
            if (events.isEmpty() && conditions.isEmpty()) null
            else WebhookFilter(events.toList(), conditions.toList()),
            runs.toInt(),
            when {
                !extended -> previous
                group.isBlank() -> null
                else -> WebhookGroup(group, seconds.toInt())
            },
        )
    }
}

@Composable
internal fun WebhookForm(
    source: HomeSource,
    sessions: MachineSessions,
    before: Webhook?,
    enabled: Boolean,
    save: (Webhook?, WebhookPlan) -> Unit,
) {
    val draft = retain(sessions, before?.id) { WebhookDraft(before?.plan) }
    val extended = Webhooks.DELIVERIES in source.connected?.features.orEmpty()
    val values = AutomationValues(AutomationDraft(target = draft.target), null)
    val target =
        rememberAutomationTarget(source, sessions, values, enabled, webhook = true) {
            draft.target = it.copy(worktree = true)
        }
    var invalid by remember { mutableStateOf<String?>(null) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 12.dp)) {
        FormText("Name", "webhook-name", draft.name, false, enabled) { draft.name = it }
        FormText(
            "Message",
            "webhook-prompt",
            draft.prompt,
            false,
            enabled,
            lines = 3,
            note = "Use {{issue.title}} to include a value as outside data.",
        ) {
            draft.prompt = it
        }
        Group("Sender")
        Segments(
            WebhookSender.entries.map { Segment(it.label(), "sender-${it.wire}") },
            draft.sender.ordinal,
            side.fillMaxWidth(),
            enabled,
        ) {
            draft.sender = WebhookSender.entries[it]
        }
        HubWords("Every delivery needs a signature.")
        AutomationPlace(source, emptyList(), sessions, target, false, enabled, {}, webhook = true) {
            draft.target = it.copy(worktree = true)
        }
        FormText(
            "Runs an hour",
            "webhook-limit",
            draft.runs,
            false,
            enabled,
            keyboard = KeyboardOptions(keyboardType = KeyboardType.Number),
        ) {
            draft.runs = it
        }
        FilterFields(draft, enabled)
        if (extended) {
            FormText(
                "Group by",
                "webhook-group",
                draft.group,
                false,
                enabled,
                hint = "issue.id",
                keyboard = KeyboardOptions.Default,
            ) {
                draft.group = it
            }
            FormText(
                "Wait (seconds)",
                "webhook-wait",
                draft.seconds,
                false,
                enabled,
                keyboard = KeyboardOptions(keyboardType = KeyboardType.Number),
            ) {
                draft.seconds = it
            }
            HubWords(
                "Leave Group by blank to start immediately. The first match starts the wait. The newest update for that value supplies the data."
            )
        }
        SwitchRow("Webhook on", "webhook-enabled", draft.on, enabled = enabled) { draft.on = it }
        invalid?.let { HubProblem(it, "webhook-invalid") }
        if (target.place.failure != null)
            Action("Check folder again", "webhook-retry", side, enabled) {
                invalid = null
                target.place.retry()
            }
        Action("Save", "webhook-save", side, enabled, Look.FILLED) {
            invalid = draft.problem(target, extended)
            if (invalid == null) {
                val plan = draft.plan(target, extended, before?.plan?.coalesce)
                try {
                    save(before, plan)
                } catch (_: IllegalArgumentException) {
                    invalid = "Check the name, message and filter for invalid characters."
                }
            }
        }
    }
}

@Composable
private fun FilterFields(draft: WebhookDraft, enabled: Boolean) {
    val events = draft.events
    val conditions = draft.conditions
    Group("Filter")
    HubWords("Leave empty for all events. Every condition must match.")
    for ((i, event) in events.withIndex()) {
        FormText("Event", "event-$i", event, false, enabled, keyboard = KeyboardOptions.Default) {
            events[i] = it
        }
        Action("Remove event", "remove-event-$i", side, enabled) { events.removeAt(i) }
    }
    for ((i, condition) in conditions.withIndex()) {
        FormText(
            "Path",
            "path-$i",
            condition.path,
            false,
            enabled,
            hint = "issue.labels.0.name",
            keyboard = KeyboardOptions.Default,
        ) {
            conditions[i] = condition.copy(path = it)
        }
        Segments(
            WebhookOp.entries.map { Segment(it.wire.replace('-', ' '), "op-$i-${it.wire}") },
            condition.op.ordinal,
            side.fillMaxWidth(),
            enabled,
            fit = true,
            stacks = true,
        ) {
            val op = WebhookOp.entries[it]
            conditions[i] =
                condition.copy(op = op, text = if (op == WebhookOp.EXISTS) "" else condition.text)
        }
        if (condition.op != WebhookOp.EXISTS)
            FormText(
                "Text",
                "text-$i",
                condition.text,
                false,
                enabled,
                keyboard = KeyboardOptions.Default,
            ) {
                conditions[i] = condition.copy(text = it)
            }
        Action("Remove condition", "remove-condition-$i", side, enabled) { conditions.removeAt(i) }
    }
    FlowRow(side.padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (events.size < Webhooks.MAX_EVENTS)
            Action("Add event", "add-event", enabled = enabled) { events.add("") }
        if (conditions.size < Webhooks.MAX_CONDITIONS)
            Action("Add condition", "add-condition", enabled = enabled) {
                conditions.add(WebhookCondition("", WebhookOp.IS, ""))
            }
    }
}
