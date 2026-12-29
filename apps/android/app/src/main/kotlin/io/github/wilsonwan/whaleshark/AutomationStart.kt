package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.theme.AutomationTemplate
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.automationTemplates

/** The message to an agent that makes an automation, before the person chose its project. */
internal class AutomationStart(val message: String, val form: AutomationKey? = null)

/** Why a new session on [machine] cannot take a message now, or null. */
internal fun blocked(machine: MachineSessions): String? {
    val form = machine.newSession
    val key = DraftKey(machine.machineId, null)
    return when {
        form.pending != null || machine.drafts.protected(key) ->
            "Finish starting the pending session first."
        machine.drafts[key].chips.isNotEmpty() ->
            "Finish or remove the attachments in New session first."
        else -> null
    }
}

@Composable
internal fun TemplateRow(template: AutomationTemplate, words: TimeWords, choose: () -> Unit) =
    NavRow(
        template.name,
        "template-${template.id}",
        detail = "${template.line} · ${words.template(template.time)}",
        onClick = choose,
    )

/** The ways to begin an automation. */
@Composable
internal fun AutomationStarts(
    words: TimeWords,
    kept: AutomationDraft?,
    dismiss: () -> Unit,
    form: (AutomationDraft?) -> Unit,
    choose: (AutomationStart) -> Unit,
) =
    Sheet("New automation", dismiss, tall = true) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(top = 8.dp, bottom = 12.dp)
        ) {
            NavRow(
                "Create with agent",
                "create-with-agent",
                detail = "Say what should happen and when",
                leading = {
                    Icon(LineIcons.squarePen, contentDescription = null, Modifier.size(iconSize))
                },
            ) {
                choose(AutomationStart(FIRST_WORDS))
            }
            if (kept != null)
                NavRow(
                    "Continue the one you began",
                    "automation-continue-draft",
                    detail = kept.name?.oneLine()?.ifEmpty { null } ?: kept.prompt?.oneLine(),
                    leading = {
                        Icon(LineIcons.pencil, contentDescription = null, Modifier.size(iconSize))
                    },
                ) {
                    form(null)
                }
            NavRow("Blank automation", "automation-blank", LineIcons.plus) {
                form(AutomationDraft())
            }
            SectionHeading("Templates")
            for (template in automationTemplates) TemplateRow(template, words) {
                form(template.draft(System.currentTimeMillis(), words.zone))
            }
        }
    }

private fun cannotMake(names: List<String>) =
    (if (names.size < 2) names.joinToString()
    else names.dropLast(1).joinToString() + " and " + names.last()) + " cannot make automations."

/** Asks for the project, and puts the message in a new session there. */
@Composable
internal fun CreateWithAgent(
    start: AutomationStart,
    sources: List<HomeSource>,
    dismiss: () -> Unit,
    opened: (connection: String) -> Unit,
) {
    var problem by remember { mutableStateOf<String?>(null) }
    var replace by remember { mutableStateOf<(() -> Unit)?>(null) }
    fun propose(source: HomeSource, sessions: MachineSessions, project: String) {
        problem = blocked(sessions)
        if (problem != null) return
        if (sessions.newSession.propose(project, start.message)) {
            dismiss()
            opened(source.id)
        } else problem = "The message could not be put in New session. Try again."
    }
    Sheet("Create with agent", dismiss) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(bottom = 12.dp)
        ) {
            Text(
                "The agent makes the automation in a new session. Choose the folder.",
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            problem?.let {
                Text(
                    it,
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.error,
                )
            }
            val available = sources.filter { it.sessions != null && it.connected != null }
            val ranks = available.associate { source ->
                source.id to key(source.id) { source.directory.pinRanks(source.connected) }
            }
            val groups =
                folderGroups(
                    available.map { source ->
                        source to
                            source.directory
                                .projectList(null, forNewSession = true)
                                .projects
                                .filter {
                                    it.id != null
                                }
                    }
                ) { source, project ->
                    project.id?.let { ranks[source.id]?.get(it) }
                }
            for ((source, names) in groups) {
                val sessions = source.sessions ?: continue
                key(source.id, names.first().id) {
                    if (sources.size > 1) SectionHeading(source.name)
                    val note =
                        if (sessions.automations.old) AUTOMATIONS_UPDATE
                        else
                            sessions.agents.cached
                                .filter { it.tools == false && it.state == AgentState.READY }
                                .map { it.displayName }
                                .takeIf { it.isNotEmpty() }
                                ?.let(::cannotMake)
                    if (note != null)
                        Caption(note, Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
                    if (sessions.automations.old)
                        UpdateHere(sessions, Modifier.padding(horizontal = 20.dp))
                    for (project in names) {
                        val id = project.id ?: continue
                        NavRow(
                            project.name,
                            "automation-project-$id",
                            enabled = !sessions.automations.old,
                            leading = { ProjectMark(sessions, id, project.name) },
                        ) {
                            val draft = sessions.drafts[DraftKey(sessions.machineId, null)]
                            if (draft.empty || blocked(sessions) != null)
                                propose(source, sessions, id)
                            else replace = { propose(source, sessions, id) }
                        }
                    }
                }
            }
            if (groups.isEmpty())
                Text("Add a folder first.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        }
    }
    replace?.let { go ->
        Confirm(
            "Replace the message you were writing in New session?",
            "Replace",
            { replace = null },
        ) {
            replace = null
            go()
        }
    }
}
