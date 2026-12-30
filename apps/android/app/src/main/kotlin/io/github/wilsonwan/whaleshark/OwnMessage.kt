package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.first

internal val ItemContent.isOwnMessage
    get() = this is ItemContent.User && from == null && automatic == null && news == null

internal fun TimelineSnapshot.containsOwnMessage(place: SessionPlace) =
    place.above == null &&
        !place.mark &&
        items.any { it.seq == place.seq && it.id == place.item && it.content.isOwnMessage }

/** The places of the messages the person typed: not those of another session or of Whaleshark. */
internal fun List<ConversationRow>.ownMessages(): List<Int> = indices.filter { place ->
    this[place].part == RowPart.ITEM && this[place].item.content.isOwnMessage
}

/** Searches contiguous pages from the latest one, stopping if the live conversation changes. */
internal suspend fun TimelineStore.lastOwnMessage(): SessionPlace? {
    var page = snapshot.first {
        it.problem != null ||
            (it.current || it.detached) && !it.restoringHistory && !it.loadingOlder
    }
    val cursor = page.cursor ?: return null
    while (page.cursor == cursor && (page.current || page.detached) && page.problem == null) {
        val boundary = page.pageBoundary ?: return null
        val message = page.items.lastOrNull { it.seq >= boundary && it.content.isOwnMessage }
        if (message != null) return SessionPlace(session, message.id, message.seq)
        if (!page.older) return null
        loadOlder()
        page = snapshot.first { !it.loadingOlder }
        if ((page.pageBoundary ?: return null) >= boundary) return null
    }
    return null
}

/**
 * Goes to the own message that is next above the view. It is null when none is, or when another own
 * message is in view. It loads the message first when the conversation held here starts after it.
 */
@Composable
internal fun rememberWayToOwnMessage(
    list: LazyListState,
    rows: List<ConversationRow>,
    store: TimelineStore,
    state: TimelineSnapshot,
    canFetch: Boolean,
    showEarlier: () -> Unit,
): (() -> Unit)? {
    val own = remember(rows) { rows.ownMessages() }
    val notLoaded = canFetch && own.isEmpty()
    val above by
        remember(list, own) {
            derivedStateOf {
                val first = list.firstVisibleItemIndex
                val last = list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: first
                if (own.any { it in first..last }) null else own.lastOrNull { it < first }
            }
        }
    val hidden by remember(list) { derivedStateOf { list.canScrollBackward } }
    var seeking by remember(store) { mutableStateOf(false) }
    LaunchedEffect(
        seeking,
        rows,
        notLoaded,
        state.loadingOlder,
        state.pageBoundary,
        state.problem,
    ) {
        if (!seeking || state.loadingOlder) return@LaunchedEffect
        if (notLoaded && state.problem == null) store.loadOlder()
        else {
            seeking = false
            own.lastOrNull()?.let { list.requestScrollToItem(it) }
        }
    }
    val place = above
    return when {
        place != null -> ({ list.requestScrollToItem(place) })
        notLoaded && hidden -> ({
                showEarlier()
                seeking = true
            })
        else -> null
    }
}

private const val YOUR_MESSAGE = "Your message"

/** Where the picture of the last of the four buttons under an answer ends. */
private val answerActionsEnd = touchTarget * 4 - (touchTarget - iconSize) / 2

/** Has only its arrow where its words would lie on the buttons under the answer beside it. */
@Composable
internal fun OwnMessageButton(go: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val style = MaterialTheme.typography.labelLarge
    val measurer = rememberTextMeasurer()
    val room = LocalWindowInfo.current.containerDpSize.width
    val words =
        with(LocalDensity.current) { measurer.measure(YOUR_MESSAGE, style).size.width.toDp() }
    val narrow = room - words < answerActionsEnd + iconSize + 50.dp
    HeaderSurface(
        go,
        Modifier.heightIn(min = touchTarget),
        Modifier.testTag("own-message").semantics {
            role = Role.Button
            if (narrow) contentDescription = YOUR_MESSAGE
        },
        true,
        CircleShape,
        colors.surfaceContainerHighest,
        colors.onSurface,
    ) {
        Row(
            if (narrow) Modifier.padding(horizontal = (touchTarget - iconSize) / 2)
            else Modifier.padding(start = 12.dp, end = 16.dp),
            Arrangement.spacedBy(6.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.arrowUp, contentDescription = null, Modifier.size(iconSize))
            if (!narrow) Text(YOUR_MESSAGE, maxLines = 1, style = style)
        }
    }
}
