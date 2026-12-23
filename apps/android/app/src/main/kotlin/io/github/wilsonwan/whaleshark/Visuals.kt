package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.MutableContextWrapper
import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlinx.coroutines.*

internal const val VISUAL_REMOVED = "This visual was removed to make room."

/** The most pages that run at once. */
internal const val MAX_LIVE = 6
/** How long scrolling must rest before pages start or stop. */
private val rankTime = 80.milliseconds
private val askEvery = 2.seconds
/** How long a page may keep its thread busy before it counts as hanging. */
private val hangTime = 8.seconds
/** How long a page may stay without any height, before it gets one. */
private val emptyTime = 500.milliseconds
/** For a page that has none of its own because it only fills its window, in dp. */
internal const val FILLED_HEIGHT = 320
private val firstHeight = 200.dp

internal enum class VisualState {
    /** Not running, because it is far from the screen or its turn has not come. */
    IDLE,
    LOADING,
    SHOWN,
    OFFLINE,
    REMOVED,
    OLD_SERVER,
    OLD_WEBVIEW,
    FAILED,
}

/** A page of the agent. It is the same running page wherever it shows. */
@Stable
internal class Visual(val id: String, title: String) {
    var title by mutableStateOf(title)
    var state by mutableStateOf(VisualState.IDLE)
    var frame by mutableStateOf<PageFrame?>(null)
    /** The height in the reply, which it keeps while the page does not run. */
    var height by mutableStateOf(firstHeight)
    var cut by mutableStateOf(false)
    /** What it showed when it last left a place. */
    var picture by mutableStateOf<ImageBitmap?>(null)
    /** Whether it has a new place and is not drawn there yet. */
    var moving by mutableStateOf(false)
    /** Where it is in the window, while the conversation shows it. */
    var place: Rect? = null
    var revision = -1L
    var read: Job? = null
    /** The moment that nothing has answered since. */
    var asked: TimeMark? = null
    /** Changes whenever it is seen, so that the one seen last is known. */
    var seen = 0L
    var near = false

    val live
        get() = state == VisualState.LOADING || state == VisualState.SHOWN
}

internal class FullVisual(val visual: Visual) {
    /** Whether it is on its way back to its place. */
    var closing by mutableStateOf(false)
}

/** The visuals of one conversation: which of them run, and which one is full screen. */
@Stable
internal class Visuals(private val machine: MachineSessions, val store: TimelineStore) {
    val epoch = machine.link.directory.cursor?.epoch
    private val all = mutableMapOf<String, Visual>()
    private val context = MutableContextWrapper(null)
    private val job = SupervisorJob(machine.scope.coroutineContext[Job])
    private val scope = CoroutineScope(machine.scope.coroutineContext + job)
    private var source = machine.connection
    private var ranking: Job? = null
    private var asking: Job? = null
    private var clock = 0L
    private var awake = false

    var full by mutableStateOf<FullVisual?>(null)
        private set

    /** Gives the one object that stands for a page of the conversation. */
    fun hold(id: String, title: String) =
        all.getOrPut(id) {
            Visual(id, title).also { visual ->
                store.snapshot.value.pages[id]?.let {
                    visual.revision = it.rev
                    if (it.content.removed) visual.state = VisualState.REMOVED
                }
            }
        }

    val machineName
        get() = machine.name

    @Composable fun connection() = machine.link.state.collectAsState().value as? Connected

    private fun current(connection: Connected) =
        machine.connection === connection &&
            machine.selected.value == store.session &&
            machine.timeline.value === store &&
            scope.isActive &&
            machine.link.directory.cursor?.epoch == epoch

    fun accepts(connection: Connected) = machine.visuals === this && current(connection)

    suspend fun pages(connection: Connected) =
        machine.actions.pages(connection, store.session).takeIf { accepts(connection) }

    /** Tells which activity shows the visuals. Pages outlive it, so they follow the next one. */
    fun enter(activity: Context) {
        context.baseContext = activity
        wake()
    }

    fun leave(activity: Context) {
        if (context.baseContext !== activity) return
        context.baseContext = activity.applicationContext
        sleep()
    }

    private fun wake() {
        if (awake) return
        awake = true
        rankSoon()
        asking = scope.launch {
            while (true) {
                ask()
                delay(askEvery)
            }
        }
    }

    /** Android may end what draws the pages while nobody sees the app. */
    private fun sleep() {
        awake = false
        asking?.cancel()
        for (visual in all.values) visual.asked = null
    }

    fun near(visual: Visual, near: Boolean) {
        visual.near = near
        visual.seen = ++clock
        rankSoon()
    }

    private fun rankSoon() {
        if (ranking?.isActive == true) return
        ranking = scope.launch {
            delay(rankTime)
            rank()
        }
    }

    /** Runs what is near the screen, then what was seen last, and lets the others go. */
    private fun rank() {
        if (!awake) return
        val kept = full?.visual
        val running =
            all.values
                .filter { it === kept || it.live || it.near && it.state == VisualState.IDLE }
                .sortedWith(
                    compareByDescending<Visual> { it === kept }
                        .thenByDescending { it.near }
                        .thenByDescending { it.live }
                        .thenByDescending { it.seen }
                )
                .take(MAX_LIVE)
        for (visual in all.values) if (visual.live && visual !in running) reset(visual)
        for (visual in running) if (visual.state == VisualState.IDLE) load(visual)
    }

    private fun release(visual: Visual) {
        visual.read?.cancel()
        visual.asked = null
        visual.frame?.release()
        visual.frame = null
        visual.picture = null
        visual.moving = false
    }

    private fun reset(visual: Visual) = settle(visual, VisualState.IDLE)

    private fun settle(visual: Visual, state: VisualState) {
        release(visual)
        visual.state = state
    }

    fun load(visual: Visual) {
        val connection = machine.connection
        if (connection == null || !current(connection)) return settle(visual, VisualState.OFFLINE)
        settle(visual, VisualState.LOADING)
        visual.read = scope.launch {
            val result = machine.actions.page(connection, store.session, visual.id)
            if (!isActive || !current(connection)) return@launch
            when (result) {
                is Failure ->
                    visual.state =
                        when (result.code) {
                            ErrorCodes.UNKNOWN_METHOD -> VisualState.OLD_SERVER
                            ErrorCodes.PAGE_REMOVED -> VisualState.REMOVED
                            else -> VisualState.FAILED
                        }
                is Success -> show(visual, connection, result.value)
            }
        }
    }

    private suspend fun show(visual: Visual, connection: Connected, page: PageRead) {
        if (page.page.id != visual.id || page.page.removed) {
            visual.state =
                if (page.page.id != visual.id) VisualState.FAILED else VisualState.REMOVED
            return
        }
        visual.title = page.page.title
        val start = visualStart(context)
        val bytes = withContext(machine.worker) { (start + page.html).encodeToByteArray() }
        if (!current(connection)) return
        val frame = PageFrame(context)
        frame.whole = full?.visual === visual
        frame.measured = { height, cut ->
            if (visual.frame === frame && height > 0) {
                visual.height = (height / frame.resources.displayMetrics.density).dp
                visual.cut = cut
                visual.state = VisualState.SHOWN
            }
        }
        frame.settled = { visual.moving = false }
        frame.finished = {
            scope.launch {
                delay(emptyTime)
                if (visual.frame !== frame || visual.state != VisualState.LOADING) return@launch
                if (frame.whole) visual.state = VisualState.SHOWN
                else frame.hold((FILLED_HEIGHT * frame.resources.displayMetrics.density).toInt())
            }
        }
        visual.frame = frame
        frame.load(
            bytes,
            { visual.frame === frame && current(connection) },
            { reason -> if (visual.frame === frame) stopped(visual, reason) },
        )
    }

    private fun stopped(visual: Visual, reason: PageStop) {
        settle(
            visual,
            when {
                reason == PageStop.UPDATE -> VisualState.OLD_WEBVIEW
                reason == PageStop.GONE && (!awake || machine.drawing()) -> VisualState.IDLE
                else -> VisualState.FAILED
            },
        )
        rankSoon()
    }

    /** One process draws many pages, so while one of them hangs none of them answers. */
    private fun ask() {
        val running = all.values.filter { it.frame != null }
        val hanging = running.filter { visual ->
            visual.asked?.let { it.elapsedNow() >= hangTime } == true
        }
        for (visual in hanging) {
            visual.frame?.end()
            settle(visual, VisualState.FAILED)
        }
        for (visual in running - hanging.toSet()) {
            if (visual.asked != null) continue
            val asked = machine.clock.markNow()
            visual.asked = asked
            visual.frame?.ask { if (visual.asked === asked) visual.asked = null }
        }
    }

    fun observe() {
        val connection = machine.connection
        if (source !== connection) {
            source = connection
            for (visual in all.values) {
                if (visual.state == VisualState.LOADING)
                    settle(
                        visual,
                        if (connection == null) VisualState.OFFLINE else VisualState.IDLE,
                    )
                else if (connection != null && visual.state == VisualState.OFFLINE) reset(visual)
            }
        }
        for (visual in all.values) {
            val item = store.snapshot.value.pages[visual.id] ?: continue
            if (item.rev <= visual.revision) continue
            visual.revision = item.rev
            visual.title = item.content.title
            settle(visual, if (item.content.removed) VisualState.REMOVED else VisualState.IDLE)
        }
        rankSoon()
    }

    fun open(visual: Visual) {
        val before = full?.visual
        if (before === visual) return
        before?.let { move(it, false) }
        if (before == null) store.setViewingPage(true)
        visual.seen = ++clock
        visual.frame?.let { visual.picture = it.picture()?.asImageBitmap() }
        move(visual, true)
        full = FullVisual(visual)
        rankSoon()
    }

    /** Opens a page from the list of the session, which may know more than the conversation. */
    fun open(page: PageRecord) {
        val visual = hold(page.id, page.title)
        if (visual.state == VisualState.REMOVED) reset(visual)
        visual.title = page.title
        open(visual)
    }

    fun leaveFull() {
        val leaving = full?.takeIf { !it.closing } ?: return
        leaving.visual.frame?.let { leaving.visual.picture = it.picture()?.asImageBitmap() }
        leaving.closing = true
    }

    private fun move(visual: Visual, whole: Boolean) {
        val frame = visual.frame ?: return
        visual.moving = visual.state == VisualState.SHOWN
        frame.whole = whole
    }

    fun closeFull() {
        val visual = full?.visual ?: return
        full = null
        move(visual, false)
        store.setViewingPage(false)
        rankSoon()
    }

    fun close() {
        closeFull()
        job.cancel()
        for (visual in all.values) reset(visual)
    }
}
