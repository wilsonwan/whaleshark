package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AwaySession
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.QuestionAnswer
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val LocalQuestionSessions = compositionLocalOf<QuestionSessions?> { null }

internal class QuestionSessions(
    private val directory: DirectorySnapshot,
    thread: EntityData.Session?,
    private val open: (String) -> Unit,
) {
    private val coordinator = thread?.let(directory::coordinatorOf)

    @Composable
    fun result(id: String, action: String): QuestionResult? {
        val away = remember(id) { AwaySession.ofSender(id) }
        val sender =
            if (away != null) away.sender("an agent")
            else {
                val session = directory.session(id)?.let(directory::sessionRow) ?: return null
                Sender(session.title) { open(id) }
            }
        val name =
            when {
                away == null && id == coordinator -> "the coordinator"
                sender.name == id || sender.name == away?.session -> "an agent"
                else -> revealHidden(sender.name).text
            }
        return QuestionResult("$action by $name", sender.open)
    }
}

internal class QuestionResult(val words: String, val open: (() -> Unit)? = null)

@Composable
internal fun ItemContent.Request.questionResult(): QuestionResult? {
    if (details !is RequestDetails.Questions) return null
    val action =
        when (outcome) {
            RequestOutcome.ANSWERED -> "Answered"
            RequestOutcome.DISMISSED -> "Dismissed"
            else -> return null
        }
    val by = answeredBy ?: return QuestionResult("You ${action.lowercase()}")
    val id = by.session
    val result = if (id == null) null else LocalQuestionSessions.current?.result(id, action)
    return result ?: QuestionResult("$action by an agent")
}

@Composable
internal fun QuestionRecord(
    index: Int,
    question: Question,
    answer: QuestionAnswer?,
    item: String?,
    pictures: SessionPictures?,
) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Column(
        Modifier.fillMaxWidth().testTag("record-question-$index").semantics {
            isTraversalGroup = true
        },
        Arrangement.spacedBy(6.dp),
    ) {
        question.header?.let {
            Text(it, color = colors.onSurfaceVariant, style = type.labelMedium)
        }
        Text(
            question.title,
            Modifier.semantics { heading() },
            style = type.titleMedium,
            color = if (question.piDialog != null) colors.onSurfaceVariant else colors.onSurface,
        )
        if (answer != null)
            Column(
                Modifier.fillMaxWidth()
                    .testTag("record-answer-$index")
                    .background(colors.surfaceContainerHighest, MaterialTheme.shapes.medium)
                    .padding(12.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                Text("Answer", color = colors.onSurfaceVariant, style = type.labelMedium)
                for (label in answer.chosen) Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
                    Text(label, style = type.bodyLarge)
                }
                answer.written?.let { Text(it, style = type.bodyLarge) }
                AnswerAttachments(answer.attachments, item, pictures)
            }
    }
}

@Composable
internal fun QuestionAttribution(result: QuestionResult, close: () -> Unit) {
    val open = result.open
    val colors = MaterialTheme.colorScheme
    if (open == null)
        return Text(
            result.words,
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge,
        )
    Row(
        Modifier.clip(MaterialTheme.shapes.small)
            .clickable(onClickLabel = "Open session", role = Role.Button) {
                close()
                open()
            }
            .heightIn(min = touchTarget),
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            result.words,
            Modifier.weight(1f, fill = false),
            color = colors.primary,
            style = MaterialTheme.typography.labelLarge,
        )
        Icon(
            LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(16.dp),
            colors.primary,
        )
    }
}
