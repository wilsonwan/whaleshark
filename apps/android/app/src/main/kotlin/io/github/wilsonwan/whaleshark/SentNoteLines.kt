package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** The notes that the person sent on a proof, in short. */
@Composable
internal fun SentNoteLines(sent: SentNotes) {
    val count = sent.notes.size
    val head = "$count ${if (count == 1) "note" else "notes"} on ${sent.title}"
    Column(Modifier.testTag("sent-notes"), Arrangement.spacedBy(8.dp)) {
        val title = remember(head) { revealHidden(head) }
        Text(
            title,
            Modifier.semantics { contentDescription = "You: ${title.text}" },
            inlineContent = marks,
            style = MaterialTheme.typography.titleSmall,
        )
        sent.notes.forEachIndexed { index, note ->
            Row(
                Modifier.semantics(mergeDescendants = true) {},
                Arrangement.spacedBy(10.dp),
            ) {
                Pin(index + 1, Modifier.padding(top = 1.dp), size = 22.dp)
                Column {
                    Selectable(source = { "note ${index + 1} on “${sent.title}”" }) {
                        Text(
                            remember(note.text) { revealHidden(note.text) },
                            inlineContent = marks,
                            style = conversationText,
                        )
                    }
                    PlaceLine(note.place)
                }
            }
        }
    }
}
