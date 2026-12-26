package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.protocol.ForgeComment
import io.github.wilsonwan.whaleshark.protocol.ForgeReview
import io.github.wilsonwan.whaleshark.protocol.ForgeThread
import io.github.wilsonwan.whaleshark.protocol.PullDetail
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** One entry of the Activity of a pull request, in the order things happened. */
internal sealed interface ActivityEntry {
    val key: String
    val at: Long?

    /** Commits one person pushed one after another, shown as one quiet line. */
    data class Pushed(val login: String, val count: Int, override val at: Long) : ActivityEntry {
        override val key
            get() = "pushed-$at-$login"
    }

    data class Reviewed(val index: Int, val review: ForgeReview) : ActivityEntry {
        val login = review.author?.login ?: "ghost"
        override val at = review.submittedAt
        override val key = "reviewed-$index-$at-$login"
    }

    data class Said(val comment: ForgeComment) : ActivityEntry {
        override val key
            get() = "comment-${comment.id}"

        override val at
            get() = comment.createdAt
    }

    data class Discussed(val thread: ForgeThread) : ActivityEntry {
        override val key
            get() = "thread-${thread.id}"

        override val at
            get() = thread.comments.firstOrNull()?.createdAt
    }

    /** The reviews still asked for, with [you] when the signed-in person is one of them. */
    data class Asked(val logins: List<String>, val you: Boolean) : ActivityEntry {
        override val key
            get() = "asked"

        override val at: Long?
            get() = null
    }
}

/**
 * The Activity of [pull] with its [comments]: commits, reviews, comments and review threads by
 * time, then the reviews still asked for. A thread with no comment goes before everything else.
 */
internal fun activityEntries(
    pull: PullDetail,
    comments: List<ForgeComment>,
    login: String?,
): List<ActivityEntry> {
    val pushed = mutableListOf<ActivityEntry.Pushed>()
    for (commit in pull.commits.sortedBy { it.committedAt }) {
        val who = commit.author?.login ?: "ghost"
        val last = pushed.lastOrNull()
        if (last != null && last.login == who)
            pushed[pushed.lastIndex] = last.copy(count = last.count + 1, at = commit.committedAt)
        else pushed += ActivityEntry.Pushed(who, 1, commit.committedAt)
    }
    val timed =
        pushed +
            pull.reviews.mapIndexed(ActivityEntry::Reviewed) +
            comments.map(ActivityEntry::Said) +
            pull.threads.map(ActivityEntry::Discussed)
    val asked = pull.requestedReviewers.map { it.login }
    return timed.sortedBy { it.at ?: Long.MIN_VALUE } +
        listOfNotNull(
            asked
                .takeIf { it.isNotEmpty() }
                ?.let { ActivityEntry.Asked(it - setOfNotNull(login), login in it) }
        )
}

internal fun ActivityEntry.Reviewed.words() =
    when (review.state) {
        "approved" -> "approved these changes"
        "changes-requested" -> "asked for changes"
        "dismissed" -> "had a review dismissed"
        "commented" -> "commented"
        else -> "reviewed"
    }

internal fun ActivityEntry.Asked.words() =
    when {
        you && logins.isEmpty() -> "Your review is requested"
        you -> "Your review is requested, and from ${logins.joinToString()}"
        else -> "Review requested from ${logins.joinToString()}"
    }

private val personColors =
    with(ColorTokens) {
        listOf(
            project1,
            project2,
            project3,
            project4,
            project5,
            project6,
            project7,
            project8,
            project9,
            project10,
            project11,
            project12,
        )
    }

private fun personColor(login: String) =
    personColors[(login.hashCode().toUInt() % 12u).toInt()].light

/** A round mark with the first letter of [login], in that person's colour. */
@Composable
internal fun PersonMark(login: String, size: Dp = 20.dp) {
    Box(
        Modifier.size(size).clip(CircleShape).background(personColor(login)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            tileLetter(login),
            color = ColorTokens.projectFg.light,
            fontSize = (size.value * 0.45f).sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

/** Who said something and how long ago, above what they said. */
@Composable
internal fun PersonLine(login: String, at: Long, now: Long, note: String? = null) {
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        PersonMark(login, 22.dp)
        Row(Modifier.weight(1f), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            Text(
                remember(login) { forgeLine(login) },
                Modifier.weight(1f, fill = false),
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
            )
            if (note != null)
                Text(
                    note,
                    Modifier.weight(1f, fill = false),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 12.sp,
                )
        }
        Text(ago(at, now), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
    }
}

/** A quiet line of the Activity: a small mark, who, what they did, and how long ago. */
@Composable
internal fun QuietLine(
    icon: ImageVector,
    login: String?,
    words: String,
    at: Long?,
    now: Long,
    tag: String,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 4.dp, vertical = 6.dp)
            .semantics(mergeDescendants = true) {}
            .testTag(tag),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, Modifier.size(16.dp), tint = muted)
        Text(
            remember(login, words) {
                revealHidden(
                    (if (login == null) words else "${login.oneLine()} $words").forgePlain()
                )
            },
            Modifier.weight(1f),
            inlineContent = marks,
            color = muted,
            fontSize = 14.sp,
        )
        if (at != null) Text(ago(at, now), color = muted, fontSize = 12.sp)
    }
}

/** The top of a review thread: its file and lines in code type, and whether it is still open. */
@Composable
internal fun ThreadHeading(
    path: String,
    where: String,
    state: ForgeState,
    modifier: Modifier,
    clickLabel: String,
    onClick: () -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClickLabel = clickLabel, role = Role.Button, onClick = onClick)
            .then(modifier)
            .padding(horizontal = 15.dp, vertical = 10.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.file, contentDescription = null, Modifier.size(16.dp), tint = muted)
        Text(
            remember(path, where, muted) {
                buildAnnotatedString {
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp)) {
                        append(fileLabel(path))
                    }
                    if (where.isNotEmpty())
                        withStyle(SpanStyle(color = muted)) { append("  $where") }
                }
            },
            Modifier.weight(1f),
            inlineContent = marks,
            fontSize = 13.sp,
        )
        Text(state.words, color = state.tint(), fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}

/** The place in the bar for a new comment: opens the comment form, like a field that is empty. */
@Composable
internal fun CommentField(enabled: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(colors.surfaceContainerHigh)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(start = 18.dp, end = 14.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "Add a comment",
            Modifier.weight(1f),
            color = colors.onSurfaceVariant.copy(alpha = if (enabled) 1f else 0.6f),
            fontSize = 15.sp,
        )
        Icon(
            LineIcons.arrowUp,
            contentDescription = null,
            Modifier.size(20.dp),
            tint = colors.onSurfaceVariant,
        )
    }
}
