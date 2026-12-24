package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.SetupAction.SIGN_IN
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot

/** The turn [end] that a conversation ends with, and the [message] that its turn was for. */
internal class MendableEnd(
    val id: String,
    val end: ItemContent.TurnEnd,
    val message: ItemContent.User,
)

/**
 * Null unless the conversation ends with a turn that failed for want of a sign-in or of the
 * project's trust. Null too when the agent began that turn itself.
 */
internal fun TimelineSnapshot.mendableEnd(): MendableEnd? {
    val last = items.lastOrNull()?.takeUnless { detached } ?: return null
    val end = last.content as? ItemContent.TurnEnd ?: return null
    if (end.signedOut == null && !end.untrusted) return null
    val message = items.lastOrNull { it.content.beginsTurn }?.content as? ItemContent.User
    return message?.let { MendableEnd(last.id, end, it) }
}

/** What to do about a turn that failed because no one is signed in to [agentId]. */
@Composable
internal fun SignedOutActions(
    machine: MachineSessions,
    agentId: String,
    session: String,
    message: ItemContent.User,
    connected: Boolean,
) {
    val state by machine.link.state.collectAsState()
    val connection = (state as? MachineState.Connected)?.takeIf { connected }
    val setups = machine.setups
    LaunchedEffect(connection) {
        if (connection != null) {
            setups.open()
            machine.agents.refresh(connection, fresh = true)
        }
    }
    val agent = machine.agents.listed(connection)?.find { it.id == agentId }
    val ready = agent?.isReady == true
    val signsIn = agent != null && agent.offers(SIGN_IN) && !setups.unsupported
    val openAgent = LocalOpenAgent.current
    val controls = machine.composer?.takeIf { it.id == session }
    FlowRow(
        Modifier.padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (agent != null && connection != null && !ready) {
            if (signsIn)
                Action(
                    "Sign in",
                    "signed-out-sign-in",
                    Modifier.semantics {
                        contentDescription = "Sign in to ${agent.displayName.marked()}"
                    },
                    enabled = setups.canBegin(connection, agent, SIGN_IN),
                    look = Look.FILLED,
                ) {
                    setups.review(connection, agent, SIGN_IN, session)
                }
            else if (openAgent != null)
                Action("Open Agents", "signed-out-agent") {
                    openAgent(machine.machineId, agentId)
                }
        }
        Action(
            "Send again",
            "send-again",
            enabled = connection != null && controls?.busy(Operation.AGAIN) == false,
            look = if (ready) Look.FILLED else Look.OUTLINED,
        ) {
            if (connection != null) controls?.sendAgain(connection, message)
        }
    }
    if (signsIn && !ready && setups.ready)
        setups.blocked(agentId, SIGN_IN)?.let {
            Text(
                it,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
}

/** What the agent itself said about a turn that failed, closed at first. */
@Composable
internal fun OwnWords(words: String) {
    var open by rememberSaveable { mutableStateOf(false) }
    DetailsToggle("Details", "signed-out-details", open) { open = !open }
    if (open)
        CompositionLocalProvider(
            LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant
        ) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) { Revealed(words) }
        }
}
