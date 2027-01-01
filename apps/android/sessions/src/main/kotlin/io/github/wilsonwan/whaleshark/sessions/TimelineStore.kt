package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.BackOff
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppOperation
import io.github.wilsonwan.whaleshark.protocol.AppWork
import io.github.wilsonwan.whaleshark.protocol.Cursor
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.GrowingItems
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LEFT_OUT_EVENT
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.QuickReply
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.TimelineChange
import io.github.wilsonwan.whaleshark.protocol.TimelineHit
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.TimelinePage
import io.github.wilsonwan.whaleshark.protocol.TimelineSubscription
import io.github.wilsonwan.whaleshark.protocol.encodedBytes
import io.github.wilsonwan.whaleshark.protocol.fetchTimeline
import io.github.wilsonwan.whaleshark.protocol.readQuickReply
import io.github.wilsonwan.whaleshark.protocol.readTimelineChange
import io.github.wilsonwan.whaleshark.protocol.subscribeTimeline
import io.github.wilsonwan.whaleshark.protocol.unsubscribeTimeline
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.util.Collections
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive

private const val PAGE_SIZE = 50L
private const val MAX_OPEN = 4
private const val MAX_ITEMS = 1000
private const val MAX_EVENTS = 1000
private const val MAX_BYTES = 16 * 1024 * 1024
private const val MAX_MISFITS = 2
private const val MAX_LEFT_BYTES = 8 * 1024 * 1024

enum class TimelineRetry {
    PAGE,
    NEWER,
    SUBSCRIBE,
    REOPEN,
}

data class TimelineFailure(val message: String, val retry: TimelineRetry)

data class PageRevision(val rev: Long, val content: ItemContent.Page)

private fun TimelineItem.isOpenRequest() =
    (content as? ItemContent.Request)?.outcome == RequestOutcome.OPEN

private fun List<TimelineItem>.lastTurn(): List<TimelineItem> {
    val start = indexOfLast {
        val content = it.content
        content is ItemContent.User && !content.continuesTurn ||
            content is ItemContent.Notice && content.startsTurn ||
            content is ItemContent.TurnEnd
    }
    return takeLast(minOf(size - start.coerceAtLeast(0), MAX_ITEMS))
}

data class TimelineSnapshot(
    val items: List<TimelineItem> = emptyList(),
    val older: Boolean = false,
    val current: Boolean = false,
    val detached: Boolean = false,
    val problem: TimelineFailure? = null,
    val loadingOlder: Boolean = false,
    val restoringHistory: Boolean = false,
    val appended: Long = 0,
    val cursor: Cursor? = null,
    val pages: Map<String, PageRevision> = emptyMap(),
    /** First sequence in the loaded pages, excluding isolated edits to earlier items. */
    val pageBoundary: Long? = null,
    val newerUntil: Long? = null,
    val historyGeneration: Long = 0,
    val liveTurn: List<TimelineItem>? = null,
    val liveRuns: Map<String, TimelineItem> = emptyMap(),
    val openRequests: List<TimelineItem> = items.filter { it.isOpenRequest() },
) {
    val failure
        get() = problem?.message
}

internal class Timelines(
    val client: SessionClient,
    val scope: CoroutineScope,
    val dispatcher: CoroutineDispatcher,
    private val random: () -> Double,
    private val log: (String) -> Unit,
) {
    private val stores = linkedMapOf<String, TimelineStore>()

    private class Release(val source: MachineState.Connected, val job: Job)

    private val releases = mutableMapOf<String, Release>()

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            client.link.events.collect { event ->
                val reply = readQuickReply(event)
                if (reply != null) {
                    stores[reply.session]?.receive(reply)
                } else if (event.name == "timeline.changed") {
                    val change = readTimelineChange(event.data)
                    stores[change.session]?.receive(change, event)
                } else if (
                    event.name == LEFT_OUT_EVENT &&
                        event.data["name"] == JsonPrimitive("timeline.changed")
                ) {
                    stores.values.toList().forEach { it.readAgain() }
                }
            }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                client.link.state.collect { stores.values.forEach { it.connect(client.online) } }
            } finally {
                stores.values.toList().forEach { it.dispose() }
            }
        }
    }

    private var misfits = 0
    private var misfitsOn: MachineState.Connected? = null

    /** Whether added text did not fit twice in a row on [connection]. */
    fun readsWhole(connection: MachineState.Connected?) =
        misfitsOn === connection && misfits >= MAX_MISFITS

    fun misfit(connection: MachineState.Connected?) {
        if (misfitsOn !== connection) misfits = 0
        misfitsOn = connection
        misfits++
        if (misfits == MAX_MISFITS)
            log("Added text did not fit twice. Reading whole items instead.")
    }

    fun fit() {
        if (misfits < MAX_MISFITS) misfits = 0
    }

    /** Without [measured] the time until it is there does not count as opening a session. */
    fun open(session: String, measured: Boolean = true): TimelineStore {
        scope.ensureActive()
        val store =
            stores.remove(session) ?: TimelineStore(session, this, BackOff(random), measured)
        if (stores.size == MAX_OPEN) stores.values.first().dispose()
        stores[session] = store
        store.open(client.online)
        return store
    }

    /** Keeps the last left timelines within [MAX_LEFT_BYTES], the one left last the longest. */
    fun trimLeft() {
        var bytes = 0L
        for (store in stores.values.filter { it.left }.reversed()) {
            bytes += store.bytes
            if (bytes > MAX_LEFT_BYTES) store.dispose()
        }
    }

    fun forgetLeft() = stores.values.filter { it.left }.forEach { it.dispose() }

    fun cancelRelease(session: String): MachineState.Connected? {
        val release = releases.remove(session) ?: return null
        release.job.cancel()
        return release.source
    }

    fun release(session: String, source: MachineState.Connected) {
        cancelRelease(session)
        val release =
            CoroutineScope(dispatcher).launch(start = CoroutineStart.LAZY) {
                try {
                    client.call(unsubscribeTimeline(session), waitForSlotOn = source)
                } finally {
                    if (releases[session]?.job === coroutineContext.job) releases.remove(session)
                }
            }
        releases[session] = Release(source, release)
        release.start()
    }

    fun remove(store: TimelineStore) = stores.remove(store.session, store)

    fun currentForRequests(session: String) = stores[session]?.currentForRequests()
}

class TimelineStore
internal constructor(
    val session: String,
    private val owner: Timelines,
    private val backOff: BackOff,
    private val measured: Boolean = true,
) {
    private enum class Mode {
        FOLLOWING,
        DETACHED,
        STOPPED,
        CLOSED,
    }

    private val client = owner.client
    private val mutable = MutableStateFlow(TimelineSnapshot())
    val snapshot = mutable.asStateFlow()
    private val replies = MutableStateFlow<Map<String, QuickReply>>(emptyMap())
    val quickReplies = replies.asStateFlow()
    private var mode = Mode.FOLLOWING
    @Volatile private var followingAgain: CompletableDeferred<Unit>? = null
    var readingHistory: Boolean
        get() = followingAgain != null
        set(value) {
            if (value == readingHistory) return
            if (value) followingAgain = CompletableDeferred()
            else {
                followingAgain?.complete(Unit)
                followingAgain = null
            }
        }

    private var viewingPage = false
    private var watchingRequests = false
    private val changedEpoch
        get() = mutable.value.cursor?.epoch != client.link.directory.cursor?.epoch

    private val following
        get() =
            mode == Mode.FOLLOWING ||
                (mode == Mode.DETACHED && (viewingPage || watchingRequests || subscription != null))

    internal var left = false
        private set

    internal val bytes
        get() = snapshot.value.items.sumOf { it.encodedBytes.toLong() }

    private var connection: MachineState.Connected? = null
    private var subscription: Job? = null
    private var recovery: Job? = null
    private var page: Job? = null
    private var detachedAt: Cursor? = null
    /** Runs while the person sees nothing of the session yet. */
    private var opening: AppWork? = null
    private var subscribed = false
    private var awaitingReply = false
    private val held = mutableListOf<TimelineChange>()
    private var heldBytes = 0
    private var overflow = false
    private var growing = GrowingItems()

    internal fun currentForRequests() =
        snapshot.value.takeIf {
            (it.current || it.detached && watchingRequests && subscribed && subscription == null) &&
                connection != null &&
                connection === client.online
        }

    fun setViewingPage(open: Boolean) {
        owner.scope.launch {
            viewingPage = open
            if (mode != Mode.DETACHED || watchingRequests || subscription != null) return@launch
            if (open) {
                if (connection != null) subscribe()
            } else {
                unsubscribe()
                cancelSubscription()
                mutable.value = mutable.value.copy(problem = mutable.value.pageFailure)
            }
        }
    }

    /** Reads the timeline afresh, after one of its changes could not be read. */
    internal fun readAgain() {
        if (mode == Mode.CLOSED) return
        val current = connection
        connection = null
        connect(current)
    }

    internal fun open(next: MachineState.Connected?) {
        left = false
        connect(next)
    }

    internal fun connect(next: MachineState.Connected?) {
        if (connection === next || left || mode == Mode.CLOSED) return
        opening?.end(AppErrors.CONNECTION_LOST)
        cancelWork()
        connection = next
        if (next != null && QUICK_REPLIES !in next.features) replies.value = emptyMap()
        subscribed = false
        mutable.value =
            mutable.value.copy(current = false, loadingOlder = false, restoringHistory = false)
        if (next != null && mode != Mode.STOPPED) subscribe()
    }

    private fun clearEvents() {
        held.clear()
        heldBytes = 0
        overflow = false
    }

    private fun cancelSubscription() {
        subscription?.cancel()
        subscription = null
        opening?.cancel()
        opening = null
        awaitingReply = false
        clearEvents()
    }

    private fun cancelWork() {
        cancelSubscription()
        cancelPages()
    }

    private fun cancelPages() {
        recovery?.cancel()
        recovery = null
        page?.cancel()
        page = null
    }

    private val TimelineSnapshot.pageFailure
        get() = problem?.takeIf {
            it.retry == TimelineRetry.PAGE || it.retry == TimelineRetry.NEWER
        }

    suspend fun retrySubscription() =
        withContext(owner.dispatcher) {
            if (
                mutable.value.problem?.retry != TimelineRetry.SUBSCRIBE ||
                    awaitingReply ||
                    connection == null ||
                    !following
            )
                return@withContext
            cancelSubscription()
            mutable.value = mutable.value.copy(problem = null)
            subscribe()
        }

    private fun subscribe() {
        if (subscription != null) return
        if (owner.cancelRelease(session) === connection) subscribed = true
        mutable.value = mutable.value.copy(current = false)
        if (measured && mutable.value.cursor == null && mutable.value.items.isEmpty())
            opening = client.measure(AppOperation.OPEN_SESSION, session)
        subscription =
            owner.scope.launch(start = CoroutineStart.LAZY) {
                while (isActive && connection === client.online && connection != null) {
                    clearEvents()
                    replies.value = emptyMap()
                    awaitingReply = true
                    val reply =
                        client.call(
                            subscribeTimeline(
                                session,
                                mutable.value.cursor,
                                owner.readsWhole(connection),
                            ),
                            work = opening,
                        )
                    if (!isActive || connection !== client.online) return@launch
                    awaitingReply = false
                    when (reply) {
                        is Failure -> {
                            opening = null
                            clearEvents()
                            if (
                                reply.code == ErrorCodes.NOT_FOUND ||
                                    reply.code == ErrorCodes.TOO_MANY_SUBSCRIPTIONS
                            ) {
                                mode = Mode.STOPPED
                                cancelPages()
                                mutable.value =
                                    mutable.value.copy(
                                        problem =
                                            TimelineFailure(reply.message, TimelineRetry.REOPEN),
                                        loadingOlder = false,
                                        restoringHistory = false,
                                    )
                                return@launch
                            }
                            mutable.value =
                                mutable.value.copy(
                                    problem =
                                        TimelineFailure(reply.message, TimelineRetry.SUBSCRIBE)
                                )
                            delay(backOff.nextWait())
                        }
                        is Success -> {
                            subscribed = true
                            backOff.reset()
                            val previous = mutable.value
                            val reading = followingAgain
                            val wait = reading != null && !previous.detached && reply.value.reset
                            val pending =
                                if (wait)
                                    async {
                                        reloadHistory(reply.value, previous, keepPlace = true)
                                    }
                                else null
                            val history =
                                when {
                                    previous.detached ->
                                        reloadHistory(reply.value, previous, keepPlace = true)
                                    pending != null ->
                                        select {
                                            pending.onAwait { it }
                                            checkNotNull(reading).onAwait { null }
                                        }
                                    else -> null
                                }
                            if (!isActive || connection !== client.online) return@launch
                            applyReply(reply.value, history)
                            if (
                                !previous.detached &&
                                    history == null &&
                                    reply.value.reset &&
                                    previous.cursor != null &&
                                    reply.value.older
                            ) {
                                if (pending != null && previous.staysDetached(reply.value)) {
                                    pending.cancel()
                                    restoreHistory(reply.value, previous, null)
                                } else restoreHistory(reply.value, previous, pending)
                            }
                            if (!isActive) return@launch
                            val caughtUp = !overflow && held.all { applyChange(it) && isActive }
                            clearEvents()
                            if (caughtUp) {
                                mutable.value =
                                    mutable.value.copy(
                                        current = mode == Mode.FOLLOWING,
                                        problem = mutable.value.pageFailure,
                                    )
                                opening?.end()
                                opening = null
                                subscription = null
                                if (!following) unsubscribe()
                                return@launch
                            }
                        }
                    }
                }
            }
        subscription?.start()
    }

    private fun TimelineSnapshot.staysDetached(reply: TimelineSubscription) =
        items.last().seq < if (detached) reply.items.last().seq else reply.items.first().seq

    private fun restoreHistory(
        reply: TimelineSubscription,
        previous: TimelineSnapshot,
        pending: Deferred<TimelinePage?>?,
    ) {
        mutable.value = mutable.value.copy(restoringHistory = true)
        recovery =
            owner.scope.launch {
                val history =
                    if (pending == null) reloadHistory(reply, previous, keepPlace = false)
                    else pending.await()
                if (!isActive || connection !== client.online) return@launch
                val latest = mutable.value.copy(restoringHistory = false)
                if (history == null || latest.pageBoundary != reply.items.first().seq) {
                    mutable.value = latest
                    return@launch
                }
                merge(
                    history.items,
                    checkNotNull(latest.cursor),
                    latest.copy(
                        pageBoundary = history.items.firstOrNull()?.seq ?: latest.pageBoundary,
                        older = history.older,
                    ),
                )
            }
        if (pending != null) recovery?.invokeOnCompletion { pending.cancel() }
    }

    private suspend fun reloadHistory(
        reply: TimelineSubscription,
        state: TimelineSnapshot,
        keepPlace: Boolean,
    ): TimelinePage? {
        val cursor = state.cursor ?: return null
        if (!reply.reset || !state.detached && cursor.epoch == reply.epoch) return null
        val boundary = state.pageBoundary ?: return null
        val last = state.items.lastOrNull() ?: return null
        val first = reply.items.firstOrNull()?.seq ?: return null
        val separate = keepPlace && state.staysDetached(reply)
        if (!separate && (!reply.older || boundary >= first)) return null
        if (
            !separate &&
                last.seq >= first &&
                reply.items.none { it.seq == last.seq && it.id == last.id }
        )
            return null
        var before = if (separate) last.seq + 1 else first
        val items = ArrayDeque<TimelineItem>()
        var bytes = 0L
        while (true) {
            val result = client.call(fetchTimeline(session, before))
            if (result !is Success || state.detached && mutable.value.items !== state.items)
                return null
            val page = result.value
            if (
                separate &&
                    items.isEmpty() &&
                    page.items.lastOrNull()?.let { it.seq == last.seq && it.id == last.id } != true
            )
                return null
            val start = page.items.firstOrNull()?.seq ?: return null
            if (start >= before) return null
            val rows = page.items.filter { it.seq >= boundary }
            bytes += rows.sumOf { it.encodedBytes.toLong() }
            if (bytes > MAX_BYTES || items.size + rows.size > MAX_ITEMS) return null
            items.addAll(0, rows)
            if (!page.older || start <= boundary)
                return TimelinePage(items.toList(), page.older || start < boundary)
            before = start
        }
    }

    private fun applyReply(reply: TimelineSubscription, history: TimelinePage?) {
        val cursor = Cursor(reply.epoch, reply.seq)
        growing = GrowingItems(reply.items)
        if (!reply.reset) {
            merge(reply.items, cursor)
            return
        }
        cancelPages()
        val previous = mutable.value
        val base =
            TimelineSnapshot(
                older = history?.older ?: reply.older,
                historyGeneration = previous.historyGeneration + 1,
            )
        if (history != null && previous.staysDetached(reply)) {
            if (mode == Mode.FOLLOWING) watchingRequests = true
            mode = Mode.DETACHED
            detachedAt = cursor
            merge(
                reply.items,
                cursor,
                base.copy(
                    items = history.items,
                    pageBoundary = history.items.first().seq,
                    detached = true,
                    newerUntil = reply.items.last().seq,
                    liveTurn = if (watchingRequests) emptyList() else null,
                    pages = previous.pages,
                ),
            )
        } else {
            mode = Mode.FOLLOWING
            merge(history?.items.orEmpty() + reply.items, cursor, base)
        }
    }

    internal fun receive(reply: QuickReply) {
        val source = connection ?: return
        if (!following || source !== client.online || QUICK_REPLIES !in source.features) return
        val previous = replies.value[reply.message]
        val failed = reply.complete && previous?.complete == false
        replies.value =
            if (reply.text.isEmpty() && !failed) replies.value - reply.message
            else replies.value + (reply.message to reply)
    }

    internal fun receive(change: TimelineChange, event: Event) {
        if (!following || connection == null || connection !== client.online || overflow) return
        if (subscription != null) {
            val bytes = event.encodedBytes
            if (held.size >= MAX_EVENTS || heldBytes + bytes > MAX_BYTES) {
                clearEvents()
                overflow = true
            } else {
                held += change
                heldBytes += bytes
            }
        } else if (!applyChange(change)) subscribe()
    }

    private fun applyChange(change: TimelineChange): Boolean {
        val cursor = mutable.value.cursor ?: return false
        if (change.epoch != cursor.epoch) return false
        if (change.seq <= cursor.seq) return true
        if (change.previous != cursor.seq) return false
        val items =
            growing.receive(change)
                ?: run {
                    owner.misfit(connection)
                    return false
                }
        if (change.grown.isNotEmpty()) owner.fit()
        merge(items, Cursor(change.epoch, change.seq))
        return true
    }

    private fun merge(
        incoming: List<TimelineItem>,
        cursor: Cursor,
        previous: TimelineSnapshot = mutable.value,
        olderPage: Boolean? = null,
        forward: Boolean = false,
    ) {
        val detachedUpdate = mode == Mode.DETACHED && olderPage == null
        val liveTurn =
            previous.liveTurn?.let { turn ->
                if (!detachedUpdate) turn
                else {
                    val latest = turn.associateByTo(HashMap()) { it.id }
                    for (item in incoming) {
                        if (item.rev > (latest[item.id]?.rev ?: -1)) latest[item.id] = item
                    }
                    latest.values.sortedBy { it.seq }.lastTurn()
                }
            }
        if (
            detachedUpdate &&
                incoming.none {
                    it.content is ItemContent.Page ||
                        it.content is ItemContent.Request ||
                        it.content is ItemContent.Subagent
                }
        ) {
            mutable.value = previous.copy(cursor = cursor, liveTurn = liveTurn)
            return
        }
        var liveRuns = previous.liveRuns
        val requests = previous.openRequests.associateByTo(HashMap()) { it.id }
        val pages = previous.pages.toMutableMap()
        val byId = previous.items.associateByTo(HashMap()) { it.id }
        for (item in incoming) {
            val content = item.content
            if (content is ItemContent.Page && item.rev > (pages[content.page]?.rev ?: -1)) {
                pages[content.page] = PageRevision(item.rev, content)
                if (pages.size > ProtocolLimits.MAX_PAGES_PER_SESSION)
                    pages.remove(pages.keys.first())
            }
            if (
                detachedUpdate &&
                    content is ItemContent.Subagent &&
                    item.rev > (liveRuns[item.id]?.rev ?: -1)
            ) {
                liveRuns = liveRuns + (item.id to item)
            }
            val old = byId[item.id]
            if (content is ItemContent.Request && item.rev > (requests[item.id]?.rev ?: -1)) {
                if (item.isOpenRequest()) requests[item.id] = item else requests.remove(item.id)
            }
            if (
                detachedUpdate &&
                    (old == null ||
                        content !is ItemContent.Page &&
                            content !is ItemContent.Request &&
                            content !is ItemContent.Subagent)
            )
                continue
            if (old == null || item.rev > old.rev) byId[item.id] = item
        }
        val sorted = byId.values.sortedBy { it.seq }
        var bytes = sorted.sumOf { it.encodedBytes.toLong() }
        var start = 0
        var end = sorted.size
        while (end - start > MAX_ITEMS || bytes > MAX_BYTES) {
            val removed =
                if (forward || mode == Mode.FOLLOWING && olderPage == null && page == null)
                    sorted[start++]
                else sorted[--end]
            bytes -= removed.encodedBytes
        }
        val items = Collections.unmodifiableList(ArrayList(sorted.subList(start, end)))
        val first = items.firstOrNull()?.seq
        val boundary = previous.pageBoundary
        val pageBoundary =
            when {
                olderPage != null && !forward -> incoming.firstOrNull()?.seq
                boundary == null -> first
                start > 0 && first != null && first > boundary -> first
                else -> boundary
            }
        val last = previous.items.lastOrNull()?.seq
        val appended =
            if (detachedUpdate || olderPage != null || previous.cursor == null) 0
            else incoming.count { last == null || it.seq > last }
        val detach = end < sorted.size
        if ((detach || previous.newerUntil != null) && mode == Mode.FOLLOWING) {
            detachedAt = cursor
            mode = Mode.DETACHED
            watchingRequests = previous.newerUntil != null || requests.isNotEmpty()
            if (!following) {
                unsubscribe()
                cancelSubscription()
            }
        }
        mutable.value =
            previous.copy(
                items = items,
                pageBoundary = pageBoundary,
                liveTurn = liveTurn,
                liveRuns = liveRuns,
                openRequests = requests.values.sortedBy { it.seq },
                newerUntil = previous.newerUntil ?: if (detach) sorted.last().seq else null,
                pages = Collections.unmodifiableMap(pages),
                cursor = cursor,
                older = start > 0 || (olderPage ?: previous.older),
                current = previous.current && mode == Mode.FOLLOWING,
                detached = mode == Mode.DETACHED,
                appended = previous.appended + appended,
                loadingOlder = page != null,
                problem = if (olderPage == null) previous.problem else null,
            )
    }

    suspend fun loadOlder() = readPage()

    suspend fun loadNewer() = readPage(forward = true)

    private suspend fun readPage(
        target: Long? = null,
        forward: Boolean = false,
        expected: TimelineHit? = null,
    ): Unit {
        val caller = kotlin.coroutines.coroutineContext.job
        withContext(owner.dispatcher) {
            val state = mutable.value
            val boundary = state.pageBoundary ?: return@withContext
            if (forward && state.newerUntil == null || !forward && !state.older) return@withContext
            if (page != null || !state.current && mode != Mode.DETACHED) return@withContext
            val source = client.online ?: return@withContext
            if (source !== connection || changedEpoch) return@withContext
            recovery?.cancel()
            mutable.value =
                state.copy(loadingOlder = true, restoringHistory = false, problem = null)
            page =
                owner.scope.launch(start = CoroutineStart.LAZY) {
                    val result =
                        if (forward) nextPage(state)
                        else client.call(fetchTimeline(session, target?.plus(1) ?: boundary))
                    if (!isActive || source !== client.online) return@launch
                    page = null
                    if (
                        expected != null &&
                            (!caller.isActive ||
                                target != null &&
                                    result is Success &&
                                    result.value.items.none {
                                        it.seq == target &&
                                            it.id == expected.item &&
                                            it.rev == expected.rev
                                    })
                    ) {
                        mutable.value = mutable.value.copy(loadingOlder = false)
                        return@launch
                    }
                    when (result) {
                        is Failure ->
                            mutable.value =
                                mutable.value.copy(
                                    loadingOlder = false,
                                    problem =
                                        TimelineFailure(
                                            result.message,
                                            if (forward) TimelineRetry.NEWER
                                            else TimelineRetry.PAGE,
                                        ),
                                )
                        is Success -> {
                            val latest = mutable.value
                            if (target != null && result.value.items.isEmpty()) {
                                mutable.value = latest.copy(loadingOlder = false)
                                return@launch
                            }
                            if (
                                forward &&
                                    result.value.items.none { it.seq > latest.items.last().seq }
                            ) {
                                returnToLatest()
                                return@launch
                            }
                            val base =
                                if (target == null) latest
                                else
                                    latest.copy(
                                        items = emptyList(),
                                        liveTurn = latest.liveTurn ?: latest.items.lastTurn(),
                                        newerUntil = latest.newerUntil ?: latest.items.last().seq,
                                    )
                            merge(
                                if (forward)
                                    result.value.items.filter { it.seq > latest.items.last().seq }
                                else result.value.items,
                                checkNotNull(latest.cursor),
                                base,
                                olderPage = if (forward) latest.older else result.value.older,
                                forward = forward,
                            )
                            if (
                                forward &&
                                    mutable.value.items.last().seq >= checkNotNull(state.newerUntil)
                            ) {
                                mode = Mode.FOLLOWING
                                mutable.value =
                                    mutable.value.copy(
                                        liveTurn = null,
                                        liveRuns = emptyMap(),
                                        detached = false,
                                        newerUntil = null,
                                        cursor = detachedAt,
                                    )
                                cancelSubscription()
                                subscribe()
                            }
                        }
                    }
                }
            page?.start()
        }
    }

    private suspend fun nextPage(state: TimelineSnapshot): SessionResult<TimelinePage> {
        val end = checkNotNull(state.newerUntil) + 1
        var start = state.items.last().seq + 1
        var span = PAGE_SIZE
        while (true) {
            val before = minOf(start + span, end)
            val result = client.call(fetchTimeline(session, before))
            if (result is Failure) return result
            val page = (result as Success).value
            if (page.older && (page.items.firstOrNull()?.seq ?: start) > start) {
                span = (before - start) / 2
            } else if (before < end && page.items.none { it.seq >= start }) {
                start = before
                span *= 2
            } else return result
        }
    }

    /**
     * Reads older items until the one at [seq] is there, and says whether it is. It stops when a
     * page cannot be read, and leaves that problem to the person.
     */
    suspend fun loadTo(seq: Long, expected: TimelineHit? = null): Boolean {
        var nearbyPages = 2
        while (true) {
            val state = snapshot.first {
                !it.loadingOlder && it.cursor != null && (it.current || it.detached)
            }
            if (state.detached && (state.items.lastOrNull()?.seq ?: 0) < seq) {
                returnToLatest()
                continue
            }
            val boundary = state.pageBoundary ?: return false
            if (boundary <= seq) return true
            if (!state.older) return false
            val direct = boundary - seq > PAGE_SIZE * nearbyPages
            readPage(target = seq.takeIf { direct }, expected = expected)
            nearbyPages--
            val next = snapshot.first { !it.loadingOlder }
            if (next.problem != null || next.pageBoundary == boundary) return false
        }
    }

    suspend fun returnToLatest() =
        withContext(owner.dispatcher) {
            if (mode != Mode.DETACHED) {
                cancelPages()
                mutable.value =
                    mutable.value.copy(
                        loadingOlder = false,
                        restoringHistory = false,
                        problem =
                            mutable.value.problem?.takeUnless { it.retry == TimelineRetry.PAGE },
                    )
                return@withContext
            }
            cancelWork()
            mode = Mode.FOLLOWING
            mutable.value =
                mutable.value.copy(
                    cursor = null,
                    liveTurn = null,
                    liveRuns = emptyMap(),
                    newerUntil = null,
                    detached = false,
                    loadingOlder = false,
                    problem = null,
                )
            if (connection != null && connection === client.online) subscribe()
        }

    private fun unsubscribe() {
        val source = connection
        if (source != null && source === client.online && (subscribed || awaitingReply))
            owner.release(session, source)
        subscribed = false
    }

    internal fun dispose() {
        if (!owner.remove(this)) return
        mode = Mode.CLOSED
        unsubscribe()
        cancelWork()
        mutable.value = TimelineSnapshot()
        replies.value = emptyMap()
    }

    /**
     * Stops reading changes and keeps what was read, so that opening the session again reads only
     * what changed since. It is dropped when others need its place.
     */
    suspend fun leave() =
        withContext(owner.dispatcher) {
            if (mode != Mode.FOLLOWING || mutable.value.cursor == null) return@withContext dispose()
            unsubscribe()
            connect(null)
            left = true
            mutable.value = mutable.value.copy(problem = null)
            owner.trimLeft()
        }

    suspend fun close() = withContext(owner.dispatcher) { dispose() }
}
