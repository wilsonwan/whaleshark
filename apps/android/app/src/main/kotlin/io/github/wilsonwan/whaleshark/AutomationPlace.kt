package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.sessions.SessionResult

private const val COMPUTER = "computer"
private const val PROJECT = "project"
private const val SESSION = "session"
private const val PERMISSIONS = "permissions"
private const val DEFAULT_MODE = "Default"

private val side = Modifier.padding(horizontal = 20.dp)

/** Where the automation runs. With [computers] the person can also choose another one. */
@Composable
internal fun AutomationPlace(
    source: HomeSource,
    computers: List<HomeSource>,
    sessions: MachineSessions,
    target: AutomationTarget,
    byAgent: Boolean,
    enabled: Boolean,
    move: (String) -> Unit,
    change: (TargetDraft) -> Unit,
) {
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    val draft = target.draft
    val modelSheet = remember { AgentSheetState() }
    Group("Where")
    if (computers.isNotEmpty())
        NavRow("Computer", "automation-computer", value = source.name, enabled = enabled) {
            open = COMPUTER
        }
    Segments(
        listOf(
            Segment("New session", "automation-new-session"),
            Segment("Continue a session", "automation-continue"),
        ),
        if (draft.continues) 1 else 0,
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        enabled,
        fit = true,
    ) {
        change(draft.copy(continues = it == 1))
    }
    if (draft.continues)
        NavRow(
            "Session",
            "automation-session-choice",
            detail = target.session?.words() ?: "Choose a session",
            enabled = enabled,
        ) {
            open = SESSION
        }
    else {
        NavRow(
            "Project",
            "automation-project-choice",
            value = target.project?.name?.oneLine() ?: "Choose",
            enabled = enabled && target.projects.isNotEmpty(),
        ) {
            open = PROJECT
        }
        val read = target.choices.read
        source.connected?.let {
            Column(side) { AgentFailures(sessions, it, target.agent) }
        }
        Box(side.padding(vertical = 4.dp)) { ModelButton(target.choices, modelSheet) }
        if (read is SessionResult.Success && !target.choices.choice.offeredBy(read.value))
            Box(side) {
                MessageLine(
                    "The chosen model or thinking level is no longer offered. Choose another."
                )
            }
        if (!byAgent)
            NavRow(
                "Permissions",
                "automation-permissions",
                value = draft.mode?.wire?.modeName() ?: DEFAULT_MODE,
                enabled = enabled && target.choices.offers.isNotEmpty(),
            ) {
                open = PERMISSIONS
            }
        if (target.project != null) Box(side) { PlaceChip(target.place, enabled) }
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
            FormText(
                "Branch hint (optional)",
                "automation-hint",
                draft.hint,
                false,
                enabled,
            ) {
                change(draft.copy(hint = it))
            }
    }
    if (byAgent)
        Caption(
            "An agent made this automation. It stays in that agent’s session or project, and gets no more permissions than that session.",
            side.padding(vertical = 4.dp),
        )
    val close = { open = null }
    when (open.takeIf { enabled }) {
        COMPUTER ->
            Choices("Computer", close) {
                for (other in computers) Option(
                    other.name,
                    "automation-on-${other.id}",
                    selected = other.id == source.id,
                    enabled = other.sessions?.automations?.old == false,
                    detail = "Not connected".takeIf { other.connected == null },
                ) {
                    close()
                    if (other.id != source.id) move(other.id)
                }
            }
        PROJECT ->
            Choices("Project", close) {
                for (project in target.projects) Option(
                    project.name,
                    "automation-in-${project.id}",
                    selected = project.id == target.project?.id,
                    icon = { ProjectMark(sessions, project.id, project.name) },
                ) {
                    close()
                    if (project.id != target.project?.id)
                        change(
                            draft.copy(
                                project = project.id,
                                worktree = null,
                                base = null,
                                hint = "",
                            )
                        )
                }
            }
        PERMISSIONS ->
            Choices("Permissions", close) {
                Option(
                    DEFAULT_MODE,
                    "automation-mode-default",
                    selected = draft.mode == null,
                    detail = "What the computer uses for new sessions",
                ) {
                    close()
                    change(draft.copy(mode = null))
                }
                for (offer in target.choices.offers) Option(
                    offer.mode.wire.modeName(),
                    "automation-mode-${offer.mode.wire}",
                    selected = draft.mode == offer.mode,
                    icon = { ModeIcon(offer.mode.wire) },
                ) {
                    close()
                    change(draft.copy(mode = offer.mode))
                }
            }
        SESSION ->
            SessionSheet(target.sessions, target.session?.id, close) {
                change(draft.copy(session = it))
            }
        else -> Unit
    }
}

private fun SessionRow.words() =
    title.oneLine() + if (session.archivedAt == null) "" else " (archived)"

@Composable
private fun Choices(title: String, close: () -> Unit, options: @Composable () -> Unit) =
    Sheet(title, close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .selectableGroup()
                .padding(vertical = 8.dp)
        ) {
            options()
        }
    }

@Composable
private fun SessionSheet(
    rows: List<SessionRow>,
    current: String?,
    close: () -> Unit,
    choose: (String) -> Unit,
) {
    val search = rememberTextFieldState()
    val found = rows.filter {
        "${it.title} ${it.project}".contains(search.text.trim(), ignoreCase = true)
    }
    Sheet("Session", close, tall = true) {
        SheetSearch(search, "Search sessions", "session-search")
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("automation-sessions"),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            items(found, { it.id }) { row ->
                Option(
                    row.words(),
                    "automation-continues-${row.id}",
                    selected = row.id == current,
                    enabled = row.session.archivedAt == null,
                    detail = row.project,
                ) {
                    choose(row.id)
                    close()
                }
            }
            if (found.isEmpty())
                item("none") { Caption("No matching sessions", side.padding(vertical = 16.dp)) }
        }
    }
}
