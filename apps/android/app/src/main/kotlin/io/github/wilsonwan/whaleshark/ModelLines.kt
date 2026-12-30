package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.TurnModel

/** The model that did the work from the item [id] on, where it was another one before. */
internal data class ModelChange(val id: String, val seq: Long, val words: String)

private fun TurnModel.words(models: List<AgentModel>): String {
    val listed = models.find { it.id == model }
    val level = effort ?: listed?.defaultThinkingLevel
    val name = listed?.thinkingLevels?.find { it.id == level }?.name
    return listOf(
            if (model == null) "Default model" else listed?.name ?: model,
            name ?: effort?.replaceFirstChar(Char::uppercase) ?: "Default effort",
        )
        .joinToString(" · ") { it.orEmpty().oneLine() }
}

/**
 * Whether the server said here that the model was changed, as it does in a project. The start of
 * the text is all that tells it from other notices.
 */
internal val ItemContent.Notice.tellsModel
    get() = text.startsWith("The model was changed to ")

private fun TurnModel.isCalled(told: String, models: List<AgentModel>): Boolean {
    val listed = models.find { if (model == null) it.default else it.id == model }
    return model == told || listed?.name == told || listed?.id == told
}

/**
 * Where the model or its effort changed in a conversation, as far as the [items] say. A message
 * says what its turn runs on, and an answer the model that wrote it. What changed within a turn
 * stands before its first answer, and the next message says nothing more about it. The same holds
 * for a change that the server already told. Another agent or another computer begins anew.
 */
internal fun modelChanges(
    items: List<TimelineItem>,
    models: List<AgentModel>,
): List<ModelChange> = buildList {
    var turn: TurnModel? = null
    var writer: String? = null
    var told: String? = null
    var noticed = false
    for (item in items) {
        val change =
            when (val content = item.content) {
                is ItemContent.User -> {
                    if (!content.startsTurn) continue
                    val before = turn
                    val next = content.turn
                    turn = next
                    val said = told
                    val known = noticed
                    told = null
                    noticed = false
                    if (before == null || next == null || before == next) null
                    else {
                        writer = null
                        val same =
                            said != null &&
                                before.model != next.model &&
                                next.isCalled(said, models)
                        if (known || same) null else next.words(models)
                    }
                }
                is ItemContent.Agent -> {
                    val before = writer
                    val now = content.model?.takeIf { it.isNotBlank() } ?: continue
                    writer = now
                    if (before == null || before == now) null
                    else {
                        told = now
                        if (noticed) {
                            noticed = false
                            null
                        } else now
                    }
                }
                is ItemContent.Notice -> {
                    if (content.tellsModel) noticed = true
                    null
                }
                is ItemContent.AgentSwitch,
                is ItemContent.SessionMove -> {
                    turn = null
                    writer = null
                    told = null
                    noticed = false
                    null
                }
                else -> null
            }
        if (change != null) add(ModelChange(item.id, item.seq, change))
    }
}

/**
 * Puts a line above the row where each of the [changes] took effect. One whose row is hidden stands
 * before the next that is shown, and one in the folded days is hidden with them.
 */
internal fun List<ConversationRow>.withModels(changes: List<ModelChange>): List<ConversationRow> {
    if (changes.isEmpty() || isEmpty()) return this
    val folds = first().part == RowPart.EARLIER
    val start = if (folds) getOrNull(1)?.item?.seq ?: return this else 0
    val found = HashMap<String, Int>()
    for ((index, row) in withIndex()) {
        if (row.part in writtenParts) {
            found.putIfAbsent(row.item.id, index)
            row.markdown?.revisions?.forEach { (id, _) -> found.putIfAbsent(id, index) }
        }
        if (row.part in writtenParts || row.part == RowPart.NEWS)
            for (part in row.steps) found.putIfAbsent(part.id, index)
    }
    val lines = HashMap<Int, MutableList<ModelChange>>()
    var next = 0
    for (change in changes) {
        val held = found[change.id]
        if (held == null && change.seq < start) continue
        if (held == null) {
            while (
                next < size && (this[next].part in summaries || this[next].item.seq < change.seq)
            ) next++
            if (next == size) continue
        }
        var place = held ?: next
        while (place > 0 && this[place - 1].leadsSentence) place--
        lines.getOrPut(place) { mutableListOf() } += change
    }
    if (lines.isEmpty()) return this
    return buildList(size + changes.size) {
        for ((index, row) in this@withModels.withIndex()) {
            for (change in lines[index].orEmpty()) add(
                ConversationRow(
                    row.item.placeOnly(),
                    key = "model-${change.id}",
                    part = RowPart.MODEL,
                    words = change.words,
                )
            )
            add(row)
        }
    }
}

private val ConversationRow.leadsSentence
    get() = leads && (part == RowPart.NEWS || part == RowPart.THREADS)

private val summaries =
    setOf(
        RowPart.CHANGES,
        RowPart.LINKS,
        RowPart.CARD,
        RowPart.MADE,
        RowPart.EARLIER,
        RowPart.TIME,
        RowPart.NEW,
        RowPart.DAY,
    )

@Composable
internal fun ModelLine(words: String) =
    Text(
        revealHidden(words).text,
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("model-line"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        style = MaterialTheme.typography.bodySmall,
    )
