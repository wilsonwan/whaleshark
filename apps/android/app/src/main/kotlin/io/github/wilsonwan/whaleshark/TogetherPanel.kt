package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Brings a row into sight that joins the requests a card already shows. */
internal class JoinedRows {
    private var known = emptySet<String>()
    val newest = BringIntoViewRequester()

    suspend fun see(ids: List<String>) {
        val added = known.isNotEmpty() && ids.last() !in known
        known = ids.toSet()
        if (added) newest.bringIntoView()
    }
}

@Composable
internal fun FilesAsked(
    files: List<WaitingFile>,
    answers: TogetherAnswers,
    joined: JoinedRows,
    enabled: Boolean,
) {
    val reasons = files.mapTo(LinkedHashSet()) { it.details.reason }
    if (reasons.size == 1) reasons.single()?.let { Explained(it) }
    Column {
        files.forEachIndexed { index, file ->
            if (index > 0) HorizontalDivider()
            val last = index == files.lastIndex
            Column(if (last) Modifier.bringIntoViewRequester(joined.newest) else Modifier) {
                FileAsked(
                    file.details,
                    index,
                    file.id !in answers.refused,
                    enabled && answers.asking == null,
                    file.details.reason.takeIf { reasons.size > 1 },
                ) {
                    answers.refused =
                        if (it) answers.refused - file.id else answers.refused + file.id
                }
            }
        }
    }
}

@Composable
private fun FileAsked(
    details: RequestDetails.Approval,
    index: Int,
    allowed: Boolean,
    enabled: Boolean,
    reason: String?,
    allow: (Boolean) -> Unit,
) {
    val named = remember(details) { details.filesNamed() }
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(MaterialTheme.shapes.small)
            .toggleable(allowed, enabled = enabled, role = Role.Checkbox, onValueChange = allow)
            .testTag("file-$index")
            .padding(vertical = 6.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Checkbox(allowed, null, enabled = enabled)
        NamedFile(named)
    }
    (details.subject as? ApprovalSubject.ToolCall)?.input?.let { input ->
        if (!namesOnly(input, details.reads)) Wrapped(input)
    }
    val edit = details.subject as? Tool.Edit
    if (edit != null)
        Column(
            Modifier.fillMaxWidth()
                .padding(bottom = 12.dp)
                .heightIn(max = tallestSubject)
                .verticalScroll(rememberScrollState())
                .testTag("file-$index-changes"),
            Arrangement.spacedBy(6.dp),
        ) {
            ConversationDiff(edit, named = edit.changes.size == 1)
        }
    if (reason != null) Box(Modifier.padding(bottom = 8.dp)) { Explained(reason) }
}

/** Whether the input of a read says no more than the name of its file. */
private fun namesOnly(input: String, file: String?): Boolean {
    val path = buildJsonObject { put("file_path", file) }
    val resource = buildJsonObject {
        put("action", "read")
        putJsonArray("resources") { add(file) }
    }
    val withMetadata = JsonObject(resource + ("metadata" to JsonObject(emptyMap())))
    return listOf(path, resource, withMetadata).any { it.toString() == input }
}

@Composable
private fun NamedFile(file: FileName) = Column {
    Text(remember(file) { revealHidden(file.name) }, inlineContent = marks)
    file.folder?.let { Explained(it) }
}

@Composable
internal fun FilesAnswer(
    files: List<WaitingFile>,
    request: PendingRequest,
    answers: TogetherAnswers,
    connection: Connected,
    guard: AnswerGuard,
) {
    val enabled = request.able
    val instead = request.instead.takeIf { SAY_INSTEAD in connection.features }
    val writing = instead?.writing == true
    val reaches = remember(files) { sharedReaches(files.map { it.details }) }
    val shared = reaches.find { it.reach.words == answers.reach } ?: reaches.first()
    val allowed = files.count { it.id !in answers.refused }
    fun refusal(index: Int, words: String? = null) = Answer.Approval(files[index].refusal.id, words)
    fun send(inOrder: Boolean = false, answer: (Int) -> Answer) {
        if (guard.ready) answers.send(connection, files, inOrder, answer)
    }
    Column {
        val all = reaches.map { it.reach }
        if (all.show() && !writing) {
            ReachLine(all, shared.reach, enabled) { answers.reach = it.words }
            HorizontalDivider(Modifier.padding(horizontal = 18.dp))
        }
        instead?.let { InsteadField(it, connection, enabled) }
        Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            if (instead != null && writing)
                AnswerButton(
                    "Send",
                    "send-instead",
                    enabled && instead.problem == null,
                    main = true,
                ) {
                    instead.send { words ->
                        send(inOrder = true) {
                            refusal(it, words.takeIf { _ -> it == files.lastIndex })
                        }
                    }
                }
            else
                ButtonPair {
                    AnswerButton("Deny", "deny-files", enabled) { send { refusal(it) } }
                    AnswerButton(
                        shared.reach.counted(allowed),
                        "allow-files",
                        enabled && allowed > 0,
                        main = true,
                    ) {
                        val refused = answers.refused
                        send {
                            if (files[it].id in refused) refusal(it)
                            else Answer.Approval(shared.choices[it])
                        }
                    }
                }
        }
    }
}

@Composable
internal fun FilesLine(steps: List<TimelineItem>, open: () -> Unit) {
    val requests = remember(steps) { steps.mapNotNull { it.content as? ItemContent.Request } }
    val icon = if (requests.any { it.choice?.allows == true }) LineIcons.check else LineIcons.x
    QuietLine(remember(requests) { requests.endedTogether() }, "record", icon = icon, open = open)
}

@Composable
internal fun FilesSheet(steps: List<TimelineItem>, close: () -> Unit) {
    val requests = remember(steps) { steps.mapNotNull { it.content as? ItemContent.Request } }
    Sheet("Files", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .testTag("files-sheet")
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            requests
                .mapNotNull { it.instead }
                .lastOrNull()
                ?.let { Text(remember(it) { revealHidden(it) }, inlineContent = marks) }
            for (request in requests) {
                val details = request.details as? RequestDetails.Approval ?: continue
                Row(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    Box(Modifier.weight(1f)) { NamedFile(details.filesNamed()) }
                    Text(
                        request.result(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = quietText,
                    )
                }
            }
        }
    }
}
