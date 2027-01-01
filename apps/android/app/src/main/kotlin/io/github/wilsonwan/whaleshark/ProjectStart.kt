package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AGENT_BROWSER_ACCESS
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GIT_TEXT_RULES
import io.github.wilsonwan.whaleshark.protocol.NewSessionAgent
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Project
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.REPOSITORY_DEFAULTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val OWN_SETTINGS = "Its own settings and hooks"
internal const val OWN_SETTINGS_WORDS =
    "When this is allowed, an agent that starts here runs the commands, hooks and MCP servers that the folder brings along."

/** Where new sessions of a folder start, by whether they get a worktree. */
internal val placeNames = mapOf(false to "The folder", true to "A new worktree")

/** A computer that is connected and has the project. */
internal class StartPlace(
    val machine: Machine,
    val sessions: MachineSessions,
    val connection: Connected,
    val project: Project,
) {
    val projects
        get() = sessions.projects
}

@Composable
internal fun Machine.settings() =
    directory().entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings

/** The permissions that new sessions of [project] start with, or null where nobody can set them. */
@Composable
internal fun Machine.startMode(project: EntityData.Project): String? {
    if ((state() as? Connected)?.features?.contains(PROJECT_CHOICES) != true) return null
    return (project.startMode ?: settings()?.defaultPermissionMode)?.modeName()
}

internal val ProjectTrust.words
    get() =
        when (this) {
            ProjectTrust.ASK -> "Ask first"
            ProjectTrust.TRUSTED -> "Allowed"
            ProjectTrust.UNTRUSTED -> "Not allowed"
        }

/**
 * How new sessions of the project start. What counts for one computer stands here when it is the
 * only one. Those of [places] that are [keeping] choices for a project share the agent.
 */
@Composable
internal fun ProjectStart(
    sheet: ProjectEditor,
    projects: MachineProjects,
    places: List<StartPlace>,
    keeping: List<StartPlace>,
    several: Boolean,
) {
    val first = places.first()
    val data = first.project.data
    val enabled = places.none { it.projects.busy(it.project.id) }
    val close = { sheet.choosing = null }
    val failed: (String) -> Unit = { sheet.error = it }
    Group("New sessions here")
    if (REPOSITORY_DEFAULTS in first.connection.features) {
        fun picture(value: String?) = value?.ifEmpty { "Folder letter" }?.marked()
        DefaultSource(
            "Icon",
            "icon-source",
            if (data.folderMark != null) "Custom mark" else picture(data.icon),
            picture(data.repositoryDefaults?.icon),
            "Automatic",
            enabled,
        ) {
            projects.setIcon(sheet, keeping, FolderIconChoice())
        }
    }
    if (keeping.isNotEmpty()) AgentStart(sheet, keeping, several, enabled, failed)
    val mode = first.machine.startMode(data)
    if (!several && mode != null)
        StartRow("Permissions", "project-permissions", mode, LineIcons.shield, enabled) {
            sheet.choosing = StartPart.PERMISSIONS
        }
    val offers = remember(first.sessions) { WorktreeChoice(first.sessions) }
    LaunchedEffect(first.connection, first.project.id, data.repositoryDefaults?.worktreeByDefault) {
        offers.observe(first.connection, first.project.id)
    }
    PlaceStart(sheet, places, offers, enabled, failed)
    val trust = data.trust
    if (!several && trust != null)
        StartRow(OWN_SETTINGS, "project-trust", trust.words, LineIcons.settings, enabled) {
            sheet.choosing = StartPart.TRUST
        }
    val browsers = places.filter { AGENT_BROWSER_ACCESS in it.connection.features }
    if (browsers.isNotEmpty()) Group("Browser")
    for (place in browsers) {
        val choice = place.project.data.agentBrowserAccess
        val computer = place.machine.settings()?.agentBrowserAccess ?: true
        val allowed = choice ?: computer
        val origin = if (choice == null) "Using the computer setting" else "Chosen for this folder"
        val where = if (several) " on ${place.sessions.name.marked()}" else ""
        val id = place.project.id
        SwitchRow(
            "Agent browser access$where",
            "project-browser-access-$id",
            allowed,
            "${onOff(allowed)} · $origin. Changes apply when the agent next starts.",
            enabled = enabled,
        ) { on ->
            place.projects.setBrowserAccess(id, on, failed)
        }
        if (choice != null)
            NavRow(
                "Use computer setting",
                "project-browser-reset-$id",
                value = onOff(computer),
                enabled = enabled,
            ) {
                place.projects.setBrowserAccess(id, null, failed)
            }
    }
    val titles = places.filter { SESSION_TITLE_INSTRUCTIONS in it.connection.features }
    if (titles.isNotEmpty()) ProjectTitleInstructions(titles, several, enabled)
    val writing = places.filter { GIT_TEXT_RULES in it.connection.features }
    if (writing.isNotEmpty() && offers.bases != null)
        GitTextStart(sheet, projects, writing, several, enabled)
    ProjectAutoPull(sheet, places, several)
    if (sheet.choosing == StartPart.PERMISSIONS)
        Sheet("Permissions", close) {
            ModeOptions(first.machine, data, enabled) {
                close()
                sheet.error = null
                first.projects.setMode(first.project.id, it, failed)
            }
        }
    if (sheet.choosing == StartPart.TRUST && trust != null)
        Sheet(OWN_SETTINGS, close) {
            TrustOptions(trust, enabled) {
                close()
                sheet.error = null
                first.projects.setTrust(first.project.id, it, failed)
            }
        }
}

@Composable
internal fun StartRow(
    title: String,
    tag: String,
    value: String,
    icon: ImageVector,
    enabled: Boolean,
    detail: String? = null,
    open: () -> Unit,
) =
    NavRow(
        title,
        tag,
        detail,
        value,
        enabled,
        leading = {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(24.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        onClick = open,
    )

@Composable
private fun AgentStart(
    sheet: ProjectEditor,
    places: List<StartPlace>,
    several: Boolean,
    enabled: Boolean,
    failed: (String) -> Unit,
) {
    val lead = places.first()
    val own = lead.project.data.startAgent
    val (off, on) =
        places.partition {
            own != null &&
                !it.sessions.agentPreferences.removed(own.agent) &&
                it.sessions.folderPreferences(it.project.data).off(own.agent)
        }
    val without =
        if (own == null) emptyList()
        else on.filter { key(it.machine.entry.id) { it.lacks(own) } }.map { it.machine.name }
    val disabledOn = off.joinToString(" and ") { it.machine.name }
    val offNote = "The preferred agent is turned off for this folder on $disabledOn."
    val missing =
        when (without.size) {
            0 -> null
            1 -> "${without.single()} does not have it and starts with its default"
            else -> "${without.joinToString(" and ")} do not have it and start with their default"
        }
    StartRow(
        "Agent and model",
        "project-agent",
        presetText(lead.sessions, own ?: lead.machine.settings()?.newSessionAgent),
        LineIcons.bot,
        enabled,
        if (off.isEmpty()) missing else listOfNotNull(offNote, missing).joinToString(" "),
    ) {
        sheet.agents.show()
    }
    if (sheet.agents.open)
        PresetSheet(
            lead.sessions,
            own,
            sheet.agents,
            folder = lead.project.data,
            automatic =
                if (several) "The default of each computer" else "The default of this computer",
            save = { change ->
                sheet.error = null
                for (place in places) place.projects.setAgent(
                    place.project.id,
                    change.newSessionAgent,
                    failed,
                )
            },
        )
}

/** Whether the computer is known not to offer [wanted]. */
@Composable
private fun StartPlace.lacks(wanted: NewSessionAgent): Boolean {
    LaunchedEffect(connection) { sessions.agents.refresh(connection) }
    val lists = sessions.models
    DisposableEffect(lists, wanted.agent) { onDispose(lists.hold(wanted.agent)) }
    val agents = sessions.agents.listed(connection) ?: return false
    if (agents.none { it.id == wanted.agent && it.state == AgentState.READY }) return true
    val models = lists.offered(connection, wanted.agent) ?: return false
    return !ModelChoice(wanted.model, wanted.thinkingLevel, wanted.fast).offeredBy(models)
}

@Composable
private fun PlaceStart(
    sheet: ProjectEditor,
    places: List<StartPlace>,
    offers: WorktreeChoice,
    enabled: Boolean,
    failed: (String) -> Unit,
) {
    val lead = places.first()
    if (offers.failure?.code == ErrorCodes.NOT_A_REPOSITORY) {
        StartGit(
            lead.sessions,
            FileTarget.Project(lead.project.id),
            offers::retry,
            lead.machine.name.takeIf { places.size > 1 },
        )
    }
    val bases = offers.bases ?: return
    if (bases.insideRepository) GitNote(INSIDE_REPOSITORY)
    if (bases.needsFirstCommit) {
        GitNote(FIRST_COMMIT)
        return
    }
    val worktree = bases.worktreeByDefault
    StartRow(
        "Work in",
        "project-place",
        placeNames.getValue(worktree),
        LineIcons.gitBranch,
        enabled,
    ) {
        sheet.choosing = StartPart.PLACE
    }
    if (REPOSITORY_DEFAULTS in lead.connection.features) {
        DefaultSource(
            "Work in",
            "place-source",
            placeNames.getValue(worktree).takeIf { bases.worktreeByDefaultSource == "personal" },
            lead.project.data.repositoryDefaults?.worktreeByDefault?.let {
                placeNames.getValue(it)
            },
            placeNames.getValue(false),
            enabled,
        ) {
            sheet.error = null
            for (place in places) if (REPOSITORY_DEFAULTS in place.connection.features)
                place.projects.setPlace(place.project.id, null, failed) {
                    if (place === lead) offers.load(lead.connection, lead.project.id)
                }
        }
    }
    if (sheet.choosing != StartPart.PLACE) return
    val close = { sheet.choosing = null }
    Sheet("Work in", close) {
        Column(Modifier.selectableGroup().padding(vertical = 8.dp)) {
            for ((value, name) in placeNames) Option(
                name,
                "start-in-${if (value) "worktree" else "folder"}",
                value == worktree,
                enabled,
            ) {
                close()
                sheet.error = null
                for (place in places) place.projects.setPlace(place.project.id, value, failed) {
                    if (place === lead) offers.load(lead.connection, lead.project.id)
                }
            }
        }
    }
}

@Composable
internal fun ModeOptions(
    machine: Machine,
    project: EntityData.Project,
    enabled: Boolean,
    choose: (PermissionMode?) -> Unit,
) {
    Column(Modifier.selectableGroup().padding(vertical = 8.dp)) {
        machine.settings()?.defaultPermissionMode?.let {
            Option(
                it.modeName(),
                "project-mode-default",
                project.startMode == null,
                enabled,
                mark = "Default",
            ) {
                choose(null)
            }
        }
        for (mode in PermissionMode.entries) Option(
            mode.wire.modeName(),
            "project-mode-${mode.wire}",
            project.startMode == mode.wire,
            enabled,
        ) {
            choose(mode)
        }
    }
}

@Composable
internal fun TrustOptions(
    current: ProjectTrust,
    enabled: Boolean,
    choose: (ProjectTrust) -> Unit,
) {
    Caption(OWN_SETTINGS_WORDS, Modifier.padding(horizontal = 20.dp))
    Column(Modifier.selectableGroup().padding(vertical = 8.dp)) {
        for (trust in ProjectTrust.entries) Option(
            trust.words,
            "trust-${trust.wire}",
            trust == current,
            enabled,
        ) {
            choose(trust)
        }
    }
}
