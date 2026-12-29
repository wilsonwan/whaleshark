package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.NoCommit

private const val SET_NAME = "git config --global user.name \"Your Name\""
private const val SET_ADDRESS = "git config --global user.email \"you@example.com\""

/** Says why a new folder has no first commit, and what helps. */
@Composable
internal fun FirstCommitStep(
    noCommit: NoCommit,
    computer: String,
    enabled: Boolean,
    goOn: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 16.dp)
            .testTag("first-commit-step"),
        Arrangement.spacedBy(12.dp),
    ) {
        when (noCommit.reason) {
            "identity" -> {
                Explained(
                    "The folder is ready, but Git on $computer does not know your name and email address, so there is no first commit. A new worktree needs one. Run these two commands in a terminal on $computer, with your own name and address. Then commit README.md."
                )
                for ((command, tag) in
                    listOf(SET_NAME to "copy-git-name", SET_ADDRESS to "copy-git-address")) {
                    Wrapped(command)
                    CopyButton("Copy command", tag, command)
                }
            }
            "no-git" ->
                Explained(
                    "The folder is ready, but Git is missing or did not start on $computer. Sessions work in the folder itself, without worktrees."
                )
            else -> {
                Explained(
                    "The folder is ready, but Git could not make the first commit. A new worktree needs one."
                )
                noCommit.message?.let { Explained(it) }
            }
        }
        Action("Go on", "first-commit-go-on", enabled = enabled, look = Look.FILLED, onClick = goOn)
    }
}
