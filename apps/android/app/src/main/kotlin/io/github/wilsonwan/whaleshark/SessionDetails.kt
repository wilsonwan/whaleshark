package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.LimitChoice
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

/**
 * The facts of a session, with how full its context is and what is left of its agent's limits. It
 * [close]s by itself once the context is compacted.
 */
@Composable
internal fun ColumnScope.SessionDetails(
    row: SessionRow,
    machine: String,
    sessions: MachineSessions?,
    agent: Agent?,
    controls: ComposerState?,
    close: () -> Unit,
) {
    val session = row.session
    val connection = sessions?.connection
    val usage = row.contextUsage(agent)
    val compacts = controls?.takeIf { agent?.compact == true }
    if (compacts != null && agent != null) {
        val leave by rememberUpdatedState(close)
        DisposableEffect(compacts, agent.id) {
            compacts.showContext(agent.id)
            onDispose { compacts.showContext(null) }
        }
        LaunchedEffect(compacts, agent.id) {
            snapshotFlow { compacts.contextFor }.first { it != agent.id }
            leave()
        }
    }
    var limits by remember(sessions, session.agent) { mutableStateOf(emptyList<LimitWindow>()) }
    var open by remember(sessions, session.agent) { mutableStateOf(false) }
    val reset = limitReset(limits)
    LaunchedEffect(sessions, connection, session.agent, reset) {
        if (sessions == null || connection == null) return@LaunchedEffect
        var pendingReset = reset
        while (true) {
            val read = sessions.actions.usageLimits(connection, refresh = false)
            if (read !is SessionResult.Success) break
            val entry = read.value.find { it.agent == session.agent }
            limits = entry?.limits?.windows.orEmpty()
            open = entry?.choice == LimitChoice.OPEN
            if (entry?.state != LimitState.WAITING) {
                if (entry?.stillBefore(pendingReset) != true) break
                pendingReset = null
            }
            delay(USAGE_SCAN_PAUSE_MS)
        }
    }
    val muted = LocalWhalesharkColors.current[ColorTokens.textMuted]
    val now = maxOf(reset ?: 0L, System.currentTimeMillis())
    val time = rememberTimeWords()
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
            .testTag("details")
    ) {
        if (usage != null || compacts != null)
            Part { ContextPart(usage, session, agent, compacts, connection) }
        if (limits.isNotEmpty())
            Part("limits") {
                for (window in limits) LimitPart(session.agent, window, now, muted)
            }
        val chooseLimits = LocalOpenLimits.current
        if (limits.isEmpty() && open && chooseLimits != null && sessions != null)
            Box(Modifier.testTag("limits-choice")) {
                Detail(
                    "Plan limits",
                    "Choose whether to read them",
                    {
                        close()
                        chooseLimits(sessions.machineId, session.agent)
                    },
                )
            }
        Detail("State", row.status.words)
        val doors = LocalProjectDoors.current
        val openProject = {
            close()
            doors?.project?.invoke(sessions?.machineId.orEmpty(), session.project)
            Unit
        }
        Detail("Folder", row.project, openProject.takeIf { doors != null && sessions != null })
        Detail("Connection", machine)
        Detail("Agent", row.agentName(sessions?.agents))
        session.model?.let { Detail("Model", it) }
        session.thinkingLevel?.let { Detail("Thinking level", it) }
        row.folder?.let { Folder(it) }
        session.mode?.let { Detail("Permission mode", it.modeName()) }
        Detail("Created", time.dated(session.created))
        Detail("Last activity", time.dated(session.lastActivity))
    }
}

/** The context as far as [agent] reports it, which an agent not known yet is taken to do. */
internal fun SessionRow.contextUsage(agent: Agent?) =
    session.context.takeIf { agent?.contextUsage != false }

@Composable
private fun Part(tag: String = "context-part", content: @Composable ColumnScope.() -> Unit) =
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(tag),
        Arrangement.spacedBy(8.dp),
        content = content,
    )
