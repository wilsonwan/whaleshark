package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect

private val descriptions =
    mapOf(
        "/model" to "Choose the agent and model",
        "/side" to "Open side chat",
        "/fork" to "Start a new session from the last available answer",
        "/compact" to "Open the context controls",
    )

internal fun actionRows(actions: Set<String>, query: String): List<Suggestion> =
    descriptions.entries
        .filter { it.key in actions && it.key.drop(1).startsWith(query, ignoreCase = true) }
        .map { Suggestion(SuggestionKind.ACTION, it.key, "", it.value) }

internal val AgentChoices.canChoose
    get() =
        if (starting) !busy && agents.isNotEmpty()
        else connection != null && agent != null && (agent.models || offers.isNotEmpty())

@Composable
internal fun ComposerActions(
    input: MessageInput,
    choices: AgentChoices,
    sheet: AgentSheetState,
    side: (() -> Unit)? = null,
    fork: (() -> Unit)? = null,
    compact: (() -> Unit)? = null,
) {
    val available = choices.canChoose && (choices.starting || choices.agent?.models == true)
    DisposableEffect(input) { onDispose { input.appActions = emptyMap() } }
    SideEffect {
        input.appActions = buildMap {
            if (available) put("/model", sheet::show)
            if (side != null) put("/side", side)
            if (fork != null) put("/fork", fork)
            if (compact != null) put("/compact", compact)
        }
    }
}
