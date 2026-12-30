package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.CornerSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutModifier
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.pageTitle
import io.github.wilsonwan.whaleshark.theme.sheetCorner

internal val headerHeight = 66.dp
private val barSide = 14.dp
private val innerCorner = CornerSize(10.dp)
private val buttonRing = 2.dp
private val cardMargin = 10.dp

/** What a page stands on. */
internal enum class Ground {
    /** A narrow window: the header is on the page background, with a sheet under it. */
    SHEET,
    /** The right side of a wide window: the whole page is one card. */
    CARD,
    /** The left side of a wide window: all of it is on the page background. */
    LIST,
}

internal val LocalGround = staticCompositionLocalOf { Ground.SHEET }

private val LocalOnSheet = staticCompositionLocalOf { false }

/** The fill of a button or a bar, which is lighter on a sheet than on the page background. */
@Composable
@ReadOnlyComposable
internal fun fillColor() =
    if (LocalOnSheet.current) MaterialTheme.colorScheme.surfaceContainer
    else MaterialTheme.colorScheme.surfaceContainerHighest

@Composable
internal fun OnSheet(content: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    CompositionLocalProvider(
        LocalOnSheet provides true,
        LocalContentColor provides colors.onSurface,
        content = content,
    )
}

internal val sheetShape = RoundedCornerShape(topStart = sheetCorner, topEnd = sheetCorner)
private val cardShape = RoundedCornerShape(sheetCorner)

/** The ground of a sheet or a card, with the line along its top edge. */
@Composable
internal fun Modifier.sheet(shape: Shape = sheetShape): Modifier {
    val look = LocalLookColors.current
    return clip(shape).drawBehind {
        val line = 1.dp.toPx()
        drawRect(look.sheetLine)
        drawRoundRect(
            look.sheet,
            Offset(0f, line),
            Size(size.width, size.height + sheetCorner.toPx()),
            CornerRadius(sheetCorner.toPx()),
        )
    }
}

@Composable
internal fun Modifier.bottomInset() =
    windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))

internal class HeaderAction(
    val key: Any,
    val entry: MenuEntry? = null,
    val button: @Composable (Shape) -> Unit,
) {
    constructor(
        icon: ImageVector,
        label: String,
        tag: String,
        enabled: Boolean = true,
        active: Boolean = false,
        onClick: () -> Unit,
    ) : this(
        tag,
        MenuEntry(label, icon, enabled = enabled, tag = tag, act = onClick),
        { shape ->
            RoundAction(
                icon,
                label,
                tag,
                enabled = enabled,
                active = active,
                shape = shape,
                onClick = onClick,
            )
        },
    )
}

/**
 * A search that takes the place of the buttons and the title, with [chips] in a row under it. The
 * [text] is only what it starts with. When it appears it takes the focus, unless it was there
 * before and [returns].
 */
internal class HeaderSearch(
    val text: String,
    val label: String,
    val tag: String,
    val change: (String) -> Unit,
    val submit: () -> Unit = {},
    val chips: (@Composable () -> Unit)? = null,
    val searchKey: Any? = null,
    val returns: Boolean = false,
    val close: () -> Unit,
)

internal val LocalStaticHeader = staticCompositionLocalOf { false }

/** A button of a header. It is drawn a little smaller than the area that takes a touch. */
@Composable
internal fun HeaderSurface(
    onClick: () -> Unit,
    modifier: Modifier,
    interaction: Modifier,
    enabled: Boolean,
    shape: Shape,
    color: Color,
    contentColor: Color,
    content: @Composable () -> Unit,
) {
    val still = LocalStaticHeader.current
    val presses = remember { MutableInteractionSource() }
    Box(
        if (still) modifier
        else modifier.then(interaction).clickable(presses, null, enabled, onClick = onClick),
        propagateMinConstraints = true,
    ) {
        Box(
            Modifier.padding(buttonRing)
                .clip(shape)
                .background(color)
                .then(if (still) Modifier else Modifier.indication(presses, ripple())),
            propagateMinConstraints = true,
        ) {
            CompositionLocalProvider(LocalContentColor provides contentColor, content = content)
        }
    }
}

/**
 * The [state] is also a dot on the button. A [muted] one looks disabled, but says why if pressed.
 */
@Composable
internal fun RoundAction(
    icon: ImageVector,
    label: String,
    tag: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    active: Boolean = false,
    state: String? = null,
    muted: Boolean = false,
    shape: Shape = CircleShape,
    focus: FocusRequester? = null,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(modifier) {
        HeaderSurface(
            onClick,
            Modifier.size(touchTarget),
            Modifier.then(
                    if (focus == null) Modifier else Modifier.focusRequester(focus).focusable()
                )
                .testTag(tag)
                .semantics {
                    contentDescription = label
                    if (state != null) stateDescription = state
                },
            enabled,
            shape,
            if (active) colors.primaryContainer else fillColor(),
            when {
                !enabled || muted -> colors.onSurfaceVariant
                active -> colors.primary
                else -> colors.onSurface
            },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, Modifier.size(iconSize))
            }
        }
        if (state != null)
            Box(
                Modifier.align(Alignment.TopEnd)
                    .background(
                        if (LocalOnSheet.current) colors.surfaceBright else colors.surfaceDim,
                        CircleShape,
                    )
                    .padding(2.dp)
                    .size(9.dp)
                    .background(
                        LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                        CircleShape,
                    )
            )
    }
}

@Composable
internal fun HeaderActions(
    actions: List<HeaderAction>,
    menu: (@Composable (Shape) -> Unit)? = null,
) {
    val last = actions.size + if (menu == null) -1 else 0
    fun shape(index: Int) =
        CircleShape.copy(
            topStart = if (index == 0) CircleShape.topStart else innerCorner,
            bottomStart = if (index == 0) CircleShape.bottomStart else innerCorner,
            topEnd = if (index == last) CircleShape.topEnd else innerCorner,
            bottomEnd = if (index == last) CircleShape.bottomEnd else innerCorner,
        )
    Row {
        for ((index, action) in actions.withIndex()) key(action.key) { action.button(shape(index)) }
        menu?.invoke(shape(last))
    }
}

@Composable
internal fun Header(
    title: String?,
    back: (() -> Unit)? = null,
    menu: List<MenuEntry> = emptyList(),
    icon: MachineIcon? = null,
    actions: List<HeaderAction> = emptyList(),
    search: HeaderSearch? = null,
    leading: (@Composable () -> Unit)? = null,
    detail: (@Composable () -> Unit)? = null,
    menuFocus: FocusRequester? = null,
    compactActions: Boolean = false,
    large: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    /** Stands before the title, as the icon of a project does. */
    mark: (@Composable () -> Unit)? = null,
    press: TitlePress? = null,
) {
    if (search != null) {
        SearchHeader(search)
        return
    }
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = headerHeight)
            .padding(horizontal = if (compactActions) 6.dp else barSide)
            .padding(top = 6.dp, bottom = 12.dp),
        Arrangement.spacedBy(if (compactActions) 4.dp else 8.dp),
        Alignment.CenterVertically,
    ) {
        if (back != null) RoundAction(LineIcons.arrowLeft, "Back", "back", onClick = back)
        leading?.invoke()
        if (icon != null)
            ProvideTextStyle(MaterialTheme.typography.titleLarge) {
                ConnectionIcon(icon, Modifier.padding(start = 4.dp))
            }
        @Composable
        fun Words(modifier: Modifier) =
            Text(
                title.orEmpty(),
                if (title == null) modifier else modifier.semantics { heading() },
                color = MaterialTheme.colorScheme.onSurface,
                style =
                    when {
                        large -> pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp)
                        detail == null -> MaterialTheme.typography.titleLarge
                        else -> MaterialTheme.typography.titleMedium
                    },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        Column(Modifier.weight(1f).padding(horizontal = if (compactActions) 2.dp else 4.dp)) {
            if (press == null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    mark?.invoke()
                    Words(Modifier)
                }
                detail?.invoke()
            } else TitleButton(press, mark, detail) { Words(it) }
        }
        if (menu.isEmpty()) HeaderActions(actions)
        else if (actions.isEmpty() || actions.any { it.entry == null })
            HeaderActions(actions) { HeaderMenu(title.orEmpty(), menu, it, menuFocus) }
        else
            BoxWithConstraints {
                val titleRoom = if (title == null) 0.dp else touchTarget
                val trailingRoom = if (trailing == null) 0.dp else touchTarget + 8.dp
                val slots = ((maxWidth - titleRoom - trailingRoom) / touchTarget).toInt()
                val visible = (slots - 1).coerceIn(0, actions.size)
                val entries = menu + actions.drop(visible).mapNotNull { it.entry }
                HeaderActions(actions.take(visible)) {
                    HeaderMenu(title.orEmpty(), entries, it, menuFocus)
                }
            }
        trailing?.invoke()
    }
}

/** One entry of a page's menu; [divided] draws a line above it, [alert] the error colour. */
internal class MenuEntry(
    val label: String,
    val icon: ImageVector,
    val divided: Boolean = false,
    val enabled: Boolean = true,
    val alert: Boolean = false,
    val tag: String = "menu-$label",
    /** A second line under the label, in smaller, quieter text. */
    val detail: String? = null,
    val act: () -> Unit,
)

private object AsksForNoWidth : LayoutModifier {
    override fun MeasureScope.measure(measurable: Measurable, constraints: Constraints) =
        measurable.measure(constraints).run { layout(width, height) { place(0, 0) } }

    override fun IntrinsicMeasureScope.maxIntrinsicWidth(
        measurable: IntrinsicMeasurable,
        height: Int,
    ) = 0
}

@Composable
internal fun MenuItem(
    label: String,
    icon: ImageVector?,
    tag: String,
    detail: String? = null,
    /** Whether a long [detail] takes more rows instead of making the menu wider. */
    detailWraps: Boolean = false,
    enabled: Boolean = true,
    alert: Boolean = false,
    /** Whether this is the chosen one, in a menu of which one entry always is. */
    chosen: Boolean? = null,
    choose: () -> Unit,
) =
    DropdownMenuItem(
        text = {
            Column(Modifier.padding(vertical = if (enabled || detail == null) 0.dp else 6.dp)) {
                Text(label)
                detail?.let {
                    Text(
                        it,
                        if (detailWraps) Modifier.then(AsksForNoWidth) else Modifier,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        },
        leadingIcon = icon?.let { { Icon(it, contentDescription = null, Modifier.size(20.dp)) } },
        trailingIcon =
            if (chosen != true) null
            else ({ Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp)) }),
        enabled = enabled,
        colors =
            if (alert)
                MaterialTheme.colorScheme.error.let {
                    MenuDefaults.itemColors(textColor = it, leadingIconColor = it)
                }
            else MenuDefaults.itemColors(),
        modifier =
            Modifier.heightIn(min = touchTarget).testTag(tag).semantics {
                if (chosen != null) selected = chosen
            },
        onClick = choose,
    )

@Composable
private fun HeaderMenu(
    title: String,
    menu: List<MenuEntry>,
    shape: Shape,
    focus: FocusRequester?,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    Box {
        RoundAction(
            LineIcons.ellipsisVertical,
            "Menu",
            "menu-$title",
            shape = shape,
            focus = focus,
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            for (entry in menu) key(entry.tag) {
                if (entry.divided) HorizontalDivider(Modifier.padding(vertical = 4.dp))
                MenuItem(
                    entry.label,
                    entry.icon,
                    entry.tag,
                    entry.detail,
                    enabled = entry.enabled,
                    alert = entry.alert,
                ) {
                    open = false
                    entry.act()
                }
            }
        }
    }
}

/** What pressing the title of a page opens, with a [mark] of its state after the title. */
internal class TitlePress(val label: String, val mark: TitleMark?, val act: () -> Unit)

internal class TitleMark(val icon: ImageVector, val word: String)

@Composable
private fun TitleButton(
    press: TitlePress,
    mark: (@Composable () -> Unit)?,
    detail: (@Composable () -> Unit)?,
    title: @Composable (Modifier) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.clip(MaterialTheme.shapes.small)
            .then(
                if (LocalStaticHeader.current) Modifier
                else
                    Modifier.clickable(
                        onClickLabel = press.label,
                        role = Role.Button,
                        onClick = press.act,
                    )
            )
            .testTag("title-press")
            .heightIn(min = touchTarget),
        Arrangement.Center,
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            mark?.let { Box(Modifier.padding(end = 4.dp)) { it() } }
            title(Modifier.weight(1f, fill = false))
            press.mark?.let {
                Icon(
                    it.icon,
                    contentDescription = it.word,
                    Modifier.size(16.dp).testTag("title-mark"),
                    tint = colors.onSurfaceVariant,
                )
            }
            Icon(
                LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(18.dp).testTag("title-chevron"),
                tint = colors.onSurfaceVariant,
            )
        }
        detail?.invoke()
    }
}

@Composable
internal fun SearchHeader(search: HeaderSearch) {
    Column(Modifier.fillMaxWidth()) {
        SearchField(search, Modifier.padding(start = 16.dp, top = 6.dp, end = 16.dp))
        if (search.chips != null)
            Row(
                Modifier.fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp)
                    .padding(top = 6.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                search.chips()
            }
        Spacer(Modifier.height(if (search.chips == null) 12.dp else 8.dp))
    }
}

/**
 * Handles Back before the pages do, also in a list beside them. The handler that was added last is
 * asked first, so this one is added once the pages of a recreated window have theirs.
 */
@Composable
internal fun BackBeforePages(back: () -> Unit) {
    var placed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { placed = true }
    if (placed) BackHandler(onBack = back)
}

@Composable
private fun SearchField(search: HeaderSearch, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var asked by rememberSaveable { mutableStateOf(search.returns) }
    LaunchedEffect(Unit) {
        if (!asked) focus.requestFocus()
        asked = true
    }
    val field = key(search.searchKey) { rememberTextFieldState(search.text) }
    val current by rememberUpdatedState(search)
    LaunchedEffect(field) {
        snapshotFlow { field.text.toString() }
            .collect { if (it != current.text) current.change(it) }
    }
    BackBeforePages(search.close)
    Surface(modifier, CircleShape, fillColor(), colors.onSurface) {
        Row(
            Modifier.padding(start = 16.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.search,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = colors.onSurfaceVariant,
            )
            BasicTextField(
                field,
                Modifier.weight(1f)
                    .heightIn(min = touchTarget)
                    .focusRequester(focus)
                    .testTag(search.tag)
                    .semantics { contentDescription = search.label },
                textStyle =
                    MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                onKeyboardAction = {
                    search.submit()
                    keyboard?.hide()
                },
                lineLimits = TextFieldLineLimits.SingleLine,
                cursorBrush = SolidColor(colors.primary),
                decorator = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (field.text.isEmpty())
                            Text(
                                search.label,
                                color = colors.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        inner()
                    }
                },
            )
            IconAction(LineIcons.x, "Close search", "${search.tag}-close", onClick = search.close)
        }
    }
}

/** Holds what stays at the lower edge of a page, and gives it the height it may grow to. */
@Composable
internal fun PageBottom(bottom: @Composable (room: Dp) -> Unit) {
    BoxWithConstraints(
        Modifier.fillMaxWidth().keepsLinesAbove().bottomInset(),
        contentAlignment = Alignment.BottomCenter,
    ) {
        bottom(maxHeight)
    }
}

/**
 * What a page stands on, down to the lower edge of the window. The [header] and the [content] move
 * while pages change and the [bottom] does not.
 */
@Composable
internal fun PageGround(
    header: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    bottom: (@Composable (room: Dp) -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val slide = Modifier.slidesWithPage()
    @Composable
    fun body(modifier: Modifier, head: @Composable () -> Unit = {}) {
        Layout(
            contents =
                listOf(
                    { if (bottom != null) PageBottom(bottom) },
                    {
                        Column(
                            slide.then(if (bottom == null) Modifier.bottomInset() else Modifier)
                        ) {
                            head()
                            if (LocalPageMoves.current) FoundAnywhere { content() } else content()
                        }
                    },
                ),
            modifier = modifier,
        ) { (foot, main), constraints ->
            val low = foot.firstOrNull()?.measure(constraints.copy(minHeight = 0))
            val room = (constraints.maxHeight - (low?.height ?: 0)).coerceAtLeast(0)
            val upper = main.first().measure(Constraints.fixed(constraints.maxWidth, room))
            layout(constraints.maxWidth, constraints.maxHeight) {
                upper.place(0, 0)
                low?.place(0, constraints.maxHeight - low.height)
            }
        }
    }
    when (LocalGround.current) {
        Ground.SHEET ->
            Column(modifier.fillMaxSize()) {
                Box(slide) { header() }
                OnSheet { body(Modifier.weight(1f).fillMaxWidth().sheet()) }
            }
        Ground.CARD ->
            Box(
                modifier
                    .fillMaxSize()
                    .padding(start = paneGap / 2, end = cardMargin, bottom = cardMargin)
            ) {
                OnSheet { body(Modifier.fillMaxSize().sheet(cardShape), header) }
            }
        Ground.LIST -> body(modifier.fillMaxSize(), header)
    }
}

@Composable
internal fun Page(
    title: String?,
    back: (() -> Unit)?,
    modifier: Modifier = Modifier,
    menu: List<MenuEntry> = emptyList(),
    icon: MachineIcon? = null,
    actions: List<HeaderAction> = emptyList(),
    search: HeaderSearch? = null,
    detail: (@Composable () -> Unit)? = null,
    menuFocus: FocusRequester? = null,
    compactActions: Boolean = false,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    press: TitlePress? = null,
    bottom: (@Composable (room: Dp) -> Unit)? = null,
    /** See [Header]. */
    mark: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    PageGround(
        {
            Header(
                title,
                back,
                menu,
                icon,
                actions,
                search,
                detail = detail,
                leading = leading,
                menuFocus = menuFocus,
                compactActions = compactActions,
                trailing = trailing,
                press = press,
                mark = mark,
            )
        },
        modifier,
        bottom,
        content,
    )
}
