package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal enum class Place(val label: String, val icon: ImageVector) {
    SESSIONS("Sessions", LineIcons.messagesSquare),
    FORGE("Forge", LineIcons.gitPullRequest),
    SETTINGS("Settings", LineIcons.settings),
}

@Composable
internal fun PlaceBar(current: Place, go: (Place) -> Unit, newSession: (() -> Unit)?) {
    val colors = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth().testTag("places")) {
        HorizontalDivider()
        Row(
            Modifier.heightIn(min = 64.dp).padding(horizontal = 8.dp),
            Arrangement.spacedBy(4.dp),
            Alignment.CenterVertically,
        ) {
            for (place in Place.entries) {
                val here = place == current
                Column(
                    Modifier.weight(1f)
                        .heightIn(min = 64.dp)
                        .selectable(here, role = Role.Tab) { go(place) }
                        .testTag("place-$place")
                        .padding(vertical = 6.dp),
                    Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
                    Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier.background(
                                if (here) colors.primaryContainer else Color.Transparent,
                                CircleShape,
                            )
                            .padding(horizontal = 16.dp, vertical = 4.dp)
                    ) {
                        Icon(
                            place.icon,
                            contentDescription = null,
                            Modifier.size(iconSize),
                            tint = if (here) colors.primary else colors.onSurfaceVariant,
                        )
                    }
                    Text(
                        place.label,
                        color = if (here) colors.onSurface else colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
            if (newSession != null)
                Surface(
                    onClick = newSession,
                    modifier =
                        Modifier.padding(start = 8.dp, end = 8.dp)
                            .size(52.dp)
                            .testTag("new-session")
                            .semantics { contentDescription = "New session" },
                    shape = MaterialTheme.shapes.large,
                    color = colors.primary,
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(LineIcons.plus, contentDescription = null, Modifier.size(24.dp))
                    }
                }
        }
    }
}

/** Two halves in a wide window, so that the line between them lies on a fold in the middle. */
@Composable
internal fun Panes(wide: Boolean, list: @Composable () -> Unit, detail: (@Composable () -> Unit)?) {
    Row(Modifier.fillMaxSize()) {
        if (wide) {
            Box(Modifier.weight(1f)) { list() }
            VerticalDivider()
        }
        Box(Modifier.weight(1f)) {
            when {
                detail != null -> detail()
                !wide -> list()
            }
        }
    }
}

@Composable
internal fun Quiet(icon: ImageVector, text: String, modifier: Modifier = Modifier) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        modifier.fillMaxWidth().padding(32.dp),
        Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, Modifier.size(32.dp), tint = color)
        Text(text, color = color, textAlign = TextAlign.Center)
    }
}
