package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FilesStay
import io.github.wilsonwan.whaleshark.protocol.GoesBack
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LostFilesAnswer
import io.github.wilsonwan.whaleshark.protocol.MessagePoint
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** What can be done from the messages of the open conversation, with the ids of the messages. */
internal class MessageActions(
    val points: Map<String, MessagePoint>,
    /** Null while the box is taken by something else. */
    val edit: ((String, ItemContent.User) -> Unit)?,
    val goBack: (String, ItemContent.User) -> Unit,
    val copy: (String) -> Unit,
)

internal val LocalMessageActions = staticCompositionLocalOf<MessageActions?> { null }

@Composable
internal fun rememberMessageActions(
    state: GoingBackState,
    controls: ComposerState?,
    session: EntityData.Session,
    folderArchived: Boolean,
    connection: Connected?,
    newest: String?,
    switchId: String?,
): MessageActions? {
    var points by remember(state, switchId) { mutableStateOf(emptyMap<String, MessagePoint>()) }
    LaunchedEffect(
        state,
        connection,
        session.state,
        session.agent,
        session.archivedAt,
        session.wentBack,
        newest,
        switchId,
    ) {
        if (connection != null && newest != null) state.load(connection)?.let { points = it }
    }
    val editable = controls != null && (controls.canEdit || controls.replacing != null)
    return remember(
        state,
        controls,
        points,
        editable,
        connection,
        session.archivedAt,
        folderArchived,
    ) {
        if (connection == null || points.isEmpty() || session.archivedAt != null) null
        else
            MessageActions(
                if (folderArchived) points.mapValues { it.value.copy(copy = false) } else points,
                if (editable) controls::editSent else null,
                { item, message ->
                    val keeps = points[item]?.goBack != GoesBack.FILES
                    state.goBack(
                        item,
                        message,
                        points.keys,
                        if (keeps) LostFilesAnswer.Keep else null,
                    )
                },
                state::copy,
            )
    }
}

private val FilesStay.words
    get() =
        when (this) {
            FilesStay.NO_REPOSITORY -> "this folder is not in a Git repository"
            FilesStay.TOO_OLD -> "copies are kept for the last 30 days and 50 turns"
            FilesStay.NOT_KEPT -> "there is no copy of them from before this message"
            FilesStay.OTHER_FOLDER -> "the session worked in another folder then"
            FilesStay.TRUST_CHANGED -> "the trust in this folder has changed since"
        }

private val MessagePoint.filesLine
    get() =
        if (goBack == GoesBack.FILES) "Also undoes the changes to files"
        else "The files stay as they are" + filesStay?.let { ": ${it.words}" }.orEmpty()

private class MessageChoice(
    val label: String,
    val icon: ImageVector,
    val tag: String,
    val detail: String? = null,
    val detailWraps: Boolean = false,
    val act: () -> Unit,
)

/** A message of the person, with a menu that opens when it is held. */
@Composable
internal fun OwnMessageMenu(
    id: String,
    message: ItemContent.User,
    actions: MessageActions,
    prompt: Boolean,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val keeper = LocalPromptKeeper.current.takeIf { prompt && message.text.isNotEmpty() }
    var open by remember { mutableStateOf(false) }
    val choices =
        remember(id, message, actions, context, keeper) {
            buildList {
                if (message.text.isNotEmpty())
                    add(
                        MessageChoice("Copy", LineIcons.copy, "message-copy") {
                            context.copyText(message.text)
                        }
                    )
                val point = actions.points[id]
                val edit = actions.edit
                if (point?.edit == true && edit != null)
                    add(
                        MessageChoice("Edit and send again", LineIcons.pencil, "message-edit") {
                            edit(id, message)
                        }
                    )
                if (point?.goBack != null)
                    add(
                        MessageChoice(
                            "Go back to here",
                            LineIcons.history,
                            "message-go-back",
                            point.filesLine,
                            detailWraps = point.filesStay != null,
                        ) {
                            actions.goBack(id, message)
                        }
                    )
                if (point?.copy == true)
                    add(
                        MessageChoice(
                            "New session from here",
                            LineIcons.messageSquarePlus,
                            "message-new-session",
                        ) {
                            actions.copy(id)
                        }
                    )
                if (keeper != null)
                    add(
                        MessageChoice("Save as prompt", LineIcons.bookBookmark, "keep-prompt") {
                            keeper.keep(message.text)
                        }
                    )
            }
        }
    if (choices.isEmpty()) return content()
    Box(
        Modifier.pointerInput(Unit) { detectTapGestures(onLongPress = { open = true }) }
            .semantics {
                onLongClick("Show what can be done") {
                    open = true
                    true
                }
                customActions = choices.map {
                    CustomAccessibilityAction(it.label) {
                        it.act()
                        true
                    }
                }
            }
    ) {
        content()
        RoundMenu(open, { open = false }) {
            for (choice in choices) MenuItem(
                choice.label,
                choice.icon,
                choice.tag,
                choice.detail,
                detailWraps = choice.detailWraps,
            ) {
                open = false
                choice.act()
            }
        }
    }
}

/** The end of a conversation that went back. */
@Composable
internal fun WentBackLine(enabled: Boolean, archived: Boolean, undo: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth().heightIn(min = touchTarget).testTag("went-back"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            LineIcons.history,
            contentDescription = null,
            Modifier.padding(end = 8.dp).size(18.dp),
            tint = muted,
        )
        Text(
            "Went back",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = muted,
            style = quietText,
        )
        Text(" ·", Modifier.clearAndSetSemantics {}, color = muted, style = quietText)
        TextButton(
            undo,
            Modifier.heightIn(min = touchTarget).testTag("undo-went-back"),
            enabled && !archived,
        ) {
            Text("Undo")
        }
        if (archived) Text("Unarchive to undo.", color = muted, style = quietText)
    }
}

/** Names files that would lose changes of uncertain origin. */
@Composable
internal fun LostFilesDialog(question: LostFilesQuestion, dismiss: () -> Unit) {
    CoverConversation()
    val lost = question.lost
    AlertDialog(
        onDismissRequest = dismiss,
        modifier = Modifier.testTag("lost-files"),
        title = { Text("Whaleshark cannot tell who made these changes") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                Arrangement.spacedBy(8.dp),
            ) {
                Text("These files change too, and what was done in them goes away:")
                for (path in lost.paths) Text(
                    revealHidden(path),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                )
                if (lost.more > 0) Text("and ${lost.more} more")
            }
        },
        confirmButton = {
            Action(
                if (question.undoes) "Undo" else "Go back",
                "change-files",
                look = Look.FILLED,
            ) {
                question.answer(LostFilesAnswer.Change(lost.token))
            }
        },
        dismissButton = {
            Action("Keep all files as they are", "keep-files") {
                question.answer(LostFilesAnswer.Keep)
            }
        },
    )
}

/** Says in the box that the next message takes the place of an earlier one. */
@Composable
internal fun ReplacesLine(enabled: Boolean, stop: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = 18.dp, top = 4.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "Takes the place of your earlier message and all that came after it",
            Modifier.weight(1f).testTag("replaces").semantics {
                liveRegion = LiveRegionMode.Polite
            },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = quietText,
        )
        IconAction(LineIcons.x, "Stop editing", "stop-replacing", enabled = enabled, onClick = stop)
    }
}
