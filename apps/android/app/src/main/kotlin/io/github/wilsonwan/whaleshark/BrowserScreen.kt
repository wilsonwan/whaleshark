package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.selectAll
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val pageCorner = 16.dp
/** In a lower window, such as a phone on its side, the page needs the room of the lower row. */
private val lowWindow = 480.dp

@Composable
internal fun BrowserRoute(
    sessions: MachineSessions,
    id: String,
    active: Boolean,
    back: () -> Unit,
    showMessage: () -> Unit,
) {
    val browser = remember(sessions, id) { sessions.browser(id) }
    val address = rememberLeftOff { browser.address?.withoutSecrets() } as String?
    LaunchedEffect(browser, address) {
        if (address != null && browser.address == null && browser.needs == null) browser.go(address)
    }
    val connection = sessions.link.state.collectAsState().value as? Connected
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(browser, active, connection, lifecycle) {
        if (active)
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { browser.follow(connection) }
    }
    BrowserScreen(browser, sessions, connection, back, showMessage)
}

/** Leaves out what follows the path, where pages of local programs carry their sign-in. */
private fun String.withoutSecrets() = hideKeys(substringBefore('?').substringBefore('#'))

@Composable
internal fun BrowserScreen(
    browser: SessionBrowser,
    sessions: MachineSessions,
    connection: Connected?,
    back: () -> Unit,
    showMessage: () -> Unit,
) {
    val marking = browser.marking
    if (marking != null) {
        MarkPageScreen(browser, marking, showMessage)
        return
    }
    browser.needs?.let {
        Page("Browser", back, Modifier.testTag("browser")) { Stopped(it) }
        return
    }
    val view = browser.view
    val low = LocalWindowInfo.current.containerDpSize.height < lowWindow
    val actions = view?.let { browserActions(browser, it, showMessage) }.orEmpty()
    val open = view != null || browser.opening != null
    BackHandler(view?.facts?.canGoBack == true) { view?.back() }
    Page(
        "Browser",
        back,
        Modifier.testTag("browser"),
        menu =
            if (open)
                listOf(
                    MenuEntry(
                        "Close page",
                        LineIcons.x,
                        tag = "browser-close",
                        act = browser::close,
                    )
                )
            else emptyList(),
        actions = if (low) actions else emptyList(),
        bottom =
            if (low || view == null) null
            else
                ({
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                        Arrangement.SpaceEvenly,
                    ) {
                        for (action in actions) key(action.key) { action.button(CircleShape) }
                    }
                }),
    ) {
        AddressField(browser.address.orEmpty(), view?.facts?.progress, browser::go)
        Lines(browser, sessions, view?.facts, connection)
        if (browser.notes.isNotEmpty())
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                browser.notes.forEachIndexed { index, note ->
                    val extra = if (index == 0) "" else "-$index"
                    val label =
                        if (browser.notes.size == 1) "Picture note" else "Picture note ${index + 1}"
                    Action(label, "browser-resume-note$extra") { browser.resume(note) }
                }
            }
        when {
            view != null -> OpenPage(browser, view, sessions, connection)
            browser.opening != null -> Quiet(LineIcons.globe, "Opening…", Modifier.weight(1f))
            else -> Start(browser, sessions, connection)
        }
    }
}

private fun browserActions(browser: SessionBrowser, view: PageView, showMessage: () -> Unit) =
    listOf(
        HeaderAction(
            LineIcons.arrowLeft,
            "Previous page",
            "browser-back",
            enabled = view.facts.canGoBack,
            onClick = view::back,
        ),
        HeaderAction(
            LineIcons.arrowRight,
            "Next page",
            "browser-forward",
            enabled = view.facts.canGoForward,
            onClick = view::forward,
        ),
        HeaderAction(LineIcons.refreshCw, "Reload", "browser-reload", onClick = browser::reload),
        HeaderAction(
            if (browser.wide) LineIcons.smartphone else LineIcons.monitor,
            if (browser.wide) "Show as on a phone" else "Show as on a desktop",
            "browser-width",
            active = browser.wide,
            onClick = browser::widen,
        ),
        HeaderAction(
            LineIcons.pencil,
            "Mark page",
            "browser-mark",
            enabled = !browser.drawing && view.facts.problem == null && !view.facts.ended,
            onClick = browser::mark,
        ),
        HeaderAction(
            LineIcons.camera,
            "Put a picture into the message",
            "browser-picture",
            enabled = !browser.drawing && view.facts.problem == null && !view.facts.ended,
        ) {
            browser.picture(showMessage)
        },
    )

@Composable
private fun AddressField(address: String, progress: Int?, go: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val field = rememberTextFieldState(address)
    val focus = LocalFocusManager.current
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(address, editing) {
        if (!editing) field.setTextAndPlaceCursorAtEnd(address) else field.edit { selectAll() }
    }
    Column(Modifier.padding(horizontal = 16.dp).padding(top = 16.dp)) {
        Surface(shape = CircleShape, color = fillColor(), contentColor = colors.onSurface) {
            Row(
                Modifier.padding(horizontal = 16.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                Icon(
                    LineIcons.globe,
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = colors.onSurfaceVariant,
                )
                BasicTextField(
                    field,
                    Modifier.weight(1f)
                        .heightIn(min = 48.dp)
                        .onFocusChanged { editing = it.isFocused }
                        .testTag("browser-address")
                        .semantics { contentDescription = "Address" },
                    textStyle =
                        MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
                    keyboardOptions =
                        KeyboardOptions(
                            autoCorrectEnabled = false,
                            keyboardType = KeyboardType.Uri,
                            imeAction = ImeAction.Go,
                        ),
                    onKeyboardAction = {
                        val asked = field.text.toString()
                        focus.clearFocus()
                        go(asked)
                    },
                    lineLimits = TextFieldLineLimits.SingleLine,
                    cursorBrush = SolidColor(colors.primary),
                    decorator = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (field.text.isEmpty())
                                Text(
                                    "Port or address",
                                    color = colors.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodyLarge,
                                )
                            inner()
                        }
                    },
                )
            }
        }
        Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp).heightIn(min = 2.dp)) {
            if (progress != null)
                LinearProgressIndicator(
                    { progress / 100f },
                    Modifier.fillMaxWidth().heightIn(max = 2.dp),
                )
        }
    }
}

/** What the person has to know, above the page. */
@Composable
private fun Lines(
    browser: SessionBrowser,
    sessions: MachineSessions,
    facts: PageFacts?,
    connection: Connected?,
) {
    val context = LocalContext.current
    val notice =
        browser.notice
            ?: if (facts?.problem == PageProblem.AWAY) null else browser.addressNotice(connection)
    notice?.let { Note(it, "browser-notice", problem = true) }
    if (notice != null || facts?.problem != null)
        browser.terminalAddress?.let { url ->
            SlimLine(url.marked(), "Copy address", "browser-copy-terminal-address") {
                context.copyText(url)
            }
        }
    when (val to = browser.leaving) {
        is WebAddress.Here ->
            SlimLine(
                "The page wants to open ${to.shown.marked()}.",
                "Open",
                "browser-leave",
                announced = true,
            ) {
                browser.open(to)
            }
        is WebAddress.Web ->
            SlimLine(
                "The page wants to open ${to.host.marked()}.",
                "Open in browser",
                "browser-leave",
                announced = true,
            ) {
                browser.leaving = null
                context.openPage(to.url)
            }
        WebAddress.Encrypted ->
            Note("The page wants an address with https, which does not open here.", "browser-note")
        WebAddress.Unreadable,
        null -> Unit
    }
    if (facts?.problem == null && facts?.ended == false)
        facts.refused?.let {
            Note(
                "${it.marked()} is left out. Only what ${sessions.name.marked()} serves on this port loads here.",
                "browser-refused",
            )
        }
}

@Composable
private fun Note(text: String, tag: String, problem: Boolean = false) =
    Text(
        text,
        Modifier.padding(start = 16.dp, top = 8.dp, end = 16.dp).testTag(tag).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color =
            if (problem) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = if (problem) Int.MAX_VALUE else 2,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun ColumnScope.OpenPage(
    browser: SessionBrowser,
    view: PageView,
    sessions: MachineSessions,
    connection: Connected?,
) {
    val facts = view.facts
    val problem = facts.problem
    val name = sessions.name.marked()
    val place = browser.address.orEmpty().substringBefore('/').marked()
    when {
        facts.ended -> Stopped("The page stopped.", "Open again", browser::reload)
        problem == PageProblem.FORWARDING_OFF -> ForwardingOff(browser, sessions, connection)
        problem == PageProblem.AWAY ->
            Stopped(
                browser.addressNotice(connection)
                    ?: "Not connected to $name. The page loads when the connection is back."
            )
        problem == PageProblem.ARCHIVED ->
            Stopped("This session is archived. Unarchive it to see its pages.")
        problem != null ->
            Stopped(
                when (problem) {
                    PageProblem.SLOW -> "$place on $name did not answer in time."
                    PageProblem.BUSY -> "Too many pages of this session are open. Close some."
                    PageProblem.NOT_A_PAGE -> "What answers at $place is not a web page."
                    else -> "Nothing answers at $place on $name. Is the program running?"
                },
                "Try again",
                browser::reload,
            )
        else ->
            key(view) {
                Surface(
                    Modifier.weight(1f)
                        .fillMaxWidth()
                        .padding(start = 8.dp, top = 6.dp, end = 8.dp),
                    RoundedCornerShape(pageCorner),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    view.Show(
                        Modifier.fillMaxSize()
                            .clip(RoundedCornerShape(pageCorner))
                            .testTag("browser-page")
                    )
                }
            }
    }
}

@Composable
private fun ColumnScope.Stopped(text: String, action: String? = null, act: () -> Unit = {}) =
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Quiet(LineIcons.globe, text, Modifier.testTag("browser-problem"))
        if (action != null) Action(action, "browser-again", onClick = act)
    }

@Composable
private fun ColumnScope.ForwardingOff(
    browser: SessionBrowser,
    sessions: MachineSessions,
    connection: Connected?,
) =
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Quiet(
            LineIcons.globe,
            "Port forwarding is off on ${sessions.name.marked()}. It lets the browser in Whaleshark open pages of programs there.",
        )
        Action(
            "Allow port forwarding",
            "browser-allow",
            enabled = connection != null && !sessions.serverSettings.saving,
            onClick = browser::allow,
        )
        sessions.serverSettings.failure?.let {
            Note(it.marked(), "browser-allow-failure", problem = true)
        }
    }

@Composable
private fun ColumnScope.Start(
    browser: SessionBrowser,
    sessions: MachineSessions,
    connection: Connected?,
) {
    val name = sessions.name.marked()
    val ports = browser.ports
    val failure = browser.portsFailure
    when {
        connection == null -> Stopped("Not connected to $name.")
        SESSION_SERVERS in connection.features ->
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                if (browser.tooOld(connection))
                    item {
                        Caption("Update the server to open pages on the phone.", Modifier.rowRoom())
                    }
                else if (!browser.allowed)
                    item {
                        Column(Modifier.rowRoom().padding(vertical = 8.dp)) {
                            Caption("Port forwarding is off on $name.")
                            Action(
                                "Allow port forwarding",
                                "browser-allow",
                                enabled = !sessions.serverSettings.saving,
                                onClick = browser::allow,
                            )
                            sessions.serverSettings.failure?.let { MessageLine(it.marked()) }
                        }
                    }
                serverRows(browser.servers, "browser-port-") { port -> browser.go("$port") }
            }
        browser.tooOld(connection) ->
            NeedsNewerServer(
                LineIcons.globe,
                "The server is too old to show pages on the phone.",
                Modifier.weight(1f).testTag("browser-problem"),
            ) {
                it.sessions === sessions
            }
        !browser.allowed -> ForwardingOff(browser, sessions, connection)
        !browser.listsPorts(connection) ->
            Stopped("Type the port that a program on $name listens on.")
        ports == null && failure == null -> Stopped("Looking for pages…")
        ports.isNullOrEmpty() ->
            Stopped(
                failure
                    ?: "No program of this session serves a page now. When the agent starts one, it shows up here."
            )
        else ->
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                Group("Programs of this session")
                for (port in ports) key(port.port) {
                    NavRow(
                        "localhost:${port.port}",
                        "browser-port-${port.port}",
                        LineIcons.globe,
                        value = port.program?.marked(),
                        enabled = browser.opening == null,
                    ) {
                        browser.open(WebAddress.Here(PageOrigin("localhost", port.port), "/"))
                    }
                }
            }
    }
}
