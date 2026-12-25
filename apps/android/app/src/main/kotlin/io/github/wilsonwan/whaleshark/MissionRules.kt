package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.Missions

internal fun LazyListScope.rules(view: MissionView) {
    heading("What the coordinator keeps to")
    item("rules") {
        val plan = view.detail.mission.plan
        KeptText(
            "rules",
            plan.rules,
            "No rules.",
            MissionLimits.RULES,
            view.able && view.row.archivedAt == null,
        ) { text, _, saved ->
            val call = Missions.change(view.id, plan, plan.copy(rules = text))
            if (call == null) saved() else view.desk.act(call) { saved() }
        }
    }
    heading("What the coordinator remembers")
    val others = view.detail.files.map { it.name }.filter { it != MISSION_INDEX }.sorted()
    item("memory-$MISSION_INDEX") { MemoryText(view, MISSION_INDEX) }
    items(others, { "memory-$it" }, { "memory" }) { name ->
        var open by rememberSaveable { mutableStateOf(false) }
        Column(Modifier.fillMaxWidth()) {
            NavRow(memoryName(name), "memory-$name") { open = !open }
            if (open) MemoryText(view, name)
        }
    }
}

@Composable
private fun MemoryText(view: MissionView, name: String) {
    val file = view.detail.files.find { it.name == name }
    val read = view.desk.text(name)
    LaunchedEffect(file, view.source.connected) { view.desk.readText(name) }
    if (file != null && read == null) return
    KeptText(
        name,
        read?.text.orEmpty(),
        "Nothing yet.",
        if (name == MISSION_INDEX) MissionLimits.INDEX else MissionLimits.FILE,
        view.able && view.row.archivedAt == null,
        file?.updatedAt,
    ) { text, since, saved ->
        view.desk.act(Missions.writeFile(view.id, name, text, since)) { saved() }
    }
}

/** A text that is read and can be changed. [save] is given the [stamp] it had at the start. */
@Composable
private fun KeptText(
    tag: String,
    text: String,
    empty: String,
    limit: Int,
    able: Boolean,
    stamp: Long? = null,
    save: (String, Long?, () -> Unit) -> Unit,
) {
    var written by rememberSaveable { mutableStateOf<String?>(null) }
    var since by rememberSaveable { mutableStateOf<Long?>(null) }
    val draft = written
    Column(missionSide.fillMaxWidth()) {
        if (draft == null) {
            Column(Modifier.testTag("text-$tag")) {
                if (text.isBlank()) QuietWords(empty) else Revealed(text)
            }
            Chip("Change", "change-$tag", enabled = able, filled = true) {
                written = text
                since = stamp
            }
            return@Column
        }
        val over = draft.codePointCount(0, draft.length) - limit
        OutlinedTextField(
            draft,
            { written = it },
            Modifier.fillMaxWidth().testTag("edit-$tag"),
            supportingText = if (over <= 0) null else ({ Text("$over characters too long") }),
            isError = over > 0,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            minLines = 4,
        )
        Row(Modifier.padding(top = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            Chip("Save", "save-$tag", enabled = able && over <= 0, filled = true) {
                save(draft, since) { written = null }
            }
            Chip("Cancel", "cancel-$tag") { written = null }
        }
    }
}
