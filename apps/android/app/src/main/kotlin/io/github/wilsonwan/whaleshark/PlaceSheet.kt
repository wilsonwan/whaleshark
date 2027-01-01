package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.Bases
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val PROJECT_FOLDER = "Folder"
private const val NEW_WORKTREE = "New worktree"

@Composable
internal fun PlaceChip(choice: PlaceChoice, enabled: Boolean) {
    var open by rememberSaveable { mutableStateOf(false) }
    val bases = choice.bases
    val base = choice.base
    val place =
        when {
            bases != null && base != null -> base.label(bases.current)
            choice.worktree -> NEW_WORKTREE
            choice.known -> PROJECT_FOLDER
            else -> "Where to work"
        }
    Chip(
        place.oneLine(),
        "new-place",
        label =
            when {
                base != null -> "Where to work: new worktree from $place"
                choice.known -> "Where to work: $place"
                else -> place
            },
        icon = {
            Icon(
                if (choice.worktree) LineIcons.gitBranch else LineIcons.folder,
                contentDescription = null,
                Modifier.size(16.dp),
            )
        },
        opens = true,
        enabled = enabled,
    ) {
        open = true
    }
    if (open && enabled) PlaceSheet(choice) { open = false }
}

@Composable
private fun PlaceSheet(choice: PlaceChoice, close: () -> Unit) {
    Sheet("Where to work", close, tall = choice.worktree) {
        if (choice is WorktreeChoice && choice.comparing) GitNote("New worktree for each model")
        else
            Segments(
                listOf(
                    Segment(NEW_WORKTREE, "place-worktree", LineIcons.gitBranch),
                    Segment(PROJECT_FOLDER, "place-folder", LineIcons.folder),
                ),
                if (choice.worktree) 0 else 1,
                Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                choice.choose(worktree = it == 0)
            }
        val bases = choice.bases
        val remote = choice.base as? Base.Remote
        if (choice is WorktreeChoice && choice.comparing && remote != null)
            SwitchRow(
                "Fetch first",
                "comparison-fetch",
                remote.fetch,
                change = choice::setFetchFirst,
            )
        val failure = choice.failure
        when {
            bases?.needsFirstCommit == true -> GitNote(FIRST_COMMIT)
            !choice.worktree -> FolderNote(bases)
            bases != null -> Branches(choice, bases, close)
            failure != null -> PlaceFailure(choice.machine, failure, choice::retry)
            else ->
                LinearProgressIndicator(
                    Modifier.fillMaxWidth().padding(16.dp).testTag("loading-bases")
                )
        }
    }
}

@Composable
private fun PlaceFailure(
    machine: MachineSessions,
    failure: SessionResult.Failure,
    retry: () -> Unit,
) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        MessageLine(failure.worktreeProblem())
        if (failure.code == ErrorCodes.UNKNOWN_METHOD) UpdateHere(machine, updated = retry)
        else if (failure.code != ErrorCodes.NOT_A_REPOSITORY)
            Chip("Try again", "place-retry", onClick = retry)
    }
}

@Composable
private fun FolderNote(bases: Bases?) {
    val branch = bases?.current?.branch
    val commit = bases?.current?.commit
    Text(
        when {
            branch != null ->
                "The agent works directly in the folder, on the branch that is checked out there: ${branch.oneLine()}."
            commit != null ->
                "The agent works directly in the folder, on the commit that is checked out there: $commit."
            else -> "The agent works directly in the folder."
        },
        Modifier.fillMaxWidth().padding(start = 16.dp, top = 4.dp, end = 16.dp, bottom = 24.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun ColumnScope.Branches(choice: PlaceChoice, bases: Bases, close: () -> Unit) {
    val search = rememberTextFieldState()
    val query = search.text.trim()
    fun matching(list: List<Base>) = list.filter {
        it.label(bases.current).contains(query, ignoreCase = true)
    }
    val local = matching(bases.checkedOutFirst())
    val remote = matching((bases.remote + bases.default).filterIsInstance<Base.Remote>().distinct())
    fun LazyListScope.group(title: String, icon: ImageVector, list: List<Base>) {
        if (list.isEmpty()) return
        item(title) {
            Text(
                title,
                Modifier.padding(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 4.dp).semantics {
                    heading()
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelLarge,
            )
        }
        items(list, { "$title/${it.label(bases.current)}" }) { base ->
            val name = base.label(bases.current)
            Option(
                name,
                "base-$name",
                selected = choice.base?.sameAs(base, bases.current) == true,
                mark = bases.mark(base),
                icon = { Icon(icon, contentDescription = null, Modifier.size(20.dp)) },
            ) {
                choice.choose(base)
                close()
            }
        }
    }
    SheetSearch(search, "Search branches", "base-search")
    LazyColumn(
        Modifier.weight(1f, fill = false).selectableGroup().testTag("bases"),
        contentPadding = PaddingValues(bottom = 16.dp),
    ) {
        group("Local branches", LineIcons.gitBranch, local)
        group("Remote branches", LineIcons.cloud, remote)
        val note =
            when {
                local.isEmpty() && remote.isEmpty() -> "No matching branches"
                bases.truncated -> "More branches not shown"
                else -> null
            }
        if (note != null)
            item("note") {
                Text(
                    note,
                    Modifier.padding(16.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
    }
}

private fun Bases.checkedOutFirst(): List<Base> {
    val here =
        when {
            current.commit == null -> null
            else -> current.branch?.let { Base.Local(it) } ?: Base.Current
        }
    return (listOfNotNull(here) + local + default.takeIf { it is Base.Local })
        .filterNotNull()
        .distinct()
}

private fun Bases.mark(base: Base): String? {
    val checkedOut = base.sameAs(Base.Current, current)
    val default = base.sameAs(default, current)
    return when {
        checkedOut && default -> "Current, default"
        checkedOut -> "Current"
        default -> "Default"
        else -> null
    }
}
