package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.MAX_DAILY_TIMES
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.LocalTime
import java.time.ZoneId

private val side = Modifier.padding(horizontal = 20.dp)

private const val SCRIPT_RULE =
    "Exit 0 runs the automation with the script’s output added to the message. Exit 1 skips this run. Anything else counts as failed."

/** What few automations need: another time, another time zone, a worktree and a script. */
@Composable
internal fun AutomationMore(
    values: AutomationValues,
    target: AutomationTarget,
    words: TimeWords,
    problem: AutomationField?,
    enabled: Boolean,
    chooseTime: (TimeDraft) -> Unit,
    change: (AutomationDraft.() -> AutomationDraft) -> Unit,
) {
    val time = values.time
    val daily = time.kind == TimeKind.DAILY
    val elsewhere = daily && time.zone != words.zone.id
    var open by rememberSaveable {
        mutableStateOf(values.script.isNotEmpty() || values.target.worktree == true || elsewhere)
    }
    val wrong =
        problem == AutomationField.SCRIPT ||
            problem == AutomationField.TARGET && target.placeProblem != null
    NavRow(
        "More",
        "automation-more",
        trailing = { RowEnd(if (open) LineIcons.chevronDown else LineIcons.chevronRight) },
    ) {
        open = !open
    }
    if (!open && !wrong) return
    if (daily) MoreTime(time, words, enabled, chooseTime)
    if (!target.draft.continues && target.project != null)
        AutomationWorktree(target, enabled) { change { copy(target = it) } }
    Script(values, problem == AutomationField.SCRIPT, enabled) { change { copy(script = it) } }
}

@Composable
private fun MoreTime(
    time: TimeDraft,
    words: TimeWords,
    enabled: Boolean,
    change: (TimeDraft) -> Unit,
) {
    var adding by rememberSaveable { mutableStateOf(false) }
    var zoning by rememberSaveable { mutableStateOf(false) }
    if (time.times.size < MAX_DAILY_TIMES)
        NavRow("Add a time", "automation-add-time", LineIcons.plus, enabled = enabled) {
            adding = true
        }
    NavRow("Time zone", "automation-zone", value = time.zone, enabled = enabled) { zoning = true }
    if (adding && enabled)
        TimeSheet(LocalTime.of(9, 0), words, { adding = false }, remove = null) {
            change(time.copy(times = (time.times + "$it").distinct()))
        }
    if (zoning && enabled)
        ZoneSheet(time.zone, words.zone, { zoning = false }) { change(time.copy(zone = it)) }
}

/** Whether each run gets a folder of its own, and from which branch. */
@Composable
private fun AutomationWorktree(
    target: AutomationTarget,
    enabled: Boolean,
    change: (TargetDraft) -> Unit,
) {
    val draft = target.draft
    Box(side) { PlaceChip(target.place, enabled) }
    val base = target.place.base
    if (base is Base.Remote)
        SwitchRow(
            "Fetch first",
            "automation-fetch",
            base.fetch,
            "Gets the newest commits of ${base.remote}/${base.branch} before each run",
            enabled,
        ) {
            change(draft.copy(worktree = true, base = base.copy(fetch = it)))
        }
    if (target.place.worktree)
        FormText("Branch hint (optional)", "automation-hint", draft.hint, false, enabled) {
            change(draft.copy(hint = it))
        }
}

/** A script that decides whether a run starts. */
@Composable
private fun Script(
    values: AutomationValues,
    wrong: Boolean,
    enabled: Boolean,
    change: (String) -> Unit,
) {
    FormText(
        "Script that runs first",
        "automation-script-field",
        values.script,
        wrong,
        enabled,
        lines = 4,
        note = SCRIPT_RULE,
        style = codeStyle(),
        keyboard =
            KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
        change = change,
    )
    val shown = remember(values.script) { revealHidden(values.script) }
    if (shown.text != values.script) {
        Warning("Hidden characters are marked below.", "automation-hidden-characters")
        Text(shown, side, inlineContent = marks, style = codeStyle())
    }
    if (values.original?.script?.approved == false && values.script == values.original.script?.text)
        Caption(OLD_SCRIPT, side)
}

@Composable
private fun ZoneSheet(current: String, phone: ZoneId, close: () -> Unit, choose: (String) -> Unit) {
    val search = rememberTextFieldState()
    val all =
        remember(current, phone) {
            (listOf(current, phone.id, "UTC") + ZoneId.getAvailableZoneIds().sorted()).distinct()
        }
    val query = search.text.trim().toString().replace(' ', '_')
    Sheet("Time zone", close, tall = true) {
        SheetSearch(search, "Search time zones", "zone-search")
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("zones"),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            items(all.filter { it.contains(query, ignoreCase = true) }, { it }) { id ->
                Option(
                    id,
                    "zone-$id",
                    selected = id == current,
                    mark = "This phone".takeIf { id == phone.id },
                ) {
                    choose(id)
                    close()
                }
            }
        }
    }
}
