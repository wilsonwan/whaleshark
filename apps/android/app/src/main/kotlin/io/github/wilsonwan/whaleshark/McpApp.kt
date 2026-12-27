package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.*

internal fun offersApps(features: List<String>) = MCP_APPS in features

@Composable
internal fun McpApp(visuals: Visuals, tool: Tool.Other, keep: (Float, Float) -> Unit) {
    val connection = visuals.connection()
    var source by remember { mutableStateOf<Connected?>(null) }
    if (connection != null && !offersApps(connection.features)) return
    if (connection != null) SideEffect { source = connection }
    val line = connection ?: source ?: return
    if (!remember(line) { canShowMcpApps() }) return
    val session = visuals.store.session
    val app = checkNotNull(tool.app)
    suspend fun read(call: McpAppCall?): McpAppPage? {
        if (!visuals.accepts(line)) return null
        val reply = visuals.machine.actions.mcp(line, mcpApp(session, app, call))
        return (reply as? Success)?.value?.takeIf { visuals.accepts(line) }
    }
    key(line) {
        McpSlot(visuals.appSlots, app, line.connectionNumber, tool.name, keep, { read(null) }) {
            loaded,
            failed ->
            McpView(visuals, line, visuals.connection() === line, tool.name, loaded, ::read, failed)
        }
    }
}

internal class McpSlots {
    private val limit = 3
    private val entries = mutableStateListOf<McpAppSlot>()

    private val questions = mutableStateListOf<McpQuestion>()

    @Composable
    fun Ask(question: McpQuestion) {
        DisposableEffect(question) {
            questions.add(question)
            onDispose { questions.remove(question) }
        }
        if (questions.firstOrNull() === question) McpAsk(question)
    }

    fun find(id: String, connection: Long) = entries.firstOrNull {
        it.full && it.id == id && it.connection == connection
    }

    fun active(entry: McpAppSlot) = entries.indexOf(entry) in 0 until limit

    fun enter(entry: McpAppSlot) {
        entry.visible = true
        if (entry !in entries) entries.add(if (entries.size < limit) 0 else entries.size, entry)
    }

    fun use(entry: McpAppSlot) {
        if (entries.firstOrNull() !== entry && entries.remove(entry)) entries.add(0, entry)
    }

    fun leave(entry: McpAppSlot) {
        entry.visible = false
        if (!entry.full) entries.remove(entry)
    }

    @Composable
    fun Run(connection: Long?) {
        LaunchedEffect(connection) {
            if (connection != null) entries.removeAll { it.connection != connection }
        }
        for (entry in entries.take(limit)) key(entry) {
            var page by remember { mutableStateOf<McpAppPage?>(null) }
            fun stop(reason: PageStop) {
                entry.stopped = reason
                entries.remove(entry)
            }
            LaunchedEffect(entry) {
                delay(80)
                val loaded = entry.load()
                if (loaded?.gone == true || loaded?.html.isNullOrEmpty()) {
                    entry.gone = loaded?.gone == true
                    stop(PageStop.GONE)
                } else page = loaded
            }
            page?.let { entry.show(entry, it, ::stop) }
        }
    }
}

internal class McpAppSlot(
    val id: String,
    val connection: Long,
    val slots: McpSlots,
    val load: suspend () -> McpAppPage?,
    val show: @Composable McpAppSlot.(McpAppPage, (PageStop) -> Unit) -> Unit,
) {
    var visible by mutableStateOf(false)
    var full by mutableStateOf(false)
    var stopped by mutableStateOf<PageStop?>(null)
    var gone = false
    var inline by mutableStateOf<(@Composable () -> Unit)?>(null)

    fun close() {
        full = false
        if (!visible) slots.leave(this)
    }

    @Composable
    fun Inline(content: @Composable () -> Unit) {
        val latest by rememberUpdatedState(content)
        DisposableEffect(this) {
            inline = { latest() }
            onDispose { inline = null }
        }
    }
}

@Composable
internal fun McpSlot(
    slots: McpSlots,
    id: String,
    connection: Long,
    name: String,
    keep: (Float, Float) -> Unit,
    load: suspend () -> McpAppPage?,
    show: @Composable McpAppSlot.(McpAppPage, (PageStop) -> Unit) -> Unit,
) {
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    var visible by remember { mutableStateOf(false) }
    var height by remember { mutableStateOf(240.dp) }
    val density = LocalDensity.current
    val from = remember { mutableFloatStateOf(0f) }
    Box(
        Modifier.fillMaxWidth().onGloballyPositioned {
            from.floatValue = it.positionInWindow().y
            visible = !it.boundsInWindow().isEmpty
        }
    ) {
        if (visible && phase.isAtLeast(Lifecycle.State.STARTED)) {
            val entry =
                remember(slots, id, connection) {
                    slots.find(id, connection) ?: McpAppSlot(id, connection, slots, load, show)
                }
            DisposableEffect(entry) {
                slots.enter(entry)
                onDispose { slots.leave(entry) }
            }
            Box(
                Modifier.onSizeChanged {
                        with(density) {
                            val delta = it.height - height.roundToPx()
                            if (delta != 0) keep(delta.toFloat(), from.floatValue)
                            height = it.height.toDp()
                        }
                    }
                    .pointerInput(entry) {
                        awaitEachGesture {
                            awaitFirstDown(
                                requireUnconsumed = false,
                                pass = PointerEventPass.Initial,
                            )
                            if (slots.active(entry)) slots.use(entry)
                        }
                    }
            ) {
                when {
                    entry.stopped == PageStop.UPDATE -> Unit
                    entry.gone -> Text("This app can no longer be shown.", style = quietText)
                    entry.stopped != null -> Text("The MCP server is away.", style = quietText)
                    !entry.visible -> Spacer(Modifier.height(height))
                    !slots.active(entry) ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                revealHidden(name),
                                Modifier.weight(1f),
                                style = quietText,
                                inlineContent = marks,
                                maxLines = 1,
                            )
                            Action("Open", "mcp-open-$id") { slots.use(entry) }
                        }
                    else -> entry.inline?.invoke() ?: Spacer(Modifier.height(height))
                }
            }
        } else Spacer(Modifier.height(height))
    }
}

@Composable
private fun McpAppSlot.McpView(
    visuals: Visuals,
    line: Connected,
    online: Boolean,
    name: String,
    page: McpAppPage,
    request: suspend (McpAppCall) -> McpAppPage?,
    failed: (PageStop) -> Unit,
) {
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val frame = remember { PageFrame(context) }
    val host = remember {
        lateinit var channel: McpChannel
        val host =
            McpHost(
                scope,
                page,
                { visuals.accepts(line) },
                request,
                { url ->
                    try {
                        uri.openUri(url)
                        true
                    } catch (_: ActivityNotFoundException) {
                        false
                    } catch (_: IllegalArgumentException) {
                        false
                    }
                },
                { words ->
                    val composer = visuals.machine.composerFor(visuals.store.session, visuals.epoch)
                    composer.suggest(words)
                },
                { channel.send(it) },
            )
        channel = McpChannel(host.policy, checkNotNull(page.html), host::receive)
        host to channel
    }
    val (app, channel) = host
    DisposableEffect(frame) {
        frame.loadApp(channel, { visuals.accepts(line) }, failed)
        onDispose {
            app.disconnect()
            frame.release()
        }
    }
    LaunchedEffect(online) { if (!online) app.disconnect() }
    LaunchedEffect(app) {
        delay(10000)
        if (!app.ready) failed(PageStop.GONE)
    }
    McpPanel(
        name,
        app.height,
        { dark, full ->
            frame.whole = full != null
            app.context(dark, full)
        },
    ) { modifier ->
        LiveFrame(frame, modifier, name, null)
    }
    if (online) app.question?.let { slots.Ask(it) }
}

@Composable
internal fun McpAppSlot.McpPanel(
    name: String,
    height: Int,
    update: (Boolean, Int?) -> Unit,
    content: @Composable (Modifier) -> Unit,
) {

    val dark = isSystemInDarkTheme()
    Inline {
        Column(horizontalAlignment = Alignment.End) {
            IconAction(LineIcons.maximize2, "Full screen", "mcp-full") {
                slots.use(this@McpPanel)
                full = true
            }
            val room = Modifier.fillMaxWidth().height(height.dp)
            if (!full) {

                content(room)
            } else {
                Spacer(room)
            }
        }
    }
    if (!full) LaunchedEffect(dark) { update(dark, null) }
    else {
        CoverConversation()
        Dialog(
            { close() },
            DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        ) {
            Surface(Modifier.fillMaxSize()) {
                Column(Modifier.safeDrawingPadding()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconAction(LineIcons.x, "Close", "mcp-close") { close() }
                        Text(
                            revealHidden(name),
                            inlineContent = marks,
                            style = MaterialTheme.typography.titleLarge,
                            maxLines = 1,
                        )
                    }
                    BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
                        LaunchedEffect(dark, maxHeight) {
                            update(dark, maxHeight.value.toInt())
                        }
                        content(Modifier.fillMaxSize())
                    }
                }
            }
        }
    }
}

@Composable
private fun McpAsk(question: McpQuestion) =
    key(question) {
        var enabled by remember { mutableStateOf(false) }
        Sheet(question.title, { question.answer(false) }, secure = true) {
            LaunchedEffect(question) {
                delay(500)
                enabled = true
            }
            Text(
                remember(question) { revealHidden(question.text) },
                inlineContent = marks,
                modifier =
                    Modifier.weight(1f, false).verticalScroll(rememberScrollState()).padding(16.dp),
            )
            Row(
                Modifier.fillMaxWidth().padding(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
            ) {
                Action("Cancel", "mcp-cancel") { question.answer(false) }
                Action("Allow", "mcp-allow", enabled = enabled, look = Look.FILLED) {
                    question.answer(true)
                }
            }
        }
    }
