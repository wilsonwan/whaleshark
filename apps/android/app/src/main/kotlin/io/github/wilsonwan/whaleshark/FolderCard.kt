package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FolderAsk
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private const val MEANS =
    "It may read and change files there and run commands, as far as its permissions allow. " +
        "Only this thread gets the folder."
private const val STAYS = "Its permissions stay the same, so it may still ask."

/** The folder that the coordinator asks for. Of several, the one that has waited longest. */
@Composable
internal fun ColumnScope.FolderAsks(cards: ChatCards) {
    val waiting = cards.folders
    val face = waiting.find { it.stage == CardStage.OPEN } ?: waiting.firstOrNull() ?: return
    val ask = face.ask ?: return
    val folder = ask.folder ?: return
    key(face.place.key) {
        FolderCard(cards, face, ask, folder, waiting.size, Modifier.weight(1f, fill = false))
    }
}

/** Whether the keyboard leaves too little of the window for a card and the box below it. */
@Composable
private fun lowOverKeyboard(): Boolean {
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    val window = LocalWindowInfo.current.containerDpSize.height
    val low by
        remember(density, keyboard, window) {
            derivedStateOf {
                val height = keyboard.getBottom(density)
                height > 0 && window - with(density) { height.toDp() } < lowForWriting
            }
        }
    return low
}

@Composable
private fun FolderCard(
    cards: ChatCards,
    face: CardFace,
    ask: MissionAsk,
    folder: FolderAsk,
    count: Int,
    modifier: Modifier,
) {
    val key = face.place.key
    val rest = remember(cards, key) { cards.rest(key) }
    val announces = remember(cards, key) { cards.announces(key, inChat = false) }
    val title = remember(folder.title) { revealHidden(folder.title.oneLine()) }
    val only = folder.places.singleOrNull()
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    var worktree by rememberSaveable { mutableStateOf(folder.worktree) }
    val place = only ?: folder.places.find { it.path == chosen }
    val low = lowOverKeyboard()
    val focus = LocalFocusManager.current
    rest.Settles()
    SideEffect { rest.shows(face.stage to low) }
    Box(
        modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .onGloballyPositioned {
                val top = it.positionInWindow().y
                rest.placed(top, top + it.size.height, scrolls = false)
            }
            .testTag(key)
            .guarded(rest.guard)
            .semantics { isTraversalGroup = true }
    ) {
        if (face.stage == CardStage.LATER)
            return@Box LaterLine("Folder for “${folder.title.oneLine()}”") {
                cards.putAway(face, false)
            }
        if (low) return@Box FoldedLine(title.text, announces) { focus.clearFocus() }
        val live = cards.connection
        val given = cards.answers[key]
        val enabled = live != null && given?.pressed == null && !cards.desk.busy
        OpenCard(
            room = 0.dp,
            known = true,
            writing = false,
            top = {
                val session = face.thread?.session?.takeIf { !folder.starts }
                Band(
                    title.text,
                    "1 of $count".takeIf { count > 1 },
                    announces,
                    if (session == null) null else ({ cards.open(session) }),
                )
            },
            title = null,
            foot = {
                Buttons(
                    enabled,
                    place != null,
                    sending = given?.pressed != null,
                    if (live == null) null else ({ cards.putAway(face, true) }),
                ) { allows ->
                    val tree = worktree.takeIf { allows && folder.starts && place?.git == true }
                    cards.answerFolder(ask, place?.path.takeIf { allows }, tree)
                }
                PausedNote(
                    cards.machine.missions.pauses.of(cards.mission),
                    Modifier.padding(start = 18.dp, end = 12.dp, bottom = 8.dp),
                )
            },
            buttons = null,
        ) {
            Row(
                Modifier.padding(vertical = 2.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                val amber = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
                Icon(LineIcons.folder, contentDescription = null, Modifier.size(20.dp), amber)
                Text(
                    if (folder.starts) "Let this thread work in a folder?"
                    else "Let this thread work in one more folder?",
                    style = requestTitle,
                )
            }
            Explained("On ${cards.machine.name}")
            if (only != null) Path(only.path)
            else
                Column(Modifier.selectableGroup()) {
                    for ((index, one) in folder.places.withIndex()) {
                        if (index > 0) HorizontalDivider()
                        PathChoice(one.path, one.path == chosen, enabled, "folder-place-$index") {
                            chosen = one.path
                        }
                    }
                }
            Explained(if (folder.starts) MEANS else "$MEANS $STAYS")
            if (folder.starts && place?.git == true)
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = touchTarget)
                        .clip(MaterialTheme.shapes.small)
                        .toggleable(worktree, enabled, Role.Checkbox) { worktree = it }
                        .testTag("folder-worktree"),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    Checkbox(worktree, null, enabled = enabled)
                    Text("In a worktree of its own")
                }
            given?.failure?.let { MessageLine(it) }
            if (rest.guard.covered) MessageLine(COVERED)
        }
    }
}

/** The thread that is to get the folder. With [open] a press shows it. */
@Composable
private fun Band(title: String, place: String?, announces: Boolean, open: (() -> Unit)?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .testTag("folder-thread")
            .clearAndSetSemantics {
                contentDescription =
                    listOfNotNull("Folder for the thread $title", place).joinToString()
                heading()
                if (announces) liveRegion = LiveRegionMode.Polite
                if (open != null) {
                    role = Role.Button
                    onClick("Open the thread") {
                        open()
                        true
                    }
                }
            }
            .heightIn(min = touchTarget)
            .padding(horizontal = 18.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.messageSquare, contentDescription = null, Modifier.size(16.dp), muted)
        Text(
            title,
            Modifier.weight(1f),
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
        if (place != null) Text(place, color = muted, maxLines = 1, style = quietText)
    }
    HorizontalDivider()
}

@Composable
private fun Path(path: String, modifier: Modifier = Modifier) =
    Text(
        remember(path) { revealHidden(path) },
        modifier,
        fontFamily = FontFamily.Monospace,
        inlineContent = marks,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun PathChoice(
    path: String,
    selected: Boolean,
    enabled: Boolean,
    tag: String,
    choose: () -> Unit,
) =
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .clip(MaterialTheme.shapes.small)
            .selectable(selected, enabled, Role.RadioButton, onClick = choose)
            .testTag(tag)
            .padding(vertical = 6.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        RadioButton(selected, null, enabled = enabled)
        Path(path, Modifier.weight(1f))
    }

@Composable
private fun Buttons(
    enabled: Boolean,
    isChosen: Boolean,
    sending: Boolean,
    later: (() -> Unit)?,
    answer: (allows: Boolean) -> Unit,
) =
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 6.dp),
        Arrangement.SpaceBetween,
    ) {
        Action("No", "folder-no", enabled = enabled) { answer(false) }
        Row(Modifier, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            if (later != null) QuietButton("Later", "card-later", later)
            Action(
                "Allow once",
                "folder-allow",
                Modifier.semantics {
                    if (sending) stateDescription = "Sending the answer."
                    else if (!isChosen) stateDescription = "Choose a folder first."
                },
                enabled = enabled && isChosen,
                look = Look.FILLED,
            ) {
                answer(true)
            }
        }
    }

/** All that the keyboard leaves room for. A press puts the keyboard away, which shows the card. */
@Composable
private fun FoldedLine(title: String, announces: Boolean, open: () -> Unit) =
    Surface(
        Modifier.fillMaxWidth(),
        boxShape,
        LocalLookColors.current.box,
        border = BorderStroke(requestEdge, requestEdgeColor),
    ) {
        Row(
            Modifier.clickable(role = Role.Button, onClick = open)
                .testTag("folder-folded")
                .semantics(mergeDescendants = true) {
                    stateDescription = false.words
                    if (announces) liveRegion = LiveRegionMode.Polite
                }
                .heightIn(min = touchTarget)
                .padding(horizontal = 18.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            val amber = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
            Icon(LineIcons.folder, contentDescription = null, Modifier.size(18.dp), amber)
            Text(
                "Folder for “$title”",
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = quietText,
            )
        }
    }
