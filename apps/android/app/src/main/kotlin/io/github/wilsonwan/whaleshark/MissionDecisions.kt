package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionDecision
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.PartState

internal fun LazyListScope.decisions(view: MissionView) {
    val (differing, small) = view.detail.decisions.partition { it.differs }
    if (view.detail.decisions.isEmpty()) return nothing("The coordinator has decided nothing yet.")
    if (differing.isNotEmpty()) heading("You may see these differently")
    items(differing, { "decision-${it.id}" }, { "decision" }) { DecisionRow(view, it) }
    if (small.isNotEmpty())
        item("small") {
            var open by rememberSaveable { mutableStateOf(false) }
            FoldedHeading("Small decisions", small.size, open, "decisions-small") { open = !open }
            if (open) for (decision in small) DecisionRow(view, decision)
        }
}

@Composable
private fun DecisionRow(view: MissionView, decision: MissionDecision) =
    Column(missionSide.fillMaxWidth().testTag("decision-${decision.id}").padding(vertical = 8.dp)) {
        Revealed(decision.what)
        if (decision.instead.isNotEmpty()) QuietWords("Instead of: ${decision.instead}")
        if (decision.undo.isNotEmpty()) QuietWords("To undo it: ${decision.undo}")
        if (view.row.archivedAt == null)
            Row(Modifier.offset(x = (-4).dp), Arrangement.spacedBy(8.dp)) {
                view.doors.chat?.let { chat ->
                    Chip("Change", "decision-change-${decision.id}", filled = true) {
                        chat("About your decision “${decision.what}”: ")
                    }
                }
                if (decision.differs)
                    Chip(
                        "Keep",
                        "decision-keep-${decision.id}",
                        enabled = view.able,
                        filled = true,
                    ) {
                        view.desk.act(Missions.keep(view.id, decision.id))
                    }
            }
    }

internal fun LazyListScope.done(view: MissionView) {
    val parts =
        view.detail.parts.filter { it.state == PartState.DONE }.sortedByDescending { it.updatedAt }
    if (parts.isEmpty()) return nothing("No part is done yet.")
    items(parts, { "part-${it.id}" }, { "part" }) { part ->
        ItemRow(
            part.title,
            "part-${part.id}",
            PartTone.DONE,
            part.words(null, view.now),
            view.opens(part.session),
        )
    }
}
