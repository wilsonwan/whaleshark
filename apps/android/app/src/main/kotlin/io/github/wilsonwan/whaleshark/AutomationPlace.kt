package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.dp
import androidx.core.view.isEmpty
import io.github.wilsonwan.whaleshark.forge.rows
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val COMPUTER = "computer"
private const val WHERE = "where"
private const val PERMISSIONS = "permissions"
private const val EACH_RUN = "each-run"
private const val WHILE_WORKING = "while-working"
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
    webhook: Boolean = false,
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
    val session = target.session
    val project = target.project
    if (draft.continues) {
        NavRow(
            session?.words(target.blockedSession) ?: "Choose a session",
            "automation-where",
            LineIcons.messagesSquare,
            "The same session each time",
            enabled,
        ) {
            open = WHERE
        }
        if (target.delivers) DeliveryRows(target, enabled) { open = it }
    } else {
        NavRow(
            project?.name?.oneLine() ?: "Choose a folder",
            "automation-where",
            value = if (webhook) "New worktree each time" else "New session each time",
            enabled = enabled,
            leading = {
                if (project?.id == null)
                    Icon(LineIcons.folder, contentDescription = null, Modifier.size(iconSize))
                else ProjectMark(sessions, project.id, project.name)
            },
        ) {
            open = WHERE
        }
        ModelRow(target.choices, modelSheet)
        source.connected?.let {
            Column(side) { AgentFailures(sessions, it, target.agent) }
        }
        val read = target.choices.read
        if (read is SessionResult.Success && !target.choices.choice.offeredBy(read.value))
            Box(side) { MessageLine(NO_LONGER_OFFERED) }
        if (!byAgent)
            NavRow(
                "Permissions",
                "automation-permissions",
                LineIcons.shield,
                draft.mode?.wire?.modeName() ?: if (webhook) "Choose" else DEFAULT_MODE,
                enabled && target.choices.offers.isNotEmpty(),
            ) {
                open = PERMISSIONS
            }
    }
    if (byAgent)
        Caption(
            "An agent made this automation. It stays in that agent’s session or folder, and gets no more permissions than that session.",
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
        WHERE -> WhereSheet(sessions, target, webhook, close, change)
        PERMISSIONS ->
            Choices("Permissions", close) {
                if (!webhook)
                    Option(
                        DEFAULT_MODE,
                        "automation-mode-default",
                        selected = draft.mode == null,
                        detail = "What the computer uses for new sessions",
                    ) {
                        close()
                        change(draft.copy(mode = null))
                    }
                for (offer in target.choices.offers) {
                    if (webhook && offer.mode == PermissionMode.FULL_ACCESS) continue
                    Option(
                        offer.mode.wire.modeName(),
                        "automation-mode-${offer.mode.wire}",
                        selected = draft.mode == offer.mode,
                        icon = { ModeIcon(offer.mode.wire) },
                    ) {
                        close()
                        change(draft.copy(mode = offer.mode))
                    }
                }
            }
        EACH_RUN ->
            Choices("Each run", close) {
                Option(
                    "Goes on",
                    "automation-goes-on",
                    selected = !draft.fresh,
                    detail = "The agent remembers the runs before.",
                ) {
                    close()
                    change(draft.copy(fresh = false))
                }
                Option(
                    "Starts fresh",
                    "automation-starts-fresh",
                    selected = draft.fresh,
                    detail =
                        "A new agent without the earlier conversation, which you can still read.",
                ) {
                    close()
                    change(draft.copy(fresh = true))
                }
            }
        WHILE_WORKING ->
            Choices("While the agent works", close) {
                Option(
                    "Waits",
                    "automation-waits",
                    selected = !draft.joins,
                    detail = "Sent when the agent has finished.",
                ) {
                    close()
                    change(draft.copy(joins = false))
                }
                Option(
                    "Joins in",
                    "automation-joins",
                    selected = draft.joins,
                    detail = target.deaf?.let(::deafNote) ?: JOINS,
                ) {
                    close()
                    change(draft.copy(joins = true))
                }
            }
        else -> Unit
    }
}

private const val JOINS =
    "Given to the agent in the middle of its work, except while it waits for your answer."

private fun deafNote(agent: String) =
    "$agent takes no messages while it works, so this one waits until it has finished."

/** How each run reaches the one session. A row opens its sheet with [open]. */
@Composable
private fun DeliveryRows(target: AutomationTarget, enabled: Boolean, open: (String) -> Unit) {
    val draft = target.draft
    NavRow(
        "Each run",
        "automation-each-run",
        LineIcons.refreshCw,
        if (draft.fresh) "Starts fresh" else "Goes on",
        enabled,
    ) {
        open(EACH_RUN)
    }
    if (draft.fresh) return
    NavRow(
        "While the agent works",
        "automation-while-working",
        LineIcons.clock,
        if (draft.joins) "Joins in" else "Waits",
        enabled,
    ) {
        open(WHILE_WORKING)
    }
    target.deaf
        ?.takeIf { draft.joins }
        ?.let {
            Caption(deafNote(it), side.padding(bottom = 4.dp).testTag("automation-deaf"))
        }
}

private fun SessionRow.words(blocked: String?) =
    title.oneLine() +
        when {
            session.archivedAt != null -> " (archived)"
            id == blocked -> " (agent off)"
            else -> ""
        }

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

/** Names the agent by its mark, with the model and the thinking level. */
@Composable
private fun ModelRow(choices: AgentChoices, sheet: AgentSheetState) {
    val running = Running(choices)
    val enabled = !choices.busy && choices.agents.isNotEmpty()
    NavRow(
        running.name ?: "No agent",
        "automation-model",
        value = running.levelName?.oneLine(),
        enabled = enabled,
        leading = { choices.agentId?.let { AgentIcon(it, size = iconSize) } },
    ) {
        sheet.show()
    }
    if (sheet.open && enabled) AgentSheet(choices, running, sheet)
}

/** Chooses the project of a new session, or the session to go on with. */
@Composable
private fun WhereSheet(
    sessions: MachineSessions,
    target: AutomationTarget,
    webhook: Boolean,
    close: () -> Unit,
    change: (TargetDraft) -> Unit,
) {
    val draft = target.draft
    Sheet("Where", close, tall = true) {
        if (!webhook)
            Segments(
                listOf(
                    Segment("New session", "automation-new-session"),
                    Segment("One session", "automation-continue"),
                ),
                if (draft.continues) 1 else 0,
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                fit = true,
            ) {
                change(draft.copy(continues = it == 1))
            }
        if (draft.continues)
            Sessions(target.sessions, target.session?.id, target.blockedSession) {
                change(draft.copy(session = it))
                close()
            }
        else
            Column(
                Modifier.weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .selectableGroup()
                    .padding(vertical = 8.dp)
            ) {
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
    }
}

@Composable
private fun ColumnScope.Sessions(
    rows: List<SessionRow>,
    current: String?,
    blocked: String?,
    choose: (String) -> Unit,
) {
    val search = rememberTextFieldState()
    val found = rows.filter {
        "${it.title} ${it.project}".contains(search.text.trim(), ignoreCase = true)
    }
    SheetSearch(search, "Search sessions", "session-search")
    LazyColumn(
        Modifier.weight(1f, fill = false).selectableGroup().testTag("automation-sessions"),
        contentPadding = PaddingValues(bottom = 16.dp),
    ) {
        items(found, { it.id }) { row ->
            Option(
                row.words(blocked),
                "automation-continues-${row.id}",
                selected = row.id == current,
                enabled = row.session.archivedAt == null && row.id != blocked,
                detail = row.project,
            ) {
                choose(row.id)
            }
        }
        if (found.isEmpty())
            item("none") { Caption("No matching sessions", side.padding(vertical = 16.dp)) }
    }
}
