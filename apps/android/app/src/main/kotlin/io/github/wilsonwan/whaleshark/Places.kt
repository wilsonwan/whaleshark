package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal enum class Place(val label: String, val icon: ImageVector) {
    SESSIONS("Sessions", LineIcons.messagesSquare),
    FORGE("Forge", LineIcons.anvil),
    BOTS("Bots", LineIcons.bot),
    USAGE("Usage", LineIcons.chartColumn),
    AUTOMATIONS("Automations", LineIcons.calendarClock),
}

internal val railWidth = 72.dp

/**
 * What every tab stands in. The [listWidth] is the width of the list beside a detail, and null in a
 * window that shows one of them at a time.
 */
internal class Frame(
    val place: Place,
    val listWidth: Dp?,
    val sheet: SideSheetState,
    val attention: Boolean,
    val go: (Place) -> Unit,
) {
    val wide
        get() = listWidth != null
}

@Composable
private fun PlaceItem(place: Place, frame: Frame, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val here = place == frame.place
    Box(
        modifier
            .height(touchTarget)
            .selectable(here, role = Role.Tab) { frame.go(place) }
            .testTag("place-$place"),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(54.dp, 34.dp)
                .background(
                    if (here) colors.surfaceContainerHighest else Color.Transparent,
                    CircleShape,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                place.icon,
                contentDescription = place.label,
                Modifier.size(iconSize),
                tint = if (here) colors.onSurface else colors.onSurfaceVariant,
            )
        }
    }
}

/**
 * The tabs along the lower edge of a narrow window. It keeps clear of the system bars below it; the
 * page above it does not.
 */
@Composable
internal fun PlaceBar(frame: Frame, modifier: Modifier = Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceBright)
            .windowInsetsPadding(
                WindowInsets.systemBars
                    .union(WindowInsets.displayCutout)
                    .only(WindowInsetsSides.Bottom)
            )
            .testTag("places")
            .padding(4.dp)
    ) {
        for (place in LocalReading.current.places) PlaceItem(place, frame, Modifier.weight(1f))
    }
}

@Composable
internal fun PlaceRail(frame: Frame) {
    Column(
        Modifier.width(railWidth)
            .fillMaxHeight()
            .opens(frame.sheet)
            .testTag("places")
            .verticalScroll(rememberScrollState()),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterHorizontally,
    ) {
        Box(Modifier.heightIn(min = headerHeight), contentAlignment = Alignment.Center) {
            MenuButton(frame)
        }
        for (place in LocalReading.current.places) PlaceItem(place, frame, Modifier.fillMaxWidth())
    }
}

@Composable
internal fun MenuButton(frame: Frame) {
    RoundAction(
        LineIcons.menu,
        "Menu",
        "side-sheet-open",
        state = "A connection needs attention".takeIf { frame.attention },
    ) {
        frame.sheet.open = true
    }
}

/** The first page of a tab, with the way to the side sheet. */
@Composable
internal fun TabPage(
    frame: Frame,
    actions: List<HeaderAction> = emptyList(),
    title: String = frame.place.label,
    search: HeaderSearch? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val gestures =
        if (frame.wide && frame.place == Place.SESSIONS) Modifier else Modifier.opens(frame.sheet)
    Column(Modifier.fillMaxSize().then(gestures)) {
        Header(
            title,
            actions = actions,
            search = search,
            leading = if (frame.wide) null else ({ MenuButton(frame) }),
        )
        Panel(content = content)
    }
}

/** A list and what was chosen from it, with the line between them on a fold in the middle. */
@Composable
internal fun Panes(
    listWidth: Dp?,
    list: @Composable () -> Unit,
    detail: (@Composable () -> Unit)?,
) {
    Row(Modifier.fillMaxSize()) {
        if (listWidth != null) Box(Modifier.width(listWidth).padding(end = paneGap)) { list() }
        Box(Modifier.weight(1f).padding(start = if (listWidth == null) 0.dp else paneGap)) {
            when {
                detail != null -> detail()
                listWidth == null -> list()
                else -> Page(null, null) {}
            }
        }
    }
}

internal val paneGap = 3.dp

@Composable
internal fun Quiet(icon: ImageVector, text: String, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    Column(
        modifier.fillMaxWidth().padding(32.dp),
        Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(72.dp).background(colors.surfaceContainer, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(32.dp),
                tint = colors.onSurfaceVariant,
            )
        }
        Text(text, color = colors.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}
