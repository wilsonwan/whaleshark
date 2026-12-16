package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal enum class Place(val label: String, val icon: ImageVector) {
    SESSIONS("Sessions", LineIcons.messagesSquare),
    FORGE("Forge", LineIcons.anvil),
    BOTS("Bots", LineIcons.bot),
    USAGE("Usage", LineIcons.chartColumn),
    AUTOMATIONS("Automations", LineIcons.calendarClock),
}

private val railWidths = 84.dp..128.dp

/** A label in the rail keeps this much room from each of the rail's edges. */
private val railLabelInset = 12.dp

/**
 * The rail's width: room for the longest label at the text size the phone asks for, within
 * [railWidths]. Past the widest rail the labels shrink together instead.
 */
@Composable
internal fun railWidth(): Dp {
    val measurer = rememberTextMeasurer()
    val style = MaterialTheme.typography.labelMedium
    val density = LocalDensity.current
    return remember(style, density, measurer) {
        val longest =
            Place.entries.maxOf {
                measurer.measure(it.label, style, maxLines = 1, softWrap = false).size.width
            }
        with(density) { longest.toDp() + railLabelInset * 2 }
            .coerceIn(railWidths.start, railWidths.endInclusive)
    }
}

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

/**
 * The one label size for every place: the text style's size, which grows with the phone's text
 * size, until the longest label would no longer fit in [width].
 */
@Composable
private fun placeLabelSize(width: Dp): TextUnit {
    val measurer = rememberTextMeasurer()
    val style = MaterialTheme.typography.labelMedium
    val density = LocalDensity.current
    return remember(width, style, density, measurer) {
        val room = with(density) { width.roundToPx() }
        fun fits(size: TextUnit) =
            Place.entries.all {
                measurer
                    .measure(it.label, style.copy(fontSize = size), maxLines = 1, softWrap = false)
                    .size
                    .width <= room
            }
        var size = style.fontSize.value
        while (size > 6f && !fits(size.sp)) size -= 0.5f
        size.sp
    }
}

@Composable
private fun PlaceItem(place: Place, frame: Frame, labelSize: TextUnit, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val here = place == frame.place
    val color = if (here) colors.onSurface else colors.onSurfaceVariant
    Column(
        modifier
            .heightIn(min = 60.dp)
            .selectable(here, role = Role.Tab) { frame.go(place) }
            .testTag("place-$place")
            .padding(vertical = 4.dp),
        Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.background(
                    if (here) colors.surfaceContainerHighest else Color.Transparent,
                    CircleShape,
                )
                .size(54.dp, 30.dp),
            contentAlignment = Alignment.Center,
        ) {
            Icon(place.icon, contentDescription = null, Modifier.size(iconSize), tint = color)
        }
        Text(
            place.label,
            color = color,
            maxLines = 1,
            softWrap = false,
            style = MaterialTheme.typography.labelMedium.copy(fontSize = labelSize),
            textAlign = TextAlign.Center,
        )
    }
}

/**
 * The tabs along the lower edge of a narrow window. It keeps clear of the system bars below it; the
 * page above it does not.
 */
@Composable
internal fun PlaceBar(frame: Frame, modifier: Modifier = Modifier) {
    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceBright)
            .windowInsetsPadding(
                WindowInsets.systemBars
                    .union(WindowInsets.displayCutout)
                    .only(WindowInsetsSides.Bottom)
            )
            .testTag("places")
            .padding(start = 4.dp, top = 4.dp, end = 4.dp)
    ) {
        val places = LocalReading.current.places
        val labelSize = placeLabelSize(maxWidth / places.size - placeLabelGap)
        Row(verticalAlignment = Alignment.CenterVertically) {
            for (place in places) PlaceItem(place, frame, labelSize, Modifier.weight(1f))
        }
    }
}

private val placeLabelGap = 4.dp

@Composable
internal fun PlaceRail(frame: Frame) {
    val width = railWidth()
    Column(
        Modifier.width(width)
            .fillMaxHeight()
            .opens(frame.sheet)
            .testTag("places")
            .verticalScroll(rememberScrollState()),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterHorizontally,
    ) {
        Box(Modifier.heightIn(min = headerHeight), contentAlignment = Alignment.Center) {
            MenuButton(frame)
        }
        val labelSize = placeLabelSize(width - railLabelInset * 2)
        for (place in LocalReading.current.places) PlaceItem(
            place,
            frame,
            labelSize,
            Modifier.fillMaxWidth(),
        )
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
    Column(Modifier.fillMaxSize().opens(frame.sheet)) {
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
