package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.rowCorner

private const val SHOWN_AT_FIRST = 10

/** The sessions of the project on all its computers, in the order of the list of sessions. */
internal fun JoinedProject.sessions(
    sources: List<HomeSource>,
    now: Long,
    saved: List<String> = emptyList(),
): List<HomeRow> {
    val rows = sources.flatMap { source ->
        val id = on(source.id)?.id
        if (id == null) emptyList()
        else
            source.directory
                .sessions()
                .filter { it.session.project == id }
                .map { HomeRow(source.id, it) }
    }
    return homeList(rows, now, across = sources.across(), pins = sources.pinOrder(saved)).all
}

@Composable
internal fun NewSessionHere(start: () -> Unit) {
    val color = MaterialTheme.colorScheme.primary
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(role = Role.Button, onClick = start)
            .testTag("new-session-here")
            .heightIn(min = 56.dp)
            .padding(horizontal = 12.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.squarePen, contentDescription = null, Modifier.size(24.dp), color)
        Text(
            "New session here",
            color = color,
            fontWeight = FontWeight.Medium,
            style = MaterialTheme.typography.bodyLarge,
        )
    }
}

internal fun LazyListScope.projectSessions(
    rows: List<HomeRow>,
    sources: List<HomeSource>,
    now: Long,
    several: Boolean,
    sheet: ProjectEditor,
    menu: MutableState<RowMenu?>,
) {
    if (rows.isEmpty()) return
    item("sessions") { Group("Sessions") }
    val shown = if (sheet.showsAll) rows else rows.take(SHOWN_AT_FIRST)
    items(shown, { it.key }, { "session" }) { row ->
        val doors = LocalProjectDoors.current
        SessionItem(
            row.row,
            sources.first { it.id == row.connection },
            now,
            selected = false,
            showConnection = several,
            showProject = false,
            menu = menu,
            starter = row.starter,
        ) {
            doors?.session?.invoke(row.connection, it)
        }
    }
    if (shown.size < rows.size)
        item("all-sessions") {
            Action(
                "Show all ${rows.size}",
                "all-project-sessions",
                Modifier.padding(horizontal = 20.dp),
            ) {
                sheet.showsAll = true
            }
        }
}
