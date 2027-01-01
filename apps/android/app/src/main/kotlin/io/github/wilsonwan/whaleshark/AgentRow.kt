package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** What an install or sign-in of [agent] is doing, or null when there is none. */
internal fun AgentSetups.busyWords(agent: Agent): String? {
    val run = running(agent.id)
    return when {
        run?.action != SIGN_IN -> installWords(agent)
        owns(run.id) -> "Signing in…"
        else -> "Signing in on another device"
    }
}

/** The state of [agent] in words, or what its install or sign-in is doing. */
internal fun AgentSetups.words(agent: Agent) = busyWords(agent) ?: agent.status().words

@Composable
internal fun AgentStatus(agent: Agent, setups: AgentSetups) {
    val status = agent.status()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val busy = setups.busyWords(agent)
    Row(Modifier, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
            if (busy != null) {
                val working = LocalWhalesharkColors.current[ColorTokens.statusWorking]
                CircularProgressIndicator(Modifier.size(14.dp), color = working, strokeWidth = 2.dp)
                Text(busy, Modifier.testTag("agent-busy-${agent.id}"), color = working)
            } else {
                Text(
                    status.words,
                    color = LocalWhalesharkColors.current[status.color],
                )
                agent.version?.let { Text(it.oneLine(), color = muted) }
                if (agent.optionalUpdate) UpdateArrow()
            }
        }
    }
}

@Composable
internal fun UpdateArrow() {
    Text(
        "↑",
        Modifier.clearAndSetSemantics { contentDescription = "Update available" },
        color = MaterialTheme.colorScheme.primary,
    )
}

private val Agent.nextAction
    get() =
        when (state) {
            AgentState.MISSING,
            AgentState.OUTDATED -> INSTALL
            AgentState.SIGNED_OUT -> SIGN_IN
            AgentState.READY -> if (signInUnknown) SIGN_IN else INSTALL.takeIf { optionalUpdate }
            AgentState.UNKNOWN -> null
        }?.takeIf(::offers)

/** Whether the next thing to do with [agent] is to check it again. */
internal fun AgentSetups.offersCheck(agent: Agent) =
    !unsupported &&
        agent.state == AgentState.UNKNOWN &&
        running(agent.id) == null &&
        installWords(agent) == null &&
        installFailure(agent) == null &&
        agent.nextAction == null

/** Whether [AgentAction] shows something for [agent]. */
internal fun AgentSetups.offersNext(agent: Agent) =
    !unsupported &&
        (running(agent.id) != null ||
            installFailure(agent) != null ||
            agent.nextAction != null && installWords(agent) == null ||
            offersCheck(agent))

/** Looks at [agent] and its models anew, while what is known of them stays shown. */
internal fun checkAgain(sessions: MachineSessions, agent: Agent, connection: Connected) {
    sessions.agents.checkUpdates(connection)
    if (agent.models) sessions.models.checkAgain(connection, agent.id)
}

/** The one thing to do next with [agent], if there is one. */
@Composable
internal fun AgentAction(
    sessions: MachineSessions,
    agent: Agent,
    connection: Connected,
    computer: String? = null,
) {
    val on = computer?.let { " on $it" }.orEmpty()
    val setups = sessions.setups
    if (setups.unsupported) return
    val name = agent.displayName.marked()
    val run = setups.running(agent.id)
    val next = if (setups.installFailure(agent) != null) INSTALL else agent.nextAction
    when {
        run != null && run.action == INSTALL && agent.unattended ->
            IconAction(
                LineIcons.x,
                "Cancel the install of $name$on",
                "setup-cancel-${agent.id}",
                enabled = !setups.stopping(run.id),
            ) {
                setups.cancel(run)
            }
        run != null ->
            if (run.action == INSTALL || setups.owns(run.id))
                Action(
                    "Show$on",
                    "setup-watch-${agent.id}",
                    Modifier.semantics { contentDescription = "Show the setup of $name$on" },
                ) {
                    setups.watch(run)
                }
        setups.installWords(agent) != null -> Unit
        next != null -> SetupButton(setups, agent, connection, next, on)
        setups.offersCheck(agent) ->
            Action(
                "Check again$on",
                "agent-check-${agent.id}",
                Modifier.semantics { contentDescription = "Check $name again$on" },
                enabled = sessions.agents.current(connection) != null,
            ) {
                checkAgain(sessions, agent, connection)
            }
    }
}

/** What else [agent] offers, for the page that is all about it. */
@Composable
internal fun OtherAgentActions(
    setups: AgentSetups,
    agent: Agent,
    connection: Connected,
    computer: String? = null,
) {
    if (setups.unsupported || setups.words(agent) != agent.status().words) return
    val main = if (setups.installFailure(agent) != null) INSTALL else agent.nextAction
    val others = SetupAction.entries.filter { agent.offers(it) && it != main }
    if (others.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (action in others) SetupButton(
            setups,
            agent,
            connection,
            action,
            computer?.let { " on $it" }.orEmpty(),
        )
    }
}

@Composable
private fun SetupButton(
    setups: AgentSetups,
    agent: Agent,
    connection: Connected,
    action: SetupAction,
    on: String,
) {
    val context = LocalContext.current
    val install = agent.setup?.install
    val byHand = action == INSTALL && install != null && install.command == null
    val label =
        when {
            byHand -> "How to install"
            action == SIGN_IN && agent.isReady -> "Sign in again"
            action == SIGN_IN -> "Sign in"
            setups.installFailure(agent) != null -> "Try again"
            agent.updating -> "Update"
            else -> "Install"
        }
    Action(
        label + on,
        "setup-${action.wire}-${agent.id}",
        Modifier.semantics { contentDescription = "$label ${agent.displayName.marked()}$on" },
        enabled = byHand || setups.canBegin(connection, agent, action),
    ) {
        when {
            byHand -> context.openPage(checkNotNull(install).docs)
            action == INSTALL -> setups.install(connection, agent)
            else -> setups.review(connection, agent, SIGN_IN)
        }
    }
}

/**
 * Under an agent: why something did not work, and what its install will run or, closed too, the
 * details of it. [onPage] is whether [OtherAgentActions] are there as well.
 */
@Composable
internal fun AgentNote(
    setups: AgentSetups,
    agent: Agent,
    computer: String? = null,
    onPage: Boolean = false,
) {
    val prefix = computer?.let { "$it · " }.orEmpty()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val failure = setups.installFailure(agent)
    val latest = agent.release?.latestVersion
    if (onPage && agent.version != null && latest != null) {
        val version = agent.version.orEmpty().oneLine()
        Caption("Installed $version · Latest ${latest.oneLine()}")
        if (agent.optionalUpdate && setups.busyWords(agent) == null) Caption("Update available")
    }
    val run = setups.running(agent.id)?.takeIf { it.action == INSTALL && agent.unattended }
    val message =
        agent.message.takeIf {
            failure == null &&
                setups.installWords(agent) == null &&
                (agent.state != AgentState.MISSING || agent.setup?.install == null) &&
                agent.state != AgentState.SIGNED_OUT
        }
    if (message != null)
        Text(prefix + message.oneLine(), color = muted, style = MaterialTheme.typography.bodyMedium)
    if (setups.ready && !setups.unsupported && setups.running(agent.id) == null)
        agent.nextAction
            ?.let { setups.blocked(agent.id, it) }
            ?.takeIf { setups.installWords(agent) == null }
            ?.let { Text(prefix + it, color = muted, style = MaterialTheme.typography.bodyMedium) }
    if (failure != null)
        MessageLine(
            prefix +
                (failure.reason
                    ?: "${agent.displayName.marked()} was not installed. Details says more.")
        )
    run?.let { setups.error(it.id) }?.let { MessageLine(prefix + it) }
    val hasBegun =
        failure?.refused == false || agent.unattended && setups.installWords(agent) != null
    if (hasBegun || setups.offersInstall(agent, onPage))
        InstallDetails(
            agent,
            failure?.log ?: run?.let { setups.tail(it.id) }?.text.orEmpty(),
            hasBegun,
            computer?.let { " on $it" }.orEmpty(),
        )
}

@Composable
internal fun DetailsToggle(
    label: String,
    tag: String,
    open: Boolean,
    spoken: String = label,
    toggle: () -> Unit,
) {
    Row(
        Modifier.heightIn(min = touchTarget)
            .clickable(role = Role.Button, onClick = toggle)
            .testTag(tag)
            .semantics {
                stateDescription = if (open) "Open" else "Closed"
                if (spoken != label) contentDescription = spoken
            },
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(
            if (open) LineIcons.chevronDown else LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(18.dp),
            tint = muted,
        )
        Text(label, color = muted, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun InstallDetails(agent: Agent, log: String, hasBegun: Boolean, on: String) {
    val context = LocalContext.current
    var open by rememberSaveable(agent.id) { mutableStateOf(false) }
    val install = agent.setup?.install
    val command = install?.command
    val action = if (agent.updating) "Update" else "Install"
    val label = if (hasBegun) "Details" else "What will run"
    DetailsToggle(
        label,
        "install-${if (hasBegun) "details" else "command"}-${agent.id}",
        open,
        if (hasBegun) label else "$label: $action ${agent.displayName.marked()}$on",
    ) {
        open = !open
    }
    if (!open) return
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        install?.preparation?.let {
            Text(
                it.oneLine(),
                Modifier.testTag("setup-preparation"),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        ProvideTextStyle(MaterialTheme.typography.bodySmall) {
            if (command != null)
                SelectionContainer {
                    Text(
                        remember(command) { revealHidden(command) },
                        Modifier.testTag("setup-command"),
                        inlineContent = marks,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            if (log.isNotEmpty()) SetupOutput(log)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CopyButton(
                "Copy",
                "install-copy-${agent.id}",
                listOfNotNull(command, log.ifEmpty { null }).joinToString("\n\n"),
            )
            if (install != null)
                Action("Instructions", "install-docs-${agent.id}") {
                    context.openPage(install.docs)
                }
        }
    }
}
