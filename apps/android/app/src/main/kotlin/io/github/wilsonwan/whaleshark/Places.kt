package io.github.wilsonwan.whaleshark

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.projectsIcon
import io.github.wilsonwan.whaleshark.theme.rowCorner

/** The [tab] is the name under the icon where the whole [label] is too long. */
internal enum class Place(val label: String, val icon: ImageVector, val tab: String = label) {
    SESSIONS("Sessions", LineIcons.messagesSquare),
    FORGE("Forge", LineIcons.anvil),
    BOTS("Bots", LineIcons.bot),
    USAGE("Usage", LineIcons.chartColumn),
    MISSIONS("Projects", projectsIcon),
    AUTOMATIONS("Automations", LineIcons.calendarClock, "Automate"),
}

internal val railWidth = 84.dp

/**
 * What every tab stands in. The [listWidth] is the width of the list beside a detail, and null in a
 * window that shows one of them at a time.
 */
internal class Frame(
    val place: Place,
    val listWidth: Dp?,
    val sheet: SideSheetState,
    val attention: Boolean,
    /** The tab that is marked as the open one, or null while the page belongs to none. */
    val marked: Place? = place,
    /** The run of an automation that waits for the person, or else one that works. */
    val run: RunState? = null,
    /** How much waits for the person in the projects. */
    val waiting: Long = 0,
    val go: (Place) -> Unit,
) {
    val wide
        get() = listWidth != null
}

@Composable
private fun PlaceItem(place: Place, frame: Frame, label: TextStyle, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val here = place == frame.marked
    val run = frame.run?.takeIf { place == Place.AUTOMATIONS }
    val waiting = frame.waiting.takeIf { it > 0 && place == Place.MISSIONS }
    val presses = remember { MutableInteractionSource() }
    val fill by
        animateColorAsState(
            if (here) colors.surfaceContainerHigh else colors.surfaceContainerHigh.copy(alpha = 0f),
            tween(if (here) TAB_IN else TAB_OUT),
        )
    Box(
        modifier
            .selectable(here, presses, null, role = Role.Tab) { frame.go(place) }
            .testTag("place-$place")
            .semantics {
                contentDescription =
                    listOfNotNull(place.label, run?.words, waiting?.let { "$it for you" })
                        .joinToString()
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.widthIn(max = tabWidth)
                .fillMaxWidth()
                .heightIn(min = 54.dp)
                .clip(tabShape)
                .drawBehind { drawRect(fill) }
                .indication(presses, ripple())
                .padding(horizontal = tabInset, vertical = 5.dp)
                .clearAndSetSemantics {},
            Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
            Alignment.CenterHorizontally,
        ) {
            val tint = if (here) colors.onSurface else colors.onSurfaceVariant
            Box {
                Icon(place.icon, contentDescription = null, Modifier.size(iconSize), tint = tint)
                if (run != null)
                    RunDot(run, Modifier.align(Alignment.TopEnd).offset(x = 7.dp, y = (-5).dp))
                if (waiting != null)
                    Dot(
                        LocalWhalesharkColors.current[ColorTokens.highlightIcon],
                        Modifier.align(Alignment.TopEnd)
                            .offset(x = 7.dp, y = (-5).dp)
                            .testTag("place-projects-wait"),
                    )
            }
            Text(
                place.tab,
                color = tint,
                fontWeight = if (here) FontWeight.SemiBold else FontWeight.Normal,
                softWrap = false,
                maxLines = 1,
                style = label,
            )
        }
    }
}

@Composable
private fun RunDot(run: RunState, modifier: Modifier) =
    Dot(
        LocalWhalesharkColors.current[
                if (run == RunState.NEEDS_YOU) ColorTokens.highlightIcon
                else ColorTokens.statusWorking],
        modifier.testTag("place-run-$run"),
    )

/** The places the person shows, and those where something waits, which nothing else says. */
@Composable
internal fun Frame.places(): List<Place> {
    val places = LocalReading.current.places
    return places +
        listOfNotNull(
            Place.MISSIONS.takeIf { waiting > 0 && it !in places },
            Place.AUTOMATIONS.takeIf { run == RunState.NEEDS_YOU && it !in places },
        )
}

/** One size for the names of all tabs, at which the longest fits in [width]. */
@Composable
private fun tabLabel(places: List<Place>, width: Dp): TextStyle {
    val style = MaterialTheme.typography.labelMedium
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(places, width, style, measurer, density) {
        val bold = style.copy(fontWeight = FontWeight.SemiBold)
        val widest = places.maxOf { measurer.measure(it.tab, bold).size.width }
        val room = with(density) { (minOf(width, tabWidth) - tabInset * 2).toPx() }
        val scale = (room / widest).coerceAtMost(1f)
        style.copy(fontSize = style.fontSize * scale, lineHeight = style.lineHeight * scale)
    }
}

private val tabInset = 3.dp
private val tabWidth = 74.dp
private val tabShape = RoundedCornerShape(27.dp)
private const val TAB_IN = 150
private const val TAB_OUT = 100

/**
 * The tabs along the lower edge of a narrow window. It keeps clear of the system bars below it; the
 * page above it does not.
 */
@Composable
internal fun PlaceBar(frame: Frame, modifier: Modifier = Modifier) {
    val line = LocalLookColors.current.boxLine
    val places = frame.places()
    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .pointerInput(Unit) { detectTapGestures {} }
            .background(MaterialTheme.colorScheme.surfaceBright)
            .windowInsetsPadding(
                WindowInsets.systemBars
                    .union(WindowInsets.displayCutout)
                    .only(WindowInsetsSides.Bottom)
            )
            .testTag("places")
            .drawBehind { drawRect(line, size = Size(size.width, 1.dp.toPx())) }
            .padding(horizontal = 4.dp, vertical = 4.dp)
    ) {
        val label = tabLabel(places, maxWidth / places.size)
        Row { for (place in places) PlaceItem(place, frame, label, Modifier.weight(1f)) }
    }
}

@Composable
internal fun PlaceRail(frame: Frame) {
    val places = frame.places()
    val label = tabLabel(places, tabWidth)
    Column(
        Modifier.width(railWidth)
            .fillMaxHeight()
            .opens(frame.sheet)
            .testTag("places")
            .verticalScroll(rememberScrollState())
            .bottomInset(),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterHorizontally,
    ) {
        Box(Modifier.padding(top = 2.dp, bottom = 4.dp)) { MenuButton(frame) }
        for (place in places) PlaceItem(
            place,
            frame,
            label,
            Modifier.fillMaxWidth().padding(horizontal = 4.dp),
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

/** The room above text at the top of a sheet, which its round corners would cut. */
@Composable
@ReadOnlyComposable
internal fun cornerRoom() = if (LocalGround.current == Ground.SHEET) 12.dp else 0.dp

/** The room around a switch at the top of a sheet, clear of its round corners. */
@Composable
@ReadOnlyComposable
internal fun switchRoom() =
    PaddingValues(
        start = 16.dp,
        top = if (LocalGround.current == Ground.SHEET) 16.dp else 0.dp,
        end = 16.dp,
        bottom = 4.dp,
    )

/**
 * The first page of a tab, with the way to the side sheet. The [switch] keeps its place at the top
 * of the sheet while the rest scrolls. Pulling the content down does the [refresh]. The [bottom]
 * keeps its place at the lower edge while pages change, and is given the height it may grow to.
 */
@Composable
internal fun TabPage(
    frame: Frame,
    actions: List<HeaderAction> = emptyList(),
    title: String = frame.place.label,
    search: HeaderSearch? = null,
    menu: List<MenuEntry> = emptyList(),
    /** Stands before the title, instead of the button for the places. */
    leading: (@Composable () -> Unit)? = null,
    refresh: Refresh? = null,
    switch: (@Composable () -> Unit)? = null,
    bottom: (@Composable (room: Dp) -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val narrow = LocalGround.current == Ground.SHEET
    val gestures =
        if (frame.wide && frame.place == Place.SESSIONS) Modifier else Modifier.opens(frame.sheet)
    PageGround(
        {
            Header(
                title,
                menu = menu,
                actions = actions,
                search = search,
                leading = leading ?: if (narrow) ({ MenuButton(frame) }) else null,
                large = !narrow,
            )
        },
        gestures,
        bottom,
    ) {
        switch?.invoke()
        PullArea(refresh, Modifier.weight(1f).fillMaxWidth()) { Column(content = content) }
    }
}

/**
 * A list and what was chosen from it, with the line between them on a fold in the middle. While
 * nothing is chosen, [empty] stands in its place.
 */
@Composable
internal fun Panes(
    listWidth: Dp?,
    list: @Composable () -> Unit,
    detail: (@Composable () -> Unit)?,
    empty: @Composable () -> Unit = { Page(null, null) {} },
) {
    if (listWidth == null) (detail ?: list)()
    else
        Row(Modifier.fillMaxSize()) {
            ListGround(Modifier.width(listWidth)) { list() }
            Box(Modifier.weight(1f)) { (detail ?: empty)() }
        }
}

/** The left side of a wide window, up to the fold. */
@Composable
internal fun ListGround(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalGround provides Ground.LIST) {
        Box(modifier.padding(end = paneGap / 2)) { content() }
    }
}

/** The room between a list and the card beside it, with the fold in it. */
internal val paneGap = 8.dp

@Composable
internal fun Quiet(
    icon: ImageVector,
    text: String,
    modifier: Modifier = Modifier,
    under: @Composable () -> Unit = {},
) {
    val colors = MaterialTheme.colorScheme
    Column(
        modifier.fillMaxWidth().padding(32.dp),
        Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(64.dp).background(colors.surfaceContainer, RoundedCornerShape(rowCorner)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(28.dp),
                tint = colors.onSurfaceVariant,
            )
        }
        Text(text, color = colors.onSurfaceVariant, textAlign = TextAlign.Center)
        under()
    }
}

/** The most lines for a title or a sentence in a list. Large text wraps, as little of it fits. */
@Composable
@ReadOnlyComposable
internal fun rowLines() = if (LocalDensity.current.fontScale > LARGE_TEXT) 3 else 1

internal const val LARGE_TEXT = 1.3f
