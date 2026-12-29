package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.CheckCounts
import io.github.wilsonwan.whaleshark.protocol.LinkedPull
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** What one press does with the changes: the text, the button and the other ways beside it. */
@Composable
internal fun CommitPanel(machine: MachineSessions, changes: SessionChanges) {
    val work = changes.work
    MessageField(work)
    if (work.replaced != null)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Your text was replaced",
                Modifier.weight(1f).padding(start = 8.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            QuietAction("Undo", "git-undo-text", work::undoWritten)
        }
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        StepButton(GitStep.COMMIT, work, Modifier.weight(1f)) {
            work.start(GitStep.COMMIT, thenPush = work.pushes)
        }
        OtherWays(machine, changes)
    }
    if (work.mainBranch != null && work.writesMessage)
        Action(
            GitStep.BRANCH.label,
            "git-branch",
            Modifier.fillMaxWidth(),
            enabled = work.running == null,
            look = Look.TONAL,
            icon = LineIcons.gitBranch,
        ) {
            work.start(GitStep.BRANCH)
        }
}

private fun commitWords(work: GitWork): String {
    val files = if (work.allChecked) "" else " ${work.checkedCount} of ${work.choosable.size} files"
    if (!work.pushes) return "Commit$files"
    val main = work.mainBranch?.let { " to $it" }.orEmpty()
    return "Commit$files and push$main"
}

@Composable
internal fun StepButton(step: GitStep, work: GitWork, modifier: Modifier, act: () -> Unit) {
    val running = work.running
    Action(
        when {
            work.canStop -> "Stop"
            running != null -> running.doing
            step == GitStep.COMMIT -> commitWords(work)
            step == GitStep.PUSH && work.offersGitHub -> "Put on GitHub"
            step == GitStep.PUSH -> work.mainBranch?.let { "Push to $it" } ?: step.label
            else -> step.label
        },
        "git-next",
        modifier.semantics { liveRegion = LiveRegionMode.Polite },
        enabled = running == null || work.canStop,
        look = Look.FILLED,
        onClick = act,
    )
}

@Composable
private fun OtherWays(machine: MachineSessions, changes: SessionChanges) {
    FollowRefusals(machine)
    val work = changes.work
    val refusal = work.refusal(GitStep.COMMIT)
    val choosing = changes.showsChoice
    var open by remember { mutableStateOf(false) }
    val entries =
        listOfNotNull(
            reasonedEntry("Commit only", LineIcons.check, "commit-only", refusal) {
                    work.start(GitStep.COMMIT)
                }
                .takeIf { work.pushes },
            reasonedEntry(
                "Commit on a new branch",
                LineIcons.gitBranch,
                "commit-new-branch",
                work.newBranchRefusal,
                work::commitOnNewBranch,
            ),
            reasonedEntry(
                    "Commit, push and open a PR",
                    LineIcons.gitPullRequest,
                    "commit-publish",
                    refusal,
                    work::publishNow,
                )
                .takeIf { work.offersPull },
            MenuEntry(
                if (choosing) "Commit all files" else "Choose files",
                LineIcons.circleCheck,
                tag = "choose-files",
            ) {
                changes.choosing = !choosing
                if (choosing) work.chooseAll(true) else work.reviewIndex()
            },
        )
    Box {
        RoundAction(
            LineIcons.chevronDown,
            "Other ways to commit",
            "commit-ways",
            enabled = work.running == null,
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            for (entry in entries) key(entry.tag) {
                MenuItem(
                    entry.label,
                    entry.icon,
                    entry.tag,
                    entry.detail,
                    enabled = entry.enabled,
                ) {
                    open = false
                    entry.act()
                }
            }
        }
    }
}

@Composable
private fun MessageField(work: GitWork) {
    val writing = work.writingMessage
    TextField(
        work.message,
        work::type,
        Modifier.fillMaxWidth().testTag("git-message").semantics {
            contentDescription = "Commit message"
        },
        enabled = work.running == null,
        placeholder = {
            Text(
                when {
                    writing -> "Writing the message…"
                    work.tooManyPaths -> "Too many files. Write a commit message."
                    else -> "Commit message"
                }
            )
        },
        leadingIcon =
            if (!work.canWriteMessage) null
            else
                ({
                    IconAction(
                        if (writing) LineIcons.clock else LineIcons.wandSparkles,
                        "Write the message again",
                        "git-write",
                        enabled = !writing && work.running == null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        onClick = work::writeAgain,
                    )
                }),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        maxLines = 6,
        shape = RoundedCornerShape(24.dp),
        colors =
            TextFieldDefaults.colors(
                focusedContainerColor = fillColor(),
                unfocusedContainerColor = fillColor(),
                disabledContainerColor = fillColor(),
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
                disabledIndicatorColor = Color.Transparent,
            ),
    )
}

/** The files that likely hold a secret, which a commit of all files does not take. */
@Composable
internal fun LeftOutLine(work: GitWork) {
    val files = work.leftOut
    val first = files.firstOrNull() ?: return
    val ending = if (files.size == 1) " is left out" else " and ${files.size - 1} more are left out"
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            fileLabel(first.path + ending),
            Modifier.weight(1f).padding(start = 8.dp).testTag("git-left-out"),
            color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
            inlineContent = marks,
        )
        QuietAction("Include", "git-include", work::includeLeftOut)
    }
}

/** Where the checks stand, in one line. */
internal fun checksWords(summary: String, counts: CheckCounts, held: Long? = null): String {
    if (held != null && held == counts.failed) return "Waits for your yes"
    val total = with(counts) { passed + failed + pending + skipped }
    return when (summary) {
        "failed" -> "${counts.failed - (held ?: 0)} of $total checks failed"
        "pending" -> "Checks running: ${counts.pending} of $total"
        "passed" ->
            when {
                counts.skipped > 0 -> "${counts.passed} of $total checks passed"
                counts.passed == 1L -> "1 check passed"
                else -> "All ${counts.passed} checks passed"
            }
        else -> "No checks"
    }
}

/** The pull request of the branch with its checks. Tapping it [open]s what the session links. */
@Composable
internal fun PullLine(pull: LinkedPull, open: (() -> Unit)?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val held = pull.checks.held != null && pull.checks.held == pull.checks.counts.failed
    val state =
        if (held) taskState("completed", "needs-action") else checkState(pull.checks.summary)
    Column(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .then(if (open == null) Modifier else Modifier.clickable(onClick = open))
            .heightIn(min = touchTarget)
            .testTag("git-pull-line")
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        Arrangement.spacedBy(2.dp),
    ) {
        Text(
            fileLabel("#${pull.number} ${pull.title}"),
            inlineContent = marks,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                state.icon,
                contentDescription = null,
                Modifier.size(16.dp),
                tint = state.color?.let { LocalWhalesharkColors.current[it] } ?: muted,
            )
            Text(
                checksWords(pull.checks.summary, pull.checks.counts, pull.checks.held),
                color = if (held) state.tint() else muted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
