package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionLineKind
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

private val TimelineSnapshot.isEmpty
    get() = cursor == null && items.isEmpty() && problem == null

/** Whether nothing of the conversation was read yet. */
@Composable
internal fun rememberIsEmpty(store: TimelineStore): Boolean {
    var isEmpty by remember(store) { mutableStateOf(store.snapshot.value.isEmpty) }
    LaunchedEffect(store) {
        store.snapshot.map { it.isEmpty }.distinctUntilChanged().collect { isEmpty = it }
    }
    return isEmpty
}

/** A connection that is there sooner shows the conversation without this before it. */
private const val USUAL_CONNECTION = 1000L

/** What the list still has of a conversation whose messages are only on [machine]. */
@Composable
internal fun KeptOfConversation(session: EntityData.Session, machine: String) {
    var late by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(USUAL_CONNECTION)
        late = true
    }
    if (!late) return
    val answer = session.line?.takeIf { it.kind == SessionLineKind.ANSWER }?.text
    Column(
        Modifier.fillMaxSize()
            .verticalScroll(rememberScrollState())
            .testTag("kept-of-conversation")
            .padding(horizontal = 20.dp, vertical = 12.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        if (answer != null) MessageText { Revealed(answer) }
        Text(
            if (answer == null)
                "This phone keeps no messages, so they show once $machine is connected again."
            else "The rest shows once $machine is connected again.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
