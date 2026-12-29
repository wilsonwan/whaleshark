package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val TAKES_NO_FILES =
    "The Whaleshark on this computer is too old to keep files. Take them out, or choose another computer."

private const val ROWS_SHOWN = 8
private const val REFUSALS_SHOWN = 5
private val rowHeight = 56.dp

private fun leftOutWords(count: Int) =
    if (count == 1) "1 hidden file or folder of packages was left out."
    else "$count hidden files or folders of packages were left out."

/**
 * The files that the form of a new project holds, and why some could not be taken. [refused] is new
 * each time the project was not made because its computer [takes] none.
 */
@Composable
internal fun MissionFiles(
    files: MissionDraftFiles,
    takes: Boolean,
    refused: Any?,
    enabled: Boolean,
) {
    Box(
        Modifier.semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = files.said
        }
    )
    if (files.rows.isNotEmpty())
        LazyColumn(
            Modifier.fillMaxWidth().heightIn(max = rowHeight * ROWS_SHOWN).testTag("project-files")
        ) {
            items(files.rows, { it.name }) { FileInForm(it, enabled) { files.takeOut(it) } }
        }
    if (files.picks.isNotEmpty() && !takes) {
        val place = remember { BringIntoViewRequester() }
        LaunchedEffect(refused) { if (refused != null) place.bringIntoView() }
        Text(
            TAKES_NO_FILES,
            missionSide
                .padding(vertical = 8.dp)
                .bringIntoViewRequester(place)
                .testTag("project-takes-no-files"),
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    if (!files.looking && files.refusals.isEmpty()) return
    Column(missionSide.fillMaxWidth()) {
        if (files.looking)
            AddingLine("Stop", "project-files-stop", files::stop) {
                Box(Modifier.weight(1f)) { QuietWords("Looking through what you chose…") }
            }
        for ((index, reason) in files.refusals.take(REFUSALS_SHOWN).withIndex()) AddingLine(
            "Dismiss",
            "project-file-refused-$index",
            { files.refusals.removeAt(index) },
        ) {
            Text(
                remember(reason) { revealHidden(reason) },
                Modifier.weight(1f),
                color = MaterialTheme.colorScheme.error,
                inlineContent = marks,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        val more = files.refusals.size - REFUSALS_SHOWN
        if (more > 0)
            AddingLine("Dismiss all", "project-files-refused", files.refusals::clear) {
                Box(Modifier.weight(1f)) { QuietWords("and $more more") }
            }
    }
}

@Composable
private fun FileInForm(row: DraftRow, enabled: Boolean, takeOut: () -> Unit) {
    val kind =
        remember(row) {
            if (row.folder) LibraryKind.FOLDER else kindOfFile(row.name, typeByName(row.name))
        }
    Row(
        missionSide.fillMaxWidth().heightIn(min = rowHeight).testTag("project-file-${row.name}"),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            kind.icon,
            contentDescription = null,
            Modifier.size(iconSize),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(Modifier.weight(1f)) {
            FileWords(row.name, MaterialTheme.typography.bodyLarge, lines = rowLines())
            val size = fileSize(row.size)
            QuietWords(if (row.folder) "${filesCounted(row.picks.size.toLong())} · $size" else size)
            if (row.leftOut > 0) QuietWords(leftOutWords(row.leftOut))
        }
        val name = remember(row.name) { revealHidden(row.name.oneLine()).text }
        IconAction(
            LineIcons.x,
            "Take out $name",
            "project-file-out-${row.name}",
            enabled = enabled,
            onClick = takeOut,
        )
    }
}

/** Asks what to do with chosen files that the form has already. */
@Composable
internal fun FilesInFormQuestion(files: MissionDraftFiles) {
    val question = files.question ?: return
    val taken = question.choice.taken.size
    ReplaceQuestion(
        when {
            taken > 1 -> "$taken of these files are in the list already"
            question.others -> "1 of these files is in the list already"
            else -> "This file is in the list already"
        },
        question.choice.taken.sorted().joinToString(),
        "Only add the others".takeIf { question.others },
        files::cancelQuestion,
        files::answer,
    )
}
