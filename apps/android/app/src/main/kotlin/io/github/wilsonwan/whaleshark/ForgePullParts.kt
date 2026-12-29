package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.forge.Browser
import io.github.wilsonwan.whaleshark.forge.CheckFollow
import io.github.wilsonwan.whaleshark.forge.ForgeStore
import io.github.wilsonwan.whaleshark.forge.PullTab
import io.github.wilsonwan.whaleshark.forge.mergeProblem
import io.github.wilsonwan.whaleshark.protocol.ForgeCheck
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.LogEnd
import io.github.wilsonwan.whaleshark.protocol.PullDetail
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** One line of the status card of a pull request: where it stands, in plain words. */
internal data class PullStatusLine(val state: ForgeState, val title: String, val detail: String)

private fun finishedWords(at: Long, now: Long): String {
    val age = ago(at, now)
    return when {
        age == "now" -> "Finished just now"
        ' ' in age -> "Finished on $age"
        else -> "Finished $age ago"
    }
}

/** How long [this] check ran, when it has finished and the server sent both times. */
internal fun ForgeCheck.took(): String? {
    val start = startedAt ?: return null
    val end = completedAt ?: return null
    return duration((end - start).coerceAtLeast(0))
}

/**
 * Where the checks of [pull] stand. With [finishedSince], the detail of failed or passed checks
 * says how long ago the last of them finished, when the server sent the times.
 */
internal fun checksLine(pull: PullDetail, finishedSince: Long? = null): PullStatusLine {
    val finished = finishedSince?.let { now ->
        pull.checks
            .takeIf { all -> all.isNotEmpty() && all.all { it.completedAt != null } }
            ?.maxOf { checkNotNull(it.completedAt) }
            ?.let { finishedWords(it, now) }
    }
    val checks = pull.checks
    val held = checks.filter { it.result == "needs-action" }
    val failed = checks.filter { it.state == "failed" && it.result != "needs-action" }
    val pending = checks.count { it.state == "pending" }
    val total = checks.size
    return when {
        checks.any { it.state !in setOf("passed", "failed", "pending", "skipped") } ->
            PullStatusLine(
                ForgeState(LineIcons.clock, "", null),
                "Unrecognized check status",
                "See the full list on GitHub",
            )
        pull.truncated -> {
            val counts = pull.summary.checks.counts
            PullStatusLine(
                checkState(pull.summary.checks.summary),
                "${counts.passed} passed, ${counts.failed} failed",
                "${counts.pending} running, ${counts.skipped} skipped · Showing $total checks",
            )
        }
        total == 0 -> PullStatusLine(checkState("skipped"), "No checks", "No checks reported")
        checks.all { it.state == "skipped" } ->
            PullStatusLine(checkState("skipped"), "Checks skipped", "$total skipped")
        failed.isNotEmpty() ->
            PullStatusLine(
                checkState("failed"),
                if (total == 1) "The check failed" else "${failed.size} of $total checks failed",
                finished
                    ?: failed.singleOrNull()?.took()?.let { "${failed.single().name}, after $it" }
                    ?: failed.joinToString { it.name },
            )
        held.isNotEmpty() ->
            PullStatusLine(
                taskState("completed", "needs-action"),
                "Waits for your yes",
                held.joinToString { it.name },
            )
        pending > 0 ->
            PullStatusLine(
                ForgeState(LineIcons.clock, "", ColorTokens.statusWorking),
                if (pending == 1) "1 check is running" else "$pending checks are running",
                "${checks.count { it.state == "passed" }} of $total passed so far",
            )
        else ->
            PullStatusLine(
                checkState("passed"),
                if (total == 1) "The check passed" else "All $total checks passed",
                finished
                    ?: checks
                        .count { it.state == "skipped" }
                        .let {
                            if (it > 0) "$it skipped" else ""
                        },
            )
    }
}

/** Where the review of [pull] stands for [login]. */
internal fun reviewLine(pull: PullDetail, login: String?): PullStatusLine {
    val approvals =
        pull.reviews.filter { it.state == "approved" }.mapNotNull { it.author?.login }.distinct()
    val asked = pull.asks(login)
    val approved =
        if (approvals.isEmpty()) "No one has approved yet"
        else "Approved by ${approvals.joinToString()}"
    return when {
        asked ->
            PullStatusLine(
                ForgeState(LineIcons.needsYou, "", ColorTokens.statusApprBadgeFg),
                "Your review is requested",
                approved,
            )
        pull.summary.review == "changes-requested" ->
            PullStatusLine(
                ForgeState(LineIcons.triangleAlert, "", ColorTokens.statusApprBadgeFg),
                "Changes were asked for",
                approved,
            )
        pull.summary.review == "approved" ->
            PullStatusLine(checkState("passed"), "Approved", approved)
        pull.summary.review == "required" ->
            PullStatusLine(
                ForgeState(LineIcons.circleDot, "", ColorTokens.statusApprBadgeFg),
                "A review is needed",
                pull.requestedReviewers
                    .takeIf { it.isNotEmpty() }
                    ?.let { "Waiting for ${it.joinToString { p -> p.login }}" } ?: approved,
            )
        pull.summary.review == null ->
            PullStatusLine(ForgeState(LineIcons.circle, "", null), "No review required", approved)
        else ->
            PullStatusLine(
                ForgeState(LineIcons.circle, "", null),
                "Review requirements unknown",
                approved,
            )
    }
}

internal fun PullDetail.asks(login: String?) =
    login != null && requestedReviewers.any { it.login == login }

internal fun PullDetail.waitingFor(): Int? {
    val index = chain.indexOfFirst { it.number == summary.number }
    return chain.take(index.coerceAtLeast(0)).lastOrNull { it.state != "merged" }?.number
}

/** Whether [pull] can be merged, and if not, what stands in the way. */
internal fun mergeLine(pull: PullDetail, login: String? = null): PullStatusLine {
    val summary = pull.summary
    val caveats =
        summary.mergeCaveats(asked = pull.asks(login)) +
            listOfNotNull(pull.waitingFor()?.let { "Base PR #$it is unmerged" })
    val base = summary.base
    val blocked = ForgeState(LineIcons.lockKeyhole, "", null)
    return when (summary.state) {
        "merged" ->
            PullStatusLine(
                ForgeState(LineIcons.gitMerge, "", ColorTokens.githubMerged),
                "Merged",
                "Into $base",
            )
        "closed" ->
            PullStatusLine(
                ForgeState(LineIcons.gitPullRequestClosed, "", ColorTokens.githubClosed),
                "Closed",
                "Not merged",
            )
        "draft" ->
            PullStatusLine(
                ForgeState(LineIcons.pencil, "", null),
                "Still a draft",
                "Mark it ready before merging",
            )
        else ->
            when (summary.mergeable) {
                "clean",
                "unstable" ->
                    if (caveats.isEmpty())
                        PullStatusLine(
                            ForgeState(LineIcons.gitMerge, "", ColorTokens.githubOpen),
                            "Ready to merge",
                            if (summary.mergeable == "clean") "Nothing blocks it"
                            else "Some checks did not pass, but they are not required",
                        )
                    else
                        PullStatusLine(
                            ForgeState(LineIcons.gitMerge, "", null),
                            "Can be merged",
                            caveats.joinToString(". "),
                        )
                "conflicting" ->
                    PullStatusLine(
                        ForgeState(LineIcons.triangleAlert, "", ColorTokens.statusError),
                        "Conflicts with $base",
                        "Resolve the conflicts first",
                    )
                "behind" ->
                    PullStatusLine(
                        blocked,
                        "Behind $base",
                        "Bring in the latest changes from $base",
                    )
                "blocked" -> {
                    val needs =
                        listOfNotNull(
                            "an approval".takeIf { summary.review != "approved" },
                            "passing checks".takeIf { summary.checks.summary != "passed" },
                        )
                    PullStatusLine(
                        blocked,
                        "Merging is blocked",
                        if (needs.isEmpty()) "A rule of the repository stops it"
                        else "Needs ${needs.joinToString(" and ")}",
                    )
                }
                "unknown" if pull.mergeProblem() == null ->
                    PullStatusLine(
                        ForgeState(LineIcons.clock, "", null),
                        "Open",
                        "Press Merge to check whether it can merge",
                    )
                else ->
                    PullStatusLine(
                        ForgeState(LineIcons.clock, "", null),
                        "Checking whether it can merge",
                        "Try again in a moment",
                    )
            }
    }
}

/** The title block of a pull request: title, state, author, age, branches and size. */
@Composable
internal fun PullHeader(
    pull: ForgePull,
    state: ForgeState,
    now: Long,
    modifier: Modifier = Modifier,
) {
    val colors = MaterialTheme.colorScheme
    Column(modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp, bottom = 4.dp)) {
        Text(
            remember(pull.title) { revealHidden(pull.title.forgePlain()) },
            inlineContent = marks,
            fontSize = 21.sp,
            lineHeight = 27.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Row(
            Modifier.padding(top = 11.dp),
            Arrangement.spacedBy(7.dp),
            Alignment.CenterVertically,
        ) {
            Row(
                Modifier.clip(CircleShape)
                    .background(colors.surfaceContainerHighest)
                    .padding(start = 8.dp, top = 4.dp, end = 10.dp, bottom = 4.dp),
                Arrangement.spacedBy(5.dp),
                Alignment.CenterVertically,
            ) {
                Icon(
                    state.icon,
                    contentDescription = null,
                    Modifier.size(15.dp),
                    tint = state.tint(),
                )
                Text(
                    state.words,
                    color = state.tint(),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            val author = pull.author?.login ?: "ghost"
            PersonMark(author)
            Text(
                remember(author) { forgeLine(author) },
                Modifier.weight(1f, fill = false),
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontSize = 14.sp,
            )
            Text("· ${ago(pull.updatedAt, now)}", color = colors.onSurfaceVariant, fontSize = 14.sp)
        }
        Row(
            Modifier.padding(top = 11.dp),
            Arrangement.spacedBy(7.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.gitBranch,
                contentDescription = null,
                Modifier.size(15.dp),
                tint = colors.onSurfaceVariant,
            )
            Text(
                remember(pull.head, pull.base) { branches(pull.head, pull.base) },
                Modifier.weight(1f),
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                color = colors.onSurfaceVariant,
                fontSize = 13.sp,
            )
            if (pull.additions > 0)
                Text(
                    "+${pull.additions}",
                    color = LocalWhalesharkColors.current[ColorTokens.statusDone],
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            if (pull.deletions > 0)
                Text(
                    "−${pull.deletions}",
                    color = LocalWhalesharkColors.current[ColorTokens.statusError],
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
        }
    }
}

private fun branches(head: String, base: String) = buildAnnotatedString {
    val code = SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp)
    withStyle(code) { append(revealHidden(head.forgePlain())) }
    append(" into ")
    withStyle(code) { append(revealHidden(base.forgePlain())) }
}

/** The tabs of a pull request, with an underline under the chosen one. */
@Composable
internal fun PullTabs(
    selected: PullTab,
    activity: Int,
    files: Long,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    choose: (PullTab) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Column(modifier.fillMaxWidth().background(colors.surfaceBright)) {
        Row(Modifier.padding(start = 20.dp, end = 20.dp), Arrangement.spacedBy(22.dp)) {
            for (tab in PullTab.entries) {
                val count =
                    when (tab) {
                        PullTab.Overview -> null
                        PullTab.Activity -> activity.toLong()
                        PullTab.Files -> files
                    }
                val on = tab == selected
                val line = colors.primary
                Row(
                    Modifier.heightIn(min = 48.dp)
                        .drawBehind {
                            if (on) {
                                val height = 2.5.dp.toPx()
                                drawRect(
                                    line,
                                    Offset(0f, size.height - height),
                                    Size(size.width, height),
                                )
                            }
                        }
                        .clickable(enabled = enabled, role = Role.Tab) { choose(tab) }
                        .semantics { this.selected = on }
                        .testTag("pull-$tab")
                        .padding(top = 10.dp, bottom = 11.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    Text(
                        tab.name,
                        color = if (on) colors.onSurface else colors.onSurfaceVariant,
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    if (count != null && count > 0)
                        Text(" $count", color = colors.onSurfaceVariant, fontSize = 12.5.sp)
                }
            }
        }
        HorizontalDivider()
    }
}

/** A rounded card of lines, as the status card of a pull request. */
@Composable
internal fun ForgeCard(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Column(
        modifier
            .padding(vertical = 6.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
    ) {
        content()
    }
}

/** A line of a [ForgeCard]: a mark, two lines of words, and a chevron when it opens something. */
@Composable
internal fun CardLine(
    line: PullStatusLine,
    tag: String,
    modifier: Modifier = Modifier,
    open: Boolean? = null,
    divided: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    if (divided) HorizontalDivider()
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 60.dp)
            .then(
                if (onClick == null) Modifier
                else
                    Modifier.clickable(role = Role.Button, onClick = onClick).foldable(open) {
                        onClick()
                    }
            )
            .padding(horizontal = 15.dp, vertical = 12.dp)
            .testTag(tag),
        Arrangement.spacedBy(13.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            line.state.icon,
            contentDescription = null,
            Modifier.size(22.dp),
            tint = line.state.tint(),
        )
        Column(Modifier.weight(1f)) {
            Text(
                remember(line.title) { revealHidden(line.title.forgePlain()) },
                inlineContent = marks,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
            )
            if (line.detail.isNotEmpty())
                Text(
                    remember(line.detail) { forgeLine(line.detail) },
                    Modifier.padding(top = 2.dp),
                    inlineContent = marks,
                    color = colors.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 13.sp,
                )
        }
        if (onClick != null)
            Icon(
                if (open == null) LineIcons.chevronRight else LineIcons.chevronDown,
                contentDescription = null,
                Modifier.size(18.dp).rotate(if (open == true) 180f else 0f),
                tint = colors.onSurfaceVariant,
            )
    }
}

/** The last lines of a failed job's log, up to its last error, when the server sends them. */
@Composable
private fun LogEnding(store: ForgeStore, job: String) {
    var end by remember(store, job) { mutableStateOf<LogEnd?>(null) }
    LaunchedEffect(store, job) { end = store.logEnd(job) }
    val lines = end?.lines?.takeLast(6).orEmpty()
    if (lines.isEmpty()) return
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.padding(start = 47.dp, end = 16.dp, bottom = 6.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHighest)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .semantics(mergeDescendants = true) {}
            .testTag("check-excerpt"),
        Arrangement.spacedBy(2.dp),
    ) {
        for (line in lines) Text(
            remember(line) { fileLabel(line.text) },
            inlineContent = marks,
            color = muted,
            fontFamily = FontFamily.Monospace,
            fontSize = 11.5.sp,
            softWrap = false,
        )
    }
}

/** A check inside the opened checks line: its mark and name, opening its run. */
@Composable
internal fun CheckRow(check: ForgeCheck, tag: String, enabled: Boolean, open: (() -> Unit)?) {
    val held = check.result == "needs-action"
    val state = if (held) taskState("completed", check.result) else checkState(check.state)
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 44.dp)
            .then(
                if (open == null) Modifier
                else Modifier.clickable(enabled = enabled, onClick = open)
            )
            .padding(start = 18.dp, end = 16.dp, top = 7.dp, bottom = 7.dp)
            .testTag(tag),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Icon(state.icon, contentDescription = null, Modifier.size(17.dp), tint = state.tint())
        Text(
            remember(check.name) { forgeLine(check.name) },
            Modifier.weight(1f),
            inlineContent = marks,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            fontSize = 14.sp,
        )
        Text(
            if (held) state.words else check.took() ?: state.words,
            color = if (held) state.tint() else MaterialTheme.colorScheme.onSurfaceVariant,
            fontSize = 13.sp,
        )
    }
}

@Composable
internal fun PullHeading(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier.padding(start = 20.dp, top = 14.dp, end = 20.dp, bottom = 6.dp).semantics {
            heading()
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        fontSize = 13.sp,
        fontWeight = FontWeight.Medium,
    )

/**
 * Tells TalkBack that a line opens and folds, and whether it is open now; null when it does not.
 */
internal fun Modifier.foldable(open: Boolean?, toggle: () -> Unit) =
    if (open == null) this
    else
        semantics {
            if (open)
                collapse {
                    toggle()
                    true
                }
            else
                expand {
                    toggle()
                    true
                }
        }

/** Lets a part of a padded list reach [by] further on both sides. */
internal fun Modifier.bleed(by: androidx.compose.ui.unit.Dp) = layout { measurable, constraints ->
    val extra = (by * 2).roundToPx()
    val width =
        if (constraints.hasBoundedWidth) constraints.maxWidth + extra else constraints.maxWidth
    val placeable = measurable.measure(constraints.copy(minWidth = width, maxWidth = width))
    layout(constraints.constrainWidth(placeable.width - extra), placeable.height) {
        placeable.place(-by.roundToPx(), 0)
    }
}

/**
 * The Overview of a pull request: one card for checks, review and merging, then the way to fix a
 * failing check. [fix] fills Start a session with the words given and never sends them.
 */
internal fun LazyListScope.overviewItems(
    store: ForgeStore,
    view: Browser,
    pull: PullDetail,
    enabled: Boolean,
    folded: MutableMap<String, Boolean>,
    canStart: Boolean,
    fix: (String) -> Unit,
) {
    val sorted =
        pull.checks.sortedBy { if (it.state == "failed") 0 else if (it.state == "passed") 2 else 1 }
    val failed = sorted.filter { it.state == "failed" && it.result != "needs-action" }
    item(key = "status-card", contentType = "card") {
        val now = remember(pull) { System.currentTimeMillis() }
        val open = folded["checks"] ?: false
        val passedOpen = folded["passed"] ?: false
        ForgeCard(Modifier.bleed(4.dp)) {
            CardLine(
                checksLine(pull, now.takeIf { open }),
                "status-checks",
                open = open,
                onClick = if (sorted.isEmpty()) null else ({ folded["checks"] = !open }),
            )
            if (open) {
                val first = failed.firstOrNull { it.run != null && it.job != null }
                sorted.forEachIndexed { i, check ->
                    if (check.state != "passed" || passedOpen) {
                        val inApp =
                            check.run != null &&
                                (check.job != null || check.result == "needs-action")
                        CheckRow(
                            check,
                            if (inApp) "check-$i" else "check-url-$i",
                            enabled || !inApp,
                            if (inApp) ({ store.check(check) }) else githubOpener(check.url),
                        )
                        if (check === first) LogEnding(store, checkNotNull(first.job))
                    }
                }
                if (first != null)
                    Row(
                        Modifier.padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 8.dp),
                        Arrangement.spacedBy(8.dp),
                    ) {
                        Action(
                            "Open log",
                            "check-log",
                            Modifier.weight(1f),
                            enabled = enabled,
                            look = Look.TONAL,
                        ) {
                            store.check(first, CheckFollow.LOG)
                        }
                        Action(
                            "Rerun failed",
                            "check-rerun",
                            Modifier.weight(1f),
                            enabled = enabled,
                            look = Look.TONAL,
                        ) {
                            store.check(first, CheckFollow.RERUN)
                        }
                    }
                val passed = sorted.count { it.state == "passed" }
                if (passed > 0)
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .clickable(role = Role.Button) { folded["passed"] = !passedOpen }
                            .foldable(passedOpen) { folded["passed"] = !passedOpen }
                            .padding(start = 18.dp, end = 16.dp, top = 7.dp, bottom = 10.dp)
                            .testTag("checks-passed"),
                        Arrangement.spacedBy(12.dp),
                        Alignment.CenterVertically,
                    ) {
                        val state = checkState("passed")
                        Icon(
                            state.icon,
                            contentDescription = null,
                            Modifier.size(17.dp),
                            tint = state.tint(),
                        )
                        Text(
                            "$passed passed",
                            Modifier.weight(1f),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 14.sp,
                        )
                        Text(
                            if (passedOpen) "Hide" else "Show",
                            color = MaterialTheme.colorScheme.primary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                if (pull.truncated)
                    Text(
                        "Showing ${pull.checks.size} checks. More on GitHub.",
                        Modifier.padding(horizontal = 18.dp, vertical = 6.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 13.sp,
                    )
            }
            CardLine(reviewLine(pull, view.login), "status-review", divided = true) {
                store.section(PullTab.Activity)
            }
            CardLine(
                mergeLine(pull, view.login),
                "status-merge",
                Modifier.semantics(mergeDescendants = true) {},
                divided = true,
            )
        }
    }
    if (canStart && failed.isNotEmpty() && pull.summary.state in setOf("open", "draft"))
        item(key = "status-fix", contentType = "card") {
            ForgeCard(Modifier.bleed(4.dp)) {
                CardLine(
                    PullStatusLine(
                        ForgeState(LineIcons.wrench, "", ColorTokens.statusWorking),
                        if (failed.size == 1) "Fix the failing check" else "Fix the failing checks",
                        "Opens a new session with the prompt filled in",
                    ),
                    "forge-fix",
                ) {
                    fix(
                        "Fix the failing " +
                            (if (failed.size == 1) "check" else "checks") +
                            " of this pull request: ${failed.joinToString { it.name }}."
                    )
                }
            }
        }
}
