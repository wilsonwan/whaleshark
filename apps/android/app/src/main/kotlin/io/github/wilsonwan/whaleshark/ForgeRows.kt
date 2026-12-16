package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

/** What the row of a pull request says about it: the one state that matters most. */
internal fun ForgePull.forgeState(): ForgeState =
    when {
        state == "merged" -> ForgeState(LineIcons.gitMerge, "Merged", ColorTokens.githubMerged)
        state == "closed" -> ForgeState(LineIcons.circleX, "Closed", ColorTokens.githubClosed)
        mergeable == "conflicting" ->
            ForgeState(LineIcons.triangleAlert, "Conflicts", ColorTokens.statusError)
        checks.summary == "failed" ->
            ForgeState(LineIcons.circleAlert, "Checks failed", ColorTokens.statusError)
        review == "changes-requested" ->
            ForgeState(LineIcons.triangleAlert, "Changes asked", ColorTokens.statusApprBadgeFg)
        state == "open" && review == "required" ->
            ForgeState(LineIcons.circleDot, "Review needed", ColorTokens.statusApprBadgeFg)
        checks.summary == "pending" ->
            ForgeState(LineIcons.clock, "Checks running", ColorTokens.statusWorking)
        state == "open" && mergeable == "clean" ->
            ForgeState(LineIcons.gitMerge, "Ready to merge", ColorTokens.statusDone)
        review == "approved" ->
            ForgeState(LineIcons.circleCheck, "Approved", ColorTokens.statusDone)
        state == "draft" -> ForgeState(LineIcons.pencil, "Draft", null)
        else -> ForgeState(LineIcons.gitPullRequest, "Open", null)
    }

internal fun ForgeRun.forgeState(): ForgeState = taskState(status, result)

private fun openOrClosed(state: String) =
    if (state == "open") ForgeState(LineIcons.circleDot, "Open", ColorTokens.githubOpen)
    else ForgeState(LineIcons.circleCheck, "Closed", ColorTokens.githubMerged)

/** The mark at the start of a row and the state at the end of its second line. */
private fun ForgeRow.marks(): Pair<ForgeState, ForgeState?> =
    when (this) {
        is ForgePull -> {
            val kind =
                when (state) {
                    "merged" -> ForgeState(LineIcons.gitMerge, "", ColorTokens.githubMerged)
                    "closed" -> ForgeState(LineIcons.gitPullRequest, "", ColorTokens.githubClosed)
                    "draft" -> ForgeState(LineIcons.gitPullRequest, "", null)
                    else -> ForgeState(LineIcons.gitPullRequest, "", ColorTokens.githubOpen)
                }
            kind to forgeState()
        }
        is ForgeIssue -> openOrClosed(state).let { it to it.takeIf { state != "open" } }
        is ForgeDetail -> openOrClosed(state).let { it to it.takeIf { state != "open" } }
        is ForgeRun -> forgeState() to forgeState()
    }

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

/**
 * A row of a pull request, an issue or a run: what it is, its title, age and state. With [lead] the
 * row starts with it, as the project icon, and the kind mark moves to the second line.
 */
@Composable
internal fun ForgeItem(
    row: ForgeRow,
    now: Long,
    modifier: Modifier = Modifier,
    lead: (@Composable () -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val (kind, state) = row.marks()
    Row(
        modifier.padding(horizontal = 20.dp, vertical = 10.dp),
        Arrangement.spacedBy(if (lead == null) 14.dp else 13.dp),
        if (lead == null) Alignment.Top else Alignment.CenterVertically,
    ) {
        if (lead != null) lead()
        else
            Box(Modifier.padding(top = 2.dp).size(24.dp), contentAlignment = Alignment.Center) {
                Icon(kind.icon, contentDescription = null, Modifier.size(22.dp), tint = kind.tint())
            }
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    remember(row) { row.rowTitle() },
                    Modifier.weight(1f),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style =
                        if (lead == null) MaterialTheme.typography.bodyLarge
                        else MaterialTheme.typography.bodyLarge.copy(fontSize = 15.5.sp),
                    fontWeight = if (lead == null) FontWeight.SemiBold else FontWeight.Medium,
                )
                Text(
                    ago(row.updatedAt, now),
                    Modifier.padding(start = 10.dp),
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Row(
                Modifier.fillMaxWidth(),
                Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (lead != null)
                    Icon(
                        kind.icon,
                        contentDescription = null,
                        Modifier.size(15.dp),
                        tint = kind.tint(),
                    )
                Text(
                    remember(row) { row.rowFacts() },
                    Modifier.weight(1f),
                    inlineContent = marks,
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (state != null) StateWords(state)
            }
        }
    }
}

@Composable
private fun StateWords(state: ForgeState) {
    val tint = state.tint()
    Row(
        Modifier.widthIn(max = 200.dp).padding(start = 10.dp).testTag("forge-state"),
        Arrangement.spacedBy(5.dp),
        Alignment.CenterVertically,
    ) {
        Icon(state.icon, contentDescription = null, Modifier.size(16.dp), tint = tint)
        Text(
            state.words,
            color = tint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

private fun ForgePull.badges(): List<ForgeState> = buildList {
    add(
        when (state) {
            "merged" -> ForgeState(LineIcons.gitMerge, "Merged", ColorTokens.githubMerged)
            "closed" -> ForgeState(LineIcons.circleX, "Closed", ColorTokens.githubClosed)
            "draft" -> ForgeState(LineIcons.pencil, "Draft", null)
            else -> ForgeState(LineIcons.gitPullRequest, "Open", ColorTokens.githubOpen)
        }
    )
    when (checks.summary) {
        "passed" -> add(ForgeState(LineIcons.circleCheck, "Checks passed", ColorTokens.statusDone))
        "failed" -> add(ForgeState(LineIcons.circleAlert, "Checks failed", ColorTokens.statusError))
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
            "clean" -> add(ForgeState(LineIcons.gitMerge, "Ready to merge", ColorTokens.statusDone))
        }
    if (autoMerge) add(ForgeState(LineIcons.zap, "Merges automatically", null))
}

private fun ForgeRow.badges(): List<ForgeState> =
    when (this) {
        is ForgePull -> badges()
        is ForgeIssue -> listOf(openOrClosed(state))
        is ForgeDetail -> listOf(openOrClosed(state))
        is ForgeRun -> listOf(forgeState())
    }

private fun ForgeRow.details(): String =
    when (this) {
        is ForgePull ->
            "#$number · ${author?.login ?: "ghost"} · $head into $base · " +
                "+$additions −$deletions in $changedFiles files"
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
    val (kind, _) = row.marks()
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
        Text(
            revealHidden(
                (row.details() + " · updated " + ago(row.updatedAt, now)).forgePlain().oneLine()
            ),
            inlineContent = marks,
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (badge in row.badges()) Badge(badge)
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
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            remember(author) { forgeLine(author) },
            inlineContent = marks,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            listOfNotNull(forgeDate(at), note).joinToString(" · ", prefix = " · "),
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
