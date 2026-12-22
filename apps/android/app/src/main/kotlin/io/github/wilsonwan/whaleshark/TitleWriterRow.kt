package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

private const val SESSION_AGENT = "Each session’s agent"

internal fun titleAgentProblem(agent: Agent?): String? =
    when {
        agent == null -> "Unknown agent. Choose another title writer."
        !agent.canWriteTitles -> "${agent.displayName} cannot write titles."
        agent.state != AgentState.READY ->
            listOfNotNull(
                    "${agent.displayName} cannot run: ${agent.state.status().words}.",
                    agent.message?.oneLine()?.takeIf { it.isNotBlank() },
                )
                .joinToString(" ")
        else -> null
    }

@Composable
internal fun TitleWriterRow(
    sessions: MachineSessions,
    writer: TitleWriter,
    api: TitleApi?,
    enabled: Boolean,
    interrupted: (String) -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val connection = sessions.connection
    var state by remember(connection, api) { mutableStateOf<SessionResult<TitleApiState>?>(null) }
    var editing by remember(sessions) { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    LaunchedEffect(connection, api, open, revision) {
        if (connection != null) {
            state = sessions.actions.titleApi(connection)
            if ((state as? SessionResult.Success)?.value?.keySet == true)
                sessions.serverSettings.removedTitleKey = null
        }
    }
    val status = (state as? SessionResult.Success)?.value
    val removed =
        api?.takeIf {
                sessions.serverSettings.removedTitleKey == it.endpoint && status?.keySet == false
            }
            ?.let { removedKeyNotice(it.kind) }
    val preset =
        (writer as? TitleWriter.Chosen)?.let {
            NewSessionAgent(it.agent, it.model, it.thinkingLevel)
        }
    val value =
        when (writer) {
            TitleWriter.Session -> SESSION_AGENT
            TitleWriter.Api -> listOfNotNull("Model API", api?.model?.oneLine()).joinToString(" · ")
            TitleWriter.Unknown -> "Unknown title writer"
            is TitleWriter.Chosen -> presetText(sessions, preset)
        }
    NavRow("Title writer", "title-writer", value, enabled = enabled) { open = true }
    val destination =
        when (writer) {
            TitleWriter.Api -> api?.address?.oneLine() ?: "the API address"
            TitleWriter.Unknown -> "the selected writer"
            else -> "the agent’s provider"
        }
    Caption(
        "Session text for titles, branch names, pull request text and dictation clean-up is sent to $destination.",
        Modifier.padding(horizontal = 20.dp),
    )
    val problem =
        when (writer) {
            is TitleWriter.Chosen -> {
                LaunchedEffect(connection) { connection?.let { sessions.agents.refresh(it) } }
                when (val result = sessions.agents.current(connection)) {
                    is SessionResult.Success ->
                        titleAgentProblem(result.value.find { it.id == writer.agent })
                    is SessionResult.Failure -> result.displayMessage()
                    null -> null
                }
            }
            TitleWriter.Api ->
                when {
                    api == null -> "Set up a model API connection."
                    removed != null -> null
                    api.kind == "anthropic" && status?.keySet == false -> "Anthropic needs a key."
                    status?.canWriteTitles == false -> "This connection cannot write titles."
                    else -> null
                }
            else -> null
        }
    if (problem != null)
        Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) { MessageLine(problem) }
    val detail =
        if (api == null) "Not set up"
        else {
            val kind =
                when (api.kind) {
                    "openai" -> "OpenAI"
                    "anthropic" -> "Anthropic"
                    else -> api.kind.oneLine()
                }
            val key =
                when {
                    state is SessionResult.Failure -> "Could not check the key."
                    status == null -> "Key status unknown"
                    status.keySet -> "Key set"
                    else -> "Key not set"
                }
            "$kind · ${api.model.oneLine()} · $key\n${api.address.oneLine()}"
        }
    val failed = state is SessionResult.Failure
    NavRow(
        "Model API",
        "title-api",
        if (failed) "$detail · Try again" else detail,
        enabled = enabled && state != null,
    ) {
        if (failed) revision++ else editing = true
    }
    if (failed && api == null)
        Caption("Could not read the model API settings.", Modifier.padding(horizontal = 20.dp))
    if (removed != null) Caption(removed, Modifier.padding(horizontal = 20.dp))
    if (editing)
        key(sessions) {
            TitleConnectionSheet(sessions, api, status, removed, { revision++ }, interrupted) {
                editing = false
            }
        }
    if (open) PresetSheet(sessions, preset, { open = false }, writer, api)
}

@Composable
internal fun TitleOptions(
    writer: TitleWriter,
    api: TitleApi?,
    busy: Boolean,
    failure: String?,
    save: (TitleWriter) -> Unit,
) {
    failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
    SheetGroup(Modifier.selectableGroup()) {
        SheetRow(
            SESSION_AGENT,
            "writer-session",
            chooses(writer == TitleWriter.Session, !busy) { save(TitleWriter.Session) },
            selected = writer == TitleWriter.Session,
        )
        if (api != null)
            SheetRow(
                "Model API",
                "writer-api",
                chooses(writer == TitleWriter.Api, !busy) { save(TitleWriter.Api) },
                selected = writer == TitleWriter.Api,
                detail = api.model.oneLine(),
                detailLines = 2,
            )
    }
    Group("One agent for all sessions")
}
