package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val headerHeight = 68.dp
private val panelCorner = 28.dp
private val innerCorner = CornerSize(10.dp)

internal class HeaderAction(val key: Any, val button: @Composable (Shape) -> Unit) {
    constructor(
        icon: ImageVector,
        label: String,
        tag: String,
        enabled: Boolean = true,
        active: Boolean = false,
        onClick: () -> Unit,
    ) : this(
        tag,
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

/** A search that takes the place of the title. The [text] is only what it starts with. */
internal class HeaderSearch(
    val text: String,
    val label: String,
    val tag: String,
    val change: (String) -> Unit,
    val submit: () -> Unit = {},
    val close: () -> Unit,
)

internal val LocalStaticHeader = staticCompositionLocalOf { false }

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
    if (LocalStaticHeader.current) Surface(modifier, shape, color, contentColor, content = content)
    else
        Surface(
            onClick,
            modifier.then(interaction),
            enabled,
            shape,
            color,
            contentColor,
            content = content,
        )
}

/** The [state] is also a dot on the button. */
@Composable
internal fun RoundAction(
    icon: ImageVector,
    label: String,
    tag: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    active: Boolean = false,
    state: String? = null,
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
            if (active) colors.primaryContainer else colors.surfaceContainerHighest,
            when {
                !enabled -> colors.onSurfaceVariant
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
                    .background(colors.surfaceDim, CircleShape)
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
private fun HeaderActions(actions: List<HeaderAction>, menu: (@Composable (Shape) -> Unit)?) {
    val last = actions.size + if (menu == null) -1 else 0
    fun shape(index: Int) =
        CircleShape.copy(
            topStart = if (index == 0) CircleShape.topStart else innerCorner,
            bottomStart = if (index == 0) CircleShape.bottomStart else innerCorner,
            topEnd = if (index == last) CircleShape.topEnd else innerCorner,
            bottomEnd = if (index == last) CircleShape.bottomEnd else innerCorner,
        )
    Row(Modifier, Arrangement.spacedBy(2.dp)) {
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
) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = headerHeight)
            .padding(horizontal = if (compactActions) 6.dp else 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(if (compactActions) 4.dp else 8.dp),
        Alignment.CenterVertically,
    ) {
        if (search != null) SearchField(search, Modifier.weight(1f))
        else {
            if (back != null) RoundAction(LineIcons.arrowLeft, "Back", "back", onClick = back)
            leading?.invoke()
            if (icon != null)
                ProvideTextStyle(MaterialTheme.typography.titleLarge) {
                    ConnectionIcon(icon, Modifier.padding(start = 4.dp))
                }
            Column(Modifier.weight(1f).padding(horizontal = if (compactActions) 2.dp else 4.dp)) {
                Text(
                    title.orEmpty(),
                    if (title == null) Modifier else Modifier.semantics { heading() },
                    fontWeight = FontWeight.SemiBold,
                    style =
                        if (detail == null) MaterialTheme.typography.titleLarge
                        else MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                detail?.invoke()
            }
        }
        HeaderActions(
            actions,
            if (menu.isEmpty()) null
            else ({ shape -> HeaderMenu(title.orEmpty(), menu, shape, menuFocus) }),
        )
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
    val act: () -> Unit,
)

@Composable
internal fun RoundMenu(open: Boolean, dismiss: () -> Unit, content: @Composable () -> Unit) =
    DropdownMenu(
        expanded = open,
        onDismissRequest = dismiss,
        shape = MaterialTheme.shapes.large,
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        CoverConversation()
        content()
    }

@Composable
internal fun MenuItem(
    label: String,
    icon: ImageVector?,
    tag: String,
    detail: String? = null,
    enabled: Boolean = true,
    alert: Boolean = false,
    choose: () -> Unit,
) =
    DropdownMenuItem(
        text = {
            Column {
                Text(label)
                detail?.let {
                    Text(
                        it,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        },
        leadingIcon = icon?.let { { Icon(it, contentDescription = null, Modifier.size(20.dp)) } },
        enabled = enabled,
        colors =
            if (alert)
                MaterialTheme.colorScheme.error.let {
                    MenuDefaults.itemColors(textColor = it, leadingIconColor = it)
                }
            else MenuDefaults.itemColors(),
        modifier = Modifier.heightIn(min = touchTarget).testTag(tag),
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

@Composable
private fun SearchField(search: HeaderSearch, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var asked by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!asked) focus.requestFocus()
        asked = true
    }
    val field = rememberTextFieldState(search.text)
    val current by rememberUpdatedState(search)
    LaunchedEffect(field) {
        snapshotFlow { field.text.toString() }
            .collect { if (it != current.text) current.change(it) }
    }
    BackHandler(onBack = search.close)
    Surface(modifier, CircleShape, colors.surfaceContainerHighest, colors.onSurface) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconAction(
                LineIcons.arrowLeft,
                "Close search",
                "${search.tag}-close",
                onClick = search.close,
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
            if (field.text.isNotEmpty())
                IconAction(LineIcons.x, "Clear", "${search.tag}-clear") { field.clearText() }
        }
    }
}

/** What a page holds under its header, down to the lower edge of the window. */
@Composable
internal fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Surface(
        modifier.fillMaxSize(),
        RoundedCornerShape(topStart = panelCorner, topEnd = panelCorner),
        MaterialTheme.colorScheme.surfaceBright,
        MaterialTheme.colorScheme.onSurface,
    ) {
        Column(
            Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom)),
            content = content,
        )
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
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.fillMaxSize()) {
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
        )
        Panel(content = content)
    }
}
