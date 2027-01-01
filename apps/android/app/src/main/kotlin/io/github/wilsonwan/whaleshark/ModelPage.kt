package io.github.wilsonwan.whaleshark

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

/** The first row of the settings, which leaves the choice to the app. */
internal class Automatic(val detail: String, val on: Boolean, val choose: () -> Unit) {
    fun then(next: () -> Unit) =
        Automatic(detail, on) {
            choose()
            next()
        }
}

internal const val NO_LONGER_OFFERED =
    "The chosen model or thinking level is no longer offered. Choose another."

private const val LOGO_ALPHA = 0.8f

/** The few models the person uses, and what the current one can be set to. */
@Composable
internal fun ColumnScope.ModelPage(
    choices: AgentChoices,
    running: Running,
    rows: List<ModelRef>,
    automatic: Automatic?,
    options: (@Composable () -> Unit)?,
    pick: (ModelRef) -> Unit,
    all: () -> Unit,
    permissions: () -> Unit,
) {
    val current = choices.current(running)
    Column(
        Modifier.weight(1f, fill = false)
            .animateContentSize(tween(SHEET_CHANGE))
            .verticalScroll(rememberScrollState())
            .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        options?.let { Column { it() } }
        SheetGroup(Modifier.selectableGroup()) {
            if (automatic != null)
                SheetRow(
                    "Automatic",
                    "preset-automatic",
                    chooses(automatic.on, !choices.busy, automatic.choose),
                    selected = automatic.on,
                    detail = automatic.detail,
                )
            for (ref in rows) ShortRow(
                choices,
                running,
                ref,
                choices.comparison?.rows?.contains(ref) ?: (ref == current),
            ) {
                pick(ref)
            }
            ListState(choices)
            SheetRow(
                "All models",
                "all-models",
                opens(choices.offered.isNotEmpty(), all),
                aside = {
                    AgentLogos(
                        choices.offered.filter { it.state == AgentState.READY }.map { it.id }
                    )
                },
                trailing = { RowEnd() },
            )
        }
        if (choices.switching == null || choices.agent?.id == choices.agentId)
            choices.failure?.let {
                Box(Modifier.padding(horizontal = rowPadding)) { MessageLine(it) }
            }
        if (choices.chosen) ModelSettings(choices, running, permissions)
    }
}

@Composable
private fun ShortRow(
    choices: AgentChoices,
    running: Running,
    ref: ModelRef,
    runs: Boolean,
    pick: () -> Unit,
) {
    val listed = choices.modelsOf(ref.agent, ref.model)
    val model = listed?.find { if (ref.model == null) it.default else it.id == ref.model }
    val gone = runs && ref.model != null && listed != null && model == null
    val level =
        if (runs) running.levelName else model?.let { choices.startLevel(ref.agent, it)?.name }
    SheetRow(
        choices.nameOf(ref),
        listOfNotNull("short", ref.agent, ref.model).joinToString("-"),
        if (choices.comparison?.rows != null) toggles(runs, ref.model != null) { pick() }
        else chooses(runs, !gone, pick),
        selected = runs,
        detail =
            if (gone) NO_LONGER_OFFERED
            else
                listOfNotNull(choices.agentName(ref.agent), level?.oneLine(), model?.notes())
                    .joinToString(" · "),
        icon = { AgentIcon(ref.agent, size = 24.dp) },
    )
}

/** What is wrong with the models of the agent in use, or that they are still loading. */
@Composable
private fun ListState(choices: AgentChoices) {
    val agent = choices.agent
    val connection = choices.connection
    val read = choices.read
    val words =
        when {
            agent == null -> "No agent can run"
            !agent.models -> return
            connection == null -> "Not connected."
            read == null -> "Loading models…"
            read is SessionResult.Failure -> read.displayMessage()
            else -> return
        }
    Row(
        Modifier.fillMaxWidth()
            .rowFill()
            .heightIn(min = 56.dp)
            .padding(horizontal = rowPadding, vertical = 4.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            words,
            Modifier.weight(1f),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (read is SessionResult.Failure && agent != null && connection != null)
            Chip("Try again", "reload-models") { choices.lists.retry(connection, agent.id) }
    }
}

/** As many of the logos as fit in one line. */
@Composable
private fun AgentLogos(agents: List<String>) =
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), maxLines = 1) {
        for (agent in agents) AgentIcon(agent, Modifier.alpha(LOGO_ALPHA), 20.dp)
    }

@Composable
private fun ModelSettings(choices: AgentChoices, running: Running, permissions: () -> Unit) {
    val model = running.model
    val agent = choices.agent?.id
    val thinks = model != null && running.levels.isNotEmpty() || running.level != null
    val speed =
        choices.speed &&
            model?.fast == true &&
            (choices.starting || agent == SWITCHES_SPEED || agent == "pi")
    val ultracode = choices.ultracode && agent == ULTRACODE_AGENT
    val mode = choices.mode.takeIf { choices.offers.isNotEmpty() }
    if (
        !thinks &&
            !speed &&
            !ultracode &&
            mode == null &&
            !choices.modeMissing &&
            !choices.copilotOptions
    )
        return
    SheetGroup {
        if (thinks)
            ThinkingRow(running, !choices.busy) {
                choices.chooseModel(choices.choice.copy(model = model?.id, level = it))
            }
        if (choices.copilotOptions) CopilotOptions(choices, running)
        if (speed)
            SwitchSetting(
                "Fast mode",
                "fast",
                fastModeLine(agent),
                choices.choice.fast,
                !choices.busy,
            ) {
                choices.chooseModel(choices.choice.copy(model = model.id, fast = it))
            }
        if (ultracode)
            SwitchSetting(
                "Ultracode",
                "ultracode",
                ULTRACODE_LINE,
                choices.choice.ultracode,
                !choices.busy,
            ) {
                choices.chooseModel(choices.choice.copy(ultracode = it))
            }
        if (mode != null || choices.modeMissing)
            SheetRow(
                "Permissions",
                "sheet-mode",
                opens(!choices.modeBusy && choices.connection != null, permissions),
                icon = { ModeIcon(mode, MaterialTheme.colorScheme.onSurface) },
                aside = {
                    Text(
                        mode?.modeName() ?: MODE_MISSING,
                        color =
                            mode?.let { modeColor(it) }
                                ?: MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                },
                trailing = { RowEnd() },
            )
    }
}

@Composable
private fun SwitchSetting(
    name: String,
    tag: String,
    line: String,
    checked: Boolean,
    enabled: Boolean,
    toggle: (Boolean) -> Unit,
) =
    SheetRow(
        name,
        tag,
        toggles(checked, enabled, toggle),
        detail = line,
        trailing = {
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            Switch(
                checked,
                onCheckedChange = null,
                enabled = enabled,
                colors =
                    SwitchDefaults.colors(
                        uncheckedThumbColor = muted,
                        uncheckedBorderColor = muted,
                        uncheckedTrackColor = LocalLookColors.current.quiet,
                    ),
            )
        },
    )
