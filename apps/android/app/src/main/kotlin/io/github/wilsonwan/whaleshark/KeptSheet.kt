package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.text.DateFormat
import java.util.Date

@Composable
internal fun KeptSheet(input: MessageInput, close: () -> Unit, pick: (KeptMessage) -> Unit) {
    val removed = input.removedKept
    val rows = (input.kept + removed).sortedByDescending { it.at }
    val names = rows.map { row ->
        val body = row.body
        body.text
            .trim()
            .ifEmpty {
                body.excerpts.firstOrNull()?.text
                    ?: body.files.firstOrNull()?.attachment?.name
                    ?: "Message"
            }
            .lineSequence()
            .first()
            .take(200)
            .trim()
    }
    val actions = rowActionNames(names)
    val time = undoTime()
    val format = remember { DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT) }
    if (rows.isEmpty()) {
        LaunchedEffect(Unit) { close() }
        return
    }
    Sheet("Kept messages", close, heading = false, middle = true) {
        SheetHeader("Kept messages", LineIcons.x, "Close", "close-sheet", close)
        LazyColumn(
            Modifier.weight(1f, fill = false).padding(top = 8.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            itemsIndexed(rows, { _, row -> row.at }) { index, row ->
                val body = row.body
                val name = names[index]
                val actionName = input.removalName(row) ?: actions[index]
                val count = body.files.size
                val files =
                    when (count) {
                        0 -> ""
                        1 -> "1 file · "
                        else -> "$count files · "
                    }
                if (row in removed)
                    RemovedRow(
                        Modifier.animateItem().padding(horizontal = sheetMargin),
                        row.at.toString(),
                        actionName,
                    ) {
                        input.changeRemoval(row, actionName, undo = true, time, close)
                    }
                else
                    SheetRow(
                        name,
                        "kept-${row.at}",
                        opens {
                            close()
                            pick(row)
                        },
                        Modifier.animateItem(),
                        plain = true,
                        detail = "$files${format.format(Date(row.at))}",
                        detailLines = 1,
                        trailing = {
                            IconAction(
                                LineIcons.x,
                                "Remove $actionName",
                                "remove-${row.at}",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            ) {
                                input.changeRemoval(row, actionName, undo = false, time, close)
                            }
                        },
                    )
            }
        }
    }
}
