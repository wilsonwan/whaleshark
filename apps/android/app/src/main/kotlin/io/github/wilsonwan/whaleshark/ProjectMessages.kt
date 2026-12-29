package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ApprovalSubject
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MISSION_MESSAGES
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome

/** The title of a request. In that of a message, the name of the other project leads to it. */
@Composable
internal fun shownTitle(ask: Ask): AnnotatedString {
    val title = remember(ask.title) { revealHidden(ask.title) }
    val target = (ask.details as? RequestDetails.Approval)?.message ?: return title
    val connection = ask.request?.connection ?: return title
    val open = LocalProjectDoors.current?.mission?.invoke(connection, target.mission)
    val name = remember(target) { revealHidden(target.title).text }
    val start = title.text.lastIndexOf(name)
    if (open == null || start < 0) return title
    val place = AnnotatedString.Range(target.mission, start, start + name.length)
    return title.withLinks(listOf(place to { open() }), MaterialTheme.colorScheme.primary)
}

/** The message that a yes sends, to the letter, and what the yes means. */
@Composable
internal fun MessageAsked(details: RequestDetails.Approval) {
    MessageWords(details)
    details.reason?.let { Explained(it) }
}

@Composable
internal fun MessageWords(details: RequestDetails.Approval) {
    val words = (details.subject as? ApprovalSubject.ToolCall)?.input ?: return
    Surface(
        Modifier.fillMaxWidth().testTag("request-message"),
        MaterialTheme.shapes.medium,
        MaterialTheme.colorScheme.surfaceContainerHighest,
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Text(
                "Message",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelMedium,
            )
            Column(
                Modifier.heightIn(max = tallestSubject)
                    .testTag("request-message-words")
                    .verticalScroll(rememberScrollState())
            ) {
                ProvideTextStyle(MaterialTheme.typography.bodyLarge) { Revealed(words) }
            }
        }
    }
}

/** What became of a request to write to another project, or null for any other record. */
internal fun ItemContent.Request.messageAnswer(): String? {
    val asked = details as? RequestDetails.Approval ?: return null
    val name = asked.message?.title ?: return null
    val answer = choice?.takeIf { outcome == RequestOutcome.ANSWERED } ?: return null
    if (!answer.allows) return "You did not allow the message to $name"
    return when (asked.choices.find { it.label == answer.label && it.allows }?.id) {
        "once" -> "You allowed the message to $name once"
        "always" -> "You allowed messages with $name for good"
        else -> null
    }
}

/** Saves at once, unlike the rest of the form it stands in. */
@Composable
internal fun MessagesSwitch(source: HomeSource, desk: MissionDesk) {
    val mission = desk.detail?.mission ?: return
    val allowed = mission.projectMessages ?: return
    val connection = source.connected
    if (connection != null && MISSION_MESSAGES !in connection.features) return
    SwitchRow(
        "Messages with other projects",
        "project-messages",
        allowed,
        "You are asked before a message is sent. Turning this off also forgets what you always allowed.",
        enabled = connection != null && !desk.busy && mission.archivedAt == null,
        change = desk::allowMessages,
    )
}
