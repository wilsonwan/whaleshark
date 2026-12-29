package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ForgeDetail
import io.github.wilsonwan.whaleshark.protocol.ForgeIssue
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.ForgeRow
import io.github.wilsonwan.whaleshark.protocol.ForgeRun
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** A state as a row shows it: a mark, words and a colour, or the muted text colour without one. */
internal data class ForgeState(val icon: ImageVector, val words: String, val color: ColorToken?)

/** Whether it only waits for someone to merge it, by the rule of the desktop app. */
internal fun ForgePull.ready(asked: Boolean = false) =
    state == "open" &&
        (mergeable == "clean" || mergeable == "unstable") &&
        mergeCaveats(asked).isEmpty()

/** What still speaks against merging, though the forge allows it. [asked] is for your review. */
internal fun ForgePull.mergeCaveats(asked: Boolean = false) =
    listOfNotNull(
        "Waits for your yes".takeIf { checks.waitsForApproval },
        "Checks failed".takeIf { checks.summary == "failed" && !checks.waitsForApproval },
        "Checks are running".takeIf { checks.summary == "pending" },
        "A review is needed".takeIf { review == "required" },
        "Changes asked for".takeIf { review == "changes-requested" },
        "Your review is asked for".takeIf { asked },
    )

/** What a pull request is. An open one has a colour only when it is ready to merge. */
internal fun ForgePull.pullState(asked: Boolean, waiting: Boolean = false) =
    pullBadge(!waiting && ready(asked))

private fun ForgePull.pullBadge(ready: Boolean) =
    ForgeState(
        pullIcon(state),
        when (state) {
            "merged" -> "Merged"
            "closed" -> "Closed"
            "draft" -> "Draft"
            else -> if (ready) "Ready to merge" else "Open"
        },
        when (state) {
            "merged" -> ColorTokens.githubMerged
            "closed" -> ColorTokens.githubClosed
            else -> ColorTokens.githubOpen.takeIf { ready }
        },
    )

/** What the row of a pull request says about it: the one state that matters most. */
internal fun ForgePull.forgeState(asked: Boolean = false): ForgeState =
    when {
        state == "merged" || state == "closed" || ready(asked) -> pullState(asked)
        mergeable == "conflicting" ->
            ForgeState(LineIcons.triangleAlert, "Conflicts", ColorTokens.statusError)
        checks.waitsForApproval -> taskState("completed", "needs-action")
        checks.summary == "failed" ->
            ForgeState(LineIcons.circleAlert, "Checks failed", ColorTokens.statusError)
        review == "changes-requested" ->
            ForgeState(LineIcons.triangleAlert, "Changes asked", ColorTokens.statusApprBadgeFg)
        state == "open" && review == "required" ->
            ForgeState(LineIcons.circleDot, "Review needed", ColorTokens.statusApprBadgeFg)
        checks.summary == "pending" ->
            ForgeState(LineIcons.clock, "Checks running", ColorTokens.statusWorking)
        review == "approved" ->
            ForgeState(LineIcons.circleCheck, "Approved", ColorTokens.statusDone)
        else -> pullState(asked)
    }

internal fun ForgeRun.forgeState(): ForgeState = taskState(status, result)

private fun issueState(state: String, reason: String?) =
    when {
        state == "open" -> ForgeState(LineIcons.circleDot, "Open", ColorTokens.githubOpen)
        reason == "not-planned" ->
            ForgeState(LineIcons.circleSlash, "Closed as not planned", ColorTokens.githubMerged)
        else -> ForgeState(LineIcons.circleCheck, "Closed", ColorTokens.githubMerged)
    }

/** What the state of a row asks for or tells, or null for one that is over or only open. */
private fun ForgeRow.news(asked: Boolean): ForgeState? =
    when (this) {
        is ForgePull ->
            forgeState(asked).takeIf { (state == "open" || state == "draft") && it.words != "Open" }
        is ForgeRun -> forgeState()
        is ForgeIssue,
        is ForgeDetail -> null
    }

internal fun ForgeRow.kind(asked: Boolean = false): ForgeState =
    when (this) {
        is ForgePull -> pullState(asked)
        is ForgeIssue -> issueState(state, stateReason)
        is ForgeDetail -> issueState(state, stateReason)
        is ForgeRun -> forgeState()
    }

internal const val PREVIOUS_DATA = "Showing previous data"

internal fun ForgeRow.rowTitle() = forgeLine(title)

internal fun ForgeRow.rowFacts() = forgeLine(facts().joinToString(" · "))

private fun ForgeRow.facts(): List<String> =
    when (this) {
        is ForgePull -> listOf("#$number", author?.login ?: "ghost")
        is ForgeIssue ->
            listOfNotNull(
                "#$number",
                author?.login ?: "ghost",
                comments.takeIf { it > 0 }?.let { if (it == 1L) "1 comment" else "$it comments" },
            )
        is ForgeDetail -> listOf("#$number", author?.login ?: "ghost")
        is ForgeRun -> listOfNotNull("#$number", workflow, branch)
    }

@Composable
internal fun ForgeState.tint(): Color =
    color?.let { LocalWhalesharkColors.current[it] } ?: MaterialTheme.colorScheme.onSurfaceVariant

@Composable
private fun ForgeRow.line(asked: Boolean, previous: Boolean): AnnotatedString {
    val news = news(asked)
    val color = news?.tint() ?: Color.Unspecified
    return remember(this, news, color, previous) {
        buildAnnotatedString {
            append(rowFacts())
            if (news != null) {
                append(" · ")
                withStyle(SpanStyle(color)) { append(news.words) }
            }
            if (previous) append(" · $PREVIOUS_DATA")
        }
    }
}

@Composable
internal fun ForgeItem(
    entry: ForgeEntry,
    badge: String?,
    now: Long,
    modifier: Modifier = Modifier,
    /** Whether it is ticked, or null while it has no box. */
    ticked: Boolean? = null,
) {
    val row = entry.row
    val colors = MaterialTheme.colorScheme
    val mark = row.kind(entry.withholdReady)
    val isIssue = row is ForgeIssue || row is ForgeDetail
    Row(
        modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        val room = Modifier.padding(start = 4.dp).size(20.dp)
        if (ticked != null) TickBox(ticked, room.testTag("forge-box-${row.key}"))
        else
            Icon(
                mark.icon,
                contentDescription = mark.words.takeIf { isIssue },
                room,
                tint = mark.tint(),
            )
        Column(Modifier.weight(1f)) {
            Text(
                remember(row) { row.rowTitle() },
                inlineContent = marks,
                maxLines = maxOf(2, rowLines()),
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.Start),
            ) {
                Text(
                    row.line(entry.withholdReady, entry.previous),
                    Modifier.testTag("forge-line"),
                    inlineContent = marks,
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    ago(row.updatedAt, now),
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (badge != null)
                Text(badge, color = colors.primary, style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun TickBox(ticked: Boolean, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(6.dp)
    Box(
        if (ticked) modifier.background(colors.primary, shape)
        else modifier.border(1.5.dp, colors.onSurfaceVariant, shape),
        Alignment.Center,
    ) {
        if (ticked)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(14.dp),
                tint = colors.onPrimary,
            )
    }
}

private fun ForgePull.extraBadges(): List<ForgeState> = buildList {
    when (checks.summary) {
        "passed" -> add(ForgeState(LineIcons.circleCheck, "Checks passed", ColorTokens.statusDone))
        "failed" ->
            if (checks.waitsForApproval) add(taskState("completed", "needs-action"))
            else add(ForgeState(LineIcons.circleAlert, "Checks failed", ColorTokens.statusError))
        "pending" -> add(ForgeState(LineIcons.clock, "Checks running", null))
    }
    when (review) {
        "approved" -> add(ForgeState(LineIcons.circleCheck, "Approved", ColorTokens.statusDone))
        "changes-requested" ->
            add(
                ForgeState(
                    LineIcons.triangleAlert,
                    "Changes requested",
                    ColorTokens.statusApprBadgeFg,
                )
            )
        "required" ->
            add(ForgeState(LineIcons.triangleAlert, "Review needed", ColorTokens.statusApprBadgeFg))
    }
    if (state == "open" || state == "draft")
        when (mergeable) {
            "conflicting" ->
                add(ForgeState(LineIcons.triangleAlert, "Conflicts", ColorTokens.statusError))
            "behind" -> add(ForgeState(LineIcons.gitBranch, "Behind $base", null))
            "blocked" -> add(ForgeState(LineIcons.lockKeyhole, "Blocked", null))
        }
    if (autoMerge) add(ForgeState(LineIcons.zap, "Merges automatically", null))
}

private fun ForgeRow.details(): String =
    when (this) {
        is ForgePull -> "#$number · ${author?.login ?: "ghost"} · $head into $base"
        is ForgeIssue -> "#$number · ${author?.login ?: "ghost"} · ${plural(comments, "comment")}"
        is ForgeDetail -> "#$number · ${author?.login ?: "ghost"} · ${plural(comments, "comment")}"
        is ForgeRun ->
            listOfNotNull(
                    "#$number",
                    workflow,
                    branch,
                    event,
                    actor?.login,
                    "attempt $attempt".takeIf { attempt > 1 },
                )
                .joinToString(" · ")
    }

private fun plural(count: Long, word: String) = if (count == 1L) "1 $word" else "$count ${word}s"

private val ForgeRow.labelNames
    get() =
        when (this) {
            is ForgePull -> labels.map { it.name }
            is ForgeIssue -> labels.map { it.name }
            is ForgeDetail -> labels.map { it.name }
            is ForgeRun -> emptyList()
        }

/** The top of an item's page: its kind, title, facts, states and labels. */
@Composable
internal fun ForgeHeader(row: ForgeRow, now: Long, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    val kind = if (row is ForgePull) row.pullBadge(ready = false) else row.kind()
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(
                kind.icon,
                contentDescription = null,
                Modifier.padding(top = 4.dp).size(24.dp),
                tint = kind.tint(),
            )
            Text(
                remember(row.title) { revealHidden(row.title.forgePlain()) },
                Modifier.weight(1f),
                inlineContent = marks,
                style = MaterialTheme.typography.titleLarge,
            )
        }
        val counts = LocalWhalesharkColors.current
        Text(
            buildAnnotatedString {
                append(revealHidden(row.details().forgePlain().oneLine()))
                if (row is ForgePull) {
                    append(" · ")
                    if (row.additions > 0)
                        withStyle(SpanStyle(counts[ColorTokens.diffAddFg])) {
                            append("+${row.additions} ")
                        }
                    if (row.deletions > 0)
                        withStyle(SpanStyle(counts[ColorTokens.diffDelFg])) {
                            append("−${row.deletions} ")
                        }
                    append("in ${plural(row.changedFiles, "file")}")
                }
                append(" · updated ${ago(row.updatedAt, now)}")
            },
            inlineContent = marks,
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Badge(kind)
            if (row is ForgePull) for (badge in row.extraBadges()) Badge(badge)
            for (name in row.labelNames) Badge(
                ForgeState(LineIcons.circle, name.forgePlain(), null)
            )
        }
    }
}

@Composable
private fun Badge(state: ForgeState) {
    val tint = state.tint()
    Row(
        Modifier.clip(CircleShape)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        Icon(state.icon, contentDescription = null, Modifier.size(14.dp), tint = tint)
        Text(
            remember(state.words) { revealHidden(state.words.oneLine()) },
            inlineContent = marks,
            color = if (state.color == null) MaterialTheme.colorScheme.onSurface else tint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

/** A heading between the parts of an item's page. */
@Composable
internal fun ForgeHeading(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier.padding(top = 12.dp, bottom = 2.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.primary,
        style = MaterialTheme.typography.titleSmall,
    )

/** Named facts of an item, one to a line, the name muted. */
@Composable
internal fun ForgeFacts(facts: List<Pair<String, String>>) {
    Column(Modifier.padding(top = 4.dp), Arrangement.spacedBy(4.dp)) {
        for ((name, value) in facts) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                name,
                Modifier.width(96.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            Text(
                remember(value) { forgeLine(value) },
                Modifier.weight(1f),
                inlineContent = marks,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** Who wrote a comment or review and when, with an optional muted note. */
@Composable
internal fun ForgeByline(author: String, at: Long, note: String? = null) {
    val time = rememberTimeWords()
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            remember(author) { forgeLine(author) },
            inlineContent = marks,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            listOfNotNull(time.dated(at), note).joinToString(" · ", prefix = " · "),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
internal fun ForgeQuiet(text: String) =
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
