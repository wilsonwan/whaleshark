package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DeletedWorktree
import io.github.wilsonwan.whaleshark.protocol.LeftWorktree

/** The server counts at most this many commits. */
private const val MOST_COMMITS = 1000L

private fun counted(count: Long, one: String) =
    if (count == 1L) "1 $one" else "${count.grouped()} ${one}s"

private fun commits(count: Long) =
    if (count >= MOST_COMMITS) "1,000 or more commits are"
    else counted(count, "commit") + if (count == 1L) " is" else " are"

/** The fingerprint that removes the worktree, or null where it stays or is gone. */
internal val DeletedWorktree.removal
    get() = fingerprint.takeIf { state == "removable" && commits != null }

internal val DeletedWorktree.fate: String
    get() {
        val own = commits ?: 0
        val changed = files
        return when {
            removal != null ->
                "The worktree stays unless you remove it too. Nothing in it is changed" +
                    if (own == 0L) ", and its commits are also elsewhere."
                    else ". ${commits(own)} only on this branch, so the branch stays."
            state == "changes" && changed != null ->
                counted(changed, "file") +
                    " in the worktree ${if (changed == 1L) "has" else "have"} changes that are nowhere else, so the worktree stays." +
                    if (own == 0L) "" else " ${commits(own)} also only there."
            state == "shared" -> "Another session uses this worktree, so it stays."
            state == "missing" ->
                "The worktree’s folder is already gone. Nothing is removed from the disk."
            state == "kept" && message != null -> "The worktree stays. ${message?.marked()}"
            else -> "The worktree stays."
        }
    }

internal val LeftWorktree.notice
    get() =
        "The session was deleted, but its worktree is still at ${folder.marked()}" +
            message?.let { ". ${it.marked()}" }.orEmpty()

/** What becomes of the worktree of a session that is about to be deleted. */
@Composable
internal fun DeletedWorktreeRows(
    worktree: DeletedWorktree,
    remove: Boolean,
    change: (Boolean) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Worktree on the branch ${worktree.branch.marked()}")
        Text(worktree.folder.marked(), fontFamily = FontFamily.Monospace)
    }
    Text(worktree.fate)
    if (worktree.removal != null)
        TickRow(
            "Also remove the worktree",
            "remove-worktree",
            remove,
            "The folder is deleted from the disk, with the files that Git ignores in it, such as installed packages.",
            change,
        )
}

@Composable
internal fun TickRow(
    label: String,
    tag: String,
    on: Boolean,
    note: String? = null,
    change: (Boolean) -> Unit,
) =
    Row(
        Modifier.fillMaxWidth()
            .toggleable(on, role = Role.Checkbox, onValueChange = change)
            .testTag(tag)
            .heightIn(min = 48.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Checkbox(on, null)
        Column {
            Text(label)
            note?.let {
                Text(
                    it,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
