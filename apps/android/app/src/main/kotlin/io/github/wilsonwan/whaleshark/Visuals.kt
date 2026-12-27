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
/** How long the main thread has to keep up before a page that is drawn counts as survived. */
private val calmTime = 1.seconds
private val calmBeat = 100.milliseconds
/** A beat that comes later than this shows that something held the main thread. */
private val lateBeat = 500.milliseconds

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
    /** Not running, because the app did not survive it the last time. */
    STOPPED,
}

/** A page of the agent. It is the same running page wherever it shows. */
@Stable
internal class Visual(val id: String, title: String) {
    /** Of the version that shows. */
    var title by mutableStateOf(title)
    var newestTitle = title
    /** The number of the newest version. */
    var version by mutableStateOf<Long?>(null)
    var versions by mutableIntStateOf(1)
    /** The version that shows, when it is not the newest. */
    var earlier by mutableStateOf<Long?>(null)
    /** Why the server did not go back to a version. */
    var problem by mutableStateOf<String?>(null)
    var goingBack: Job? = null
    var state by mutableStateOf(VisualState.IDLE)
    var frame by mutableStateOf<PageFrame?>(null)
    /** What the phone notes the page in [frame] as. */
    var key: VisualKey? = null
    /** Waits until the page is drawn, to take the note back. */
    var drawing: Job? = null
    /** The height in the reply, which it keeps while the page does not run. */
    var height by mutableStateOf(firstHeight)
    var cut by mutableStateOf(false)
    /** What it showed when it last left a place. */
    var picture by mutableStateOf<ImageBitmap?>(null)
    /** Whether it has a new place and is not drawn there yet. */
    var moving by mutableStateOf(false)
    /** Where it is in the window, while the conversation shows it. */
    var bounds: Rect? = null
    var revision = -1L
    var read: Job? = null
    /** The moment that nothing has answered since. */
    var asked: TimeMark? = null
    /** Changes whenever it is seen, so that the one seen last is known. */
    var seen = 0L
    var near = false

    val live
        get() = state == VisualState.LOADING || state == VisualState.SHOWN

    private val oldest
        get() = (version ?: 1) - versions + 1

    /** The place of the version that shows among those that are kept, from 1. */
    val place
        get() = ((earlier ?: version ?: 1) - oldest + 1).toInt()

    /**
     * Takes what is known of the page now. An earlier version that shows stays, or gives way to the
     * oldest that is still kept. Tells whether what shows is the same as before.
     */
    fun take(title: String, version: Long?, versions: Int?, removed: Boolean): Boolean {
        val newest = this.version
        val shown = earlier
        newestTitle = title
        this.version = version
        this.versions = versions ?: 1
        if (shown != null) earlier = maxOf(shown, oldest).takeIf { !removed && it < (version ?: 1) }
        if (earlier == null) this.title = title
        return if (earlier != null) earlier == shown
        else shown == null && newest != null && newest == version
    }
}

/** The review of a proof shows it by itself when it is [reviewed]. */
internal class FullVisual(val visual: Visual, val reviewed: Boolean = false) {
    /** Whether it is on its way back to its place. */
    var closing by mutableStateOf(false)
}

/** The visuals of one conversation: which of them run, and which one is full screen. */
@Stable
internal class Visuals(val machine: MachineSessions, val store: TimelineStore) {
    val epoch = machine.link.directory.cursor?.epoch
    val appSlots = McpSlots()
    private val all = mutableMapOf<String, Visual>()
    private val context = MutableContextWrapper(null)
    private val job = SupervisorJob(machine.scope.coroutineContext[Job])
    private val scope = CoroutineScope(machine.scope.coroutineContext + job)
    private val notes = machine.visualNotes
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
                    it.content.run { visual.take(this.title, version, versions, removed) }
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
        for (visual in all.values) appearsAgain(visual)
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
        for (visual in all.values) {
            visual.asked = null
            forget(visual)
        }
    }

    private fun seen(visual: Visual) = visual.near || full?.visual === visual

    /** Takes the note back, because the page cannot hold the app where it is now. */
    private fun forget(visual: Visual) {
        visual.drawing?.cancel()
        visual.key?.let { notes?.gone(it) }
    }

    /** Notes a running page that is about to be drawn in another place or after a while. */
    private fun appearsAgain(visual: Visual) {
        if (visual.frame == null || !seen(visual)) return
        visual.key?.let { notes?.appearsAgain(it) }
        awaitDrawn(visual)
    }

    /** Takes the note back once the page is drawn and the main thread is free again. */
    private fun awaitDrawn(visual: Visual) {
        visual.drawing?.cancel()
        val key = visual.key ?: return
        val frame = visual.frame ?: return
        if (visual.state != VisualState.SHOWN) return
        visual.drawing = scope.launch {
            frame.awaitDrawn()
            var calm = 0.seconds
            while (calm < calmTime) {
                val start = machine.clock.markNow()
                delay(calmBeat)
                calm = if (start.elapsedNow() > lateBeat) 0.seconds else calm + calmBeat
            }
            notes?.drawn(key)
        }
    }

    private fun shown(visual: Visual) {
        if (visual.state == VisualState.SHOWN) return
        visual.state = VisualState.SHOWN
        awaitDrawn(visual)
    }

    fun near(visual: Visual, near: Boolean) {
        visual.near = near
        visual.seen = ++clock
        if (seen(visual)) appearsAgain(visual) else forget(visual)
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
        forget(visual)
        visual.key = null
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

    /** Loads what did not show, and also what the app did not survive the last time. */
    fun again(visual: Visual) = load(visual, anyway = visual.state == VisualState.STOPPED)

    fun load(visual: Visual, anyway: Boolean = false) {
        val connection = machine.connection
        if (connection == null || !current(connection)) return settle(visual, VisualState.OFFLINE)
        settle(visual, VisualState.LOADING)
        visual.read = scope.launch {
            val result = machine.actions.page(connection, store.session, visual.id, visual.earlier)
            if (!isActive || !current(connection)) return@launch
            when (result) {
                is Failure ->
                    if (visual.earlier != null && result.code == ErrorCodes.NOT_FOUND)
                        show(visual, null)
                    else
                        visual.state =
                            when (result.code) {
                                ErrorCodes.UNKNOWN_METHOD -> VisualState.OLD_SERVER
                                ErrorCodes.PAGE_REMOVED -> VisualState.REMOVED
                                else -> VisualState.FAILED
                            }
                is Success -> start(visual, connection, result.value, anyway)
            }
        }
    }

    /** Shows an earlier version, or the newest for null. */
    private fun show(visual: Visual, earlier: Long?) {
        visual.earlier = earlier
        visual.problem = null
        if (earlier == null) visual.title = visual.newestTitle
        load(visual)
    }

    /** Shows the version before the one that shows for -1, and the one after it for 1. */
    fun step(visual: Visual, by: Int) {
        val newest = visual.version ?: return
        if (visual.place + by !in 1..visual.versions) return
        show(visual, ((visual.earlier ?: newest) + by).takeIf { it != newest })
    }

    /** Makes the earlier version that shows the newest. Its page keeps running. */
    fun goBack(visual: Visual) {
        val earlier = visual.earlier ?: return
        val connection = machine.connection ?: return
        if (visual.goingBack?.isActive == true || !current(connection)) return
        visual.problem = null
        visual.goingBack = scope.launch {
            val result = machine.actions.goBack(connection, store.session, visual.id, earlier)
            if (!isActive || !current(connection)) return@launch
            when (result) {
                is Failure -> visual.problem = result.message
                is Success -> {
                    val page = result.value
                    if ((page.version ?: 0) < (visual.version ?: 0)) return@launch
                    visual.version = page.version
                    visual.versions = page.versions ?: 1
                    visual.newestTitle = page.title
                    if (visual.earlier == earlier) visual.earlier = null
                }
            }
        }
    }

    private suspend fun start(
        visual: Visual,
        connection: Connected,
        page: PageRead,
        anyway: Boolean,
    ) {
        if (page.page.id != visual.id || page.page.removed) {
            visual.state =
                if (page.page.id != visual.id) VisualState.FAILED else VisualState.REMOVED
            return
        }
        visual.title = page.page.title
        val version = visual.earlier ?: page.page.version ?: -page.page.updatedAt
        val key = VisualKey(store.session, visual.id, version)
        if (!anyway && notes?.stopped(key) == true) {
            visual.state = VisualState.STOPPED
            return
        }
        val start = visualStart(context)
        val bytes = withContext(machine.worker) { (start + page.html).encodeToByteArray() }
        if (!current(connection)) return
        visual.key = key
        notes?.appears(key)
        if (!current(connection)) return
        val frame = PageFrame(context)
        frame.whole = full?.visual === visual
        frame.measured = { height, cut ->
            if (visual.frame === frame && height > 0) {
                visual.height = (height / frame.resources.displayMetrics.density).dp
                visual.cut = cut
                shown(visual)
            }
        }
        frame.settled = { visual.moving = false }
        frame.finished = {
            scope.launch {
                delay(emptyTime)
                if (visual.frame !== frame || visual.state != VisualState.LOADING) return@launch
                if (frame.whole) shown(visual)
                else frame.hold((FILLED_HEIGHT * frame.resources.displayMetrics.density).toInt())
            }
        }
        visual.frame = frame
        if (!awake || !seen(visual)) forget(visual)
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
            visual.frame?.ask("0") { _ -> if (visual.asked === asked) visual.asked = null }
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
            val same = item.content.run { visual.take(title, version, versions, removed) }
            val stays = visual.live || visual.state == VisualState.STOPPED
            if (same && stays && !item.content.removed) continue
            settle(visual, if (item.content.removed) VisualState.REMOVED else VisualState.IDLE)
        }
        rankSoon()
    }

    fun open(visual: Visual, reviewed: Boolean = false) {
        val before = full?.visual
        if (before === visual) return
        full = FullVisual(visual, reviewed)
        before?.let { move(it, false) }
        if (before == null) store.setViewingPage(true)
        visual.seen = ++clock
        appearsAgain(visual)
        visual.frame?.let { visual.picture = it.picture()?.asImageBitmap() }
        move(visual, true)
        rankSoon()
    }

    /** Opens a page from the list of the session, which may know more than the conversation. */
    fun open(page: PageRecord) {
        val visual = hold(page.id, page.title)
        if (visual.state == VisualState.REMOVED) reset(visual)
        val same = visual.take(page.title, page.version, page.versions, page.removed)
        if (!same && page.version != null && visual.live) reset(visual)
        open(visual)
    }

    fun leaveFull() {
        val leaving = full?.takeIf { !it.closing } ?: return
        appearsAgain(leaving.visual)
        leaving.visual.frame?.let { leaving.visual.picture = it.picture()?.asImageBitmap() }
        leaving.closing = true
    }

    private fun move(visual: Visual, whole: Boolean) {
        val frame = visual.frame ?: return
        visual.moving = visual.state == VisualState.SHOWN
        frame.whole = whole
        if (seen(visual)) appearsAgain(visual) else forget(visual)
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
