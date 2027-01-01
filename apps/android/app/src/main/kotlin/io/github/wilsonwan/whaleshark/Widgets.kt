package io.github.wilsonwan.whaleshark

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.text.format.DateFormat
import android.widget.RemoteViews
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.graphics.toArgb
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.LimitChoice
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.produceIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private fun AppWidgetProvider.redraw(context: Context) {
    val pending: BroadcastReceiver.PendingResult? = goAsync()
    val app = context.applicationContext as? WhalesharkApp
    if (app == null) {
        pending?.finish()
        return
    }
    val widgets = Widgets(context)
    app.scope.launch {
        try {
            withContext(Dispatchers.IO) { widgets.render() }
        } finally {
            pending?.finish()
        }
    }
    app.widgets.wanted()
}

private fun AppWidgetProvider.forget(context: Context, ids: IntArray) {
    val app = context.applicationContext as? WhalesharkApp ?: return
    val pending: BroadcastReceiver.PendingResult? = goAsync()
    app.scope.launch {
        try {
            withContext(Dispatchers.IO) { Widgets(context).choices.forget(ids.toSet()) }
        } finally {
            pending?.finish()
        }
    }
}

class SessionsWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
        redraw(context)

    override fun onDeleted(context: Context, ids: IntArray) = forget(context, ids)
}

class LimitsWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
        redraw(context)

    override fun onDeleted(context: Context, ids: IntArray) = forget(context, ids)
}

internal fun asOf(
    at: Long,
    live: Boolean,
    now: Long,
    time: (Long) -> String,
    stale: String = "Offline · last known",
): String {
    val zone = ZoneId.systemDefault()
    val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val stamp =
        if (day == today) time(at)
        else DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH).format(day) + ", " + time(at)
    return if (live) "Updated $stamp" else "$stale $stamp"
}

/** A share with at most one decimal, as the Usage tab writes it: 42%, 12.5%. */
internal fun percent(share: Double): String {
    val rounded = Math.round(share * 10) / 10.0
    return (if (rounded == Math.floor(rounded)) rounded.toLong().toString()
    else rounded.toString()) + "%"
}

/**
 * When a limit starts over, in words that stay true while the widget is not redrawn, or nothing
 * once that time has passed.
 */
internal fun resetWords(at: Long, now: Long, time: (Long) -> String): String {
    val zone = ZoneId.systemDefault()
    val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val prefix =
        when {
            at <= now -> return ""
            day == today -> ""
            day.toEpochDay() - today.toEpochDay() < 7 ->
                DateTimeFormatter.ofPattern("EEE", Locale.ENGLISH).format(day) + " "
            else -> DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH).format(day) + " "
        }
    return "Resets $prefix${time(at)}"
}

/** What the widgets of both kinds are drawn with, at the time [now]. */
internal class WidgetDrawing(val context: Context, val now: Long) {
    private val themes = context.colourThemes()

    internal fun RemoteViews.color(id: Int, method: String, token: ColorToken) =
        setColorInt(id, method, themes[false][token].toArgb(), themes[true][token].toArgb())

    internal fun RemoteViews.tint(id: Int, method: String, token: ColorToken) =
        setColorStateList(
            id,
            method,
            ColorStateList.valueOf(themes[false][token].toArgb()),
            ColorStateList.valueOf(themes[true][token].toArgb()),
        )

    private val time = DateFormat.getTimeFormat(context)

    fun stamp(at: Long): String = time.format(Date(at))

    fun frame(
        layout: Int,
        title: String,
        known: Known<*>,
        empty: Int?,
        stale: String = "Offline · last known",
        waiting: Int = R.string.widget_waiting,
    ) =
        RemoteViews(context.packageName, layout).apply {
            tint(android.R.id.background, "setBackgroundTintList", ColorTokens.bgFill)
            setTextViewText(R.id.widget_title, title)
            color(R.id.widget_title, "setTextColor", ColorTokens.textPrimary)
            setTextViewText(
                R.id.widget_when,
                when {
                    known.at != 0L -> asOf(known.at, known.live, now, ::stamp, stale)
                    known.items.isNotEmpty() -> stale
                    else -> context.getString(waiting)
                },
            )
            color(R.id.widget_when, "setTextColor", ColorTokens.textMuted)
            setTextViewText(
                R.id.widget_empty,
                if (known.at == 0L || empty == null) "" else context.getString(empty),
            )
            color(R.id.widget_empty, "setTextColor", ColorTokens.textMuted)
            setEmptyView(R.id.widget_list, R.id.widget_empty)
        }

    fun activity(target: Intent, code: Int, mutable: Boolean = false): PendingIntent =
        PendingIntent.getActivity(
            context,
            code,
            target,
            PendingIntent.FLAG_UPDATE_CURRENT or
                if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE,
        )
}

/** Whether titles stay out of the widgets, for the app lock or as notices do not show texts. */
private fun hidesTitles(context: Context): Boolean {
    val app = context.applicationContext as? WhalesharkApp
    val settings = app?.lock?.settings?.value ?: storedLock(context)
    return settings.enabled ||
        app?.watch?.asks == false ||
        !WatchFiles(context.noBackupFilesDir, 0).setup().asks
}

/** Draws the home screen widgets from what the app last stored. */
internal class Widgets(
    private val context: Context,
    private val now: () -> Long = System::currentTimeMillis,
    private val hides: () -> Boolean = { hidesTitles(context) },
) {
    private val manager = AppWidgetManager.getInstance(context)
    private val store by lazy { WidgetStore(File(context.noBackupFilesDir, "widgets")) }
    val choices by lazy { WidgetChoiceStore(File(context.noBackupFilesDir, "widget-choices")) }

    private fun ids(kind: Class<*>) = manager.getAppWidgetIds(ComponentName(context, kind))

    val sessionsShown
        get() = ids(SessionsWidget::class.java).isNotEmpty()

    val limitsShown
        get() = ids(LimitsWidget::class.java).isNotEmpty()

    fun read() = synchronized(guard) { store.read() }

    fun write(state: WidgetState) =
        synchronized(guard) {
            val chosen = choices.read()
            if (!store.write(state, chosen.values)) return@synchronized false
            draw(state, chosen)
            true
        }

    /** Reads files, so it does not belong on the main thread. */
    fun render() = synchronized(guard) { draw(store.read()) }

    fun shownSessions(state: WidgetState) =
        if (hides()) state.sessions.copy(items = state.sessions.items.map { it.masked() })
        else state.sessions

    private fun draw(state: WidgetState, chosen: Map<Int, WidgetChoice> = choices.read()) {
        val drawing = WidgetDrawing(context, now())
        val sessions = ids(SessionsWidget::class.java)
        if (sessions.isNotEmpty()) {
            val shown = shownSessions(state)
            for (id in sessions) manager.updateAppWidget(
                id,
                drawing.sessions(id, shown, chosen[id] ?: WidgetChoice()),
            )
        }
        for (id in ids(LimitsWidget::class.java)) manager.updateAppWidget(
            id,
            drawing.limits(state.limits, chosen[id] ?: WidgetChoice()),
        )
    }

    private companion object {
        /** Held while drawing, so that an older state is never drawn over a newer one. */
        val guard = Any()
    }
}

/** Keeps the widgets' file up to date while connections are up. */
internal class WidgetFeed(
    private val widgets: Widgets,
    private val scope: CoroutineScope,
    private val wall: () -> Long = System::currentTimeMillis,
) {
    private val lock = Mutex()
    private val io = Dispatchers.IO.limitedParallelism(1)
    private val asked = MutableStateFlow(0)

    private val _state = MutableStateFlow<WidgetState?>(null)

    /** What the widgets were drawn from last, or null before it was read. */
    val state = _state.asStateFlow()

    suspend fun choice(id: Int) = withContext(io) { widgets.choices.read()[id] ?: WidgetChoice() }

    suspend fun choose(id: Int, choice: WidgetChoice) = lock.withLock {
        val saved =
            withContext(io) {
                widgets.choices.save(id, choice).also { if (it) widgets.render() }
            }
        if (saved) wanted()
        saved
    }

    /** Draws the widgets again from what is known. */
    fun draw() {
        scope.launch(io) { widgets.render() }
    }

    private suspend fun change(update: (WidgetState) -> WidgetState) = lock.withLock {
        withContext(io) {
            val before = widgets.read()
            val after = update(before)
            _state.value = if (after == before || widgets.write(after)) after else before
        }
    }

    /** Reads again after placement, a choice change or a system redraw request. */
    fun wanted() {
        asked.value++
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    fun follow(machines: StateFlow<List<Machine>?>, reading: ReadingSettings? = null) {
        scope.launch {
            change {
                it.copy(
                    sessions = it.sessions.copy(live = false),
                    limits = it.limits.stale(),
                )
            }
            var last: TimeMark? = null
            val snapshots =
                machines.filterNotNull().flatMapLatest { all ->
                    val ids = all.map { it.entry.id }.toSet()
                    all.fresh().combine(snapshotFlow { reading?.sessionPinOrder.orEmpty() }) {
                        fresh,
                        saved ->
                        val servers =
                            all.mapNotNull { machine ->
                                    val id = machine.entry.id
                                    val server = machine.serverId
                                    if (
                                        server != null &&
                                            machine.sessions?.connection?.ordersSessions == true
                                    )
                                        id to server
                                    else null
                                }
                                .toMap()
                        Triple(ids, fresh, SessionPinOrder(servers, saved))
                    }
                }
            asked.collectLatest {
                coroutineScope {
                    val updates = snapshots.conflate().produceIn(this)
                    for (first in updates) {
                        val apart = if (widgets.sessionsShown) APART else UNSEEN_APART
                        delay(maxOf(SETTLE, last?.let { apart - it.elapsedNow() } ?: SETTLE))
                        val (ids, fresh, pins) = updates.tryReceive().getOrNull() ?: first
                        change { state ->
                            val now = wall()
                            val read = fresh.mapValues { (id, directory) ->
                                directory.widgetSessions(id, now, pins)
                            }
                            state.copy(sessions = mergeSessions(state.sessions, read, ids, now))
                        }
                        last = TimeSource.Monotonic.markNow()
                    }
                }
            }
        }
        scope.launch {
            machines
                .filterNotNull()
                .flatMapLatest { all ->
                    val ids = all.map { it.entry.id }.toSet()
                    combine(all.connected(), all.outsideAnswers()) { connected, answers ->
                        Triple(ids, connected, answers)
                    }
                }
                .distinctUntilChanged()
                .combine(asked) { connected, _ -> connected }
                .collectLatest { (ids, connected, _) ->
                    val online = connected.map { it.entry.id }.toSet()
                    change { state ->
                        val limits =
                            state.limits.items
                                .filter {
                                    if (it.machine == null) ids.isNotEmpty() else it.machine in ids
                                }
                                .map { if (it.machine in online) it else it.copy(current = false) }
                        val open = if (ids.isEmpty()) emptySet() else state.limits.open
                        state.copy(limits = limits.knownLimits().copy(open = open))
                    }
                    if (connected.isEmpty()) return@collectLatest
                    while (true) {
                        val waiting = widgets.limitsShown && readLimits(connected)
                        if (waiting) delay(USAGE_SCAN_PAUSE_MS) else delay(LIMITS_EVERY)
                    }
                }
        }
    }

    private suspend fun readLimits(connected: List<Machine>): Boolean {
        val answers =
            connected
                .mapNotNull { machine ->
                    val sessions = machine.sessions ?: return@mapNotNull null
                    val connection = sessions.connection ?: return@mapNotNull null
                    val entries =
                        when (val result = sessions.actions.usageLimits(connection, false)) {
                            is SessionResult.Success -> result.value
                            is SessionResult.Failure ->
                                if (result.code == "unknown_method") emptyList()
                                else return@mapNotNull null
                        }
                    machine.entry.id to entries.map { Reading(machine.entry.id, machine.name, it) }
                }
                .toMap()
        val readings = answers.values.flatten()
        val waiting = readings.any { it.entry.state == LimitState.WAITING }
        val open = connected.flatMap { it.asked(answers[it.entry.id].orEmpty()) }.toSet()
        val limits =
            accounts(readings).flatMap { plan ->
                plan.limits.windows.map {
                    WidgetLimit(
                        plan.agent,
                        "${usageAgentName(plan.agent)} · ${windowName(plan.agent, it)}",
                        it.percentUsed?.let { used -> (100 - used).coerceIn(0.0, 100.0) },
                        it.resetsAt,
                        plan.reading.entry.readAt,
                        plan.current,
                        plan.reading.machine,
                        plan.limits.accountKey,
                    )
                }
            }
        val missing = readings.filter {
            it.entry.limits?.windows.isNullOrEmpty() &&
                (it.entry.state == LimitState.FAILED || it.entry.state == LimitState.WAITING)
        }
        change { state ->
            val saved =
                state.limits.items
                    .filter { row ->
                        if (row.machine == null) answers.isEmpty()
                        else
                            row.machine !in answers ||
                                missing.any {
                                    it.machine == row.machine && it.entry.agent == row.agent
                                }
                    }
                    .map { it.copy(current = false) }
            val merged =
                (limits + saved)
                    .groupBy { it.agent to it.accountKey }
                    .values
                    .flatMap { rows ->
                        if (rows.first().accountKey == null) return@flatMap rows
                        val best = rows.maxWith(compareBy({ it.current }, { it.readAt }))
                        rows.filter { it.machine == best.machine }
                    }
            state.copy(limits = merged.knownLimits().copy(open = open))
        }
        return waiting
    }

    /** The agents that Usage asks about for their limits, and not those it does not list. */
    private suspend fun Machine.asked(readings: List<Reading>): List<String> {
        val open = readings.map { it.entry }.filter { it.choice == LimitChoice.OPEN }
        val sessions = sessions
        val connection = sessions?.connection
        if (open.isEmpty() || connection == null) return emptyList()
        val listed = sessions.actions.usageSources(connection)
        if (listed !is SessionResult.Success) return emptyList()
        val limited = listed.value.filter { it.limits }.map { it.agent }
        return open.map { it.agent }.filter { it in limited }
    }

    private fun List<Machine>.fresh(): Flow<Map<String, DirectorySnapshot>> {
        val linked = mapNotNull { machine ->
            val link = machine.sessions?.link ?: return@mapNotNull null
            combine(link.state, link.directory.snapshot, link.directory.activity) {
                state,
                snapshot,
                activity ->
                if (state !is MachineState.Connected || !activity.current) null
                else machine.entry.id to snapshot
            }
        }
        return if (linked.isEmpty()) flowOf(emptyMap())
        else combine(linked) { pairs -> pairs.filterNotNull().toMap() }
    }

    private fun List<Machine>.connected(): Flow<List<Machine>> {
        val states = mapNotNull { machine -> machine.sessions?.link?.state?.map { machine to it } }
        return if (states.isEmpty()) flowOf(emptyList())
        else
            combine(states) { pairs ->
                pairs.filter { it.second is MachineState.Connected }.map { it.first }
            }
    }

    /** What may be read outside Whaleshark, as limits are read again when that changes. */
    private fun List<Machine>.outsideAnswers(): Flow<List<Map<String, Boolean>?>> {
        val answers = mapNotNull { machine ->
            machine.sessions?.link?.directory?.snapshot?.map { it.settings()?.usageSources }
        }
        return if (answers.isEmpty()) flowOf(emptyList())
        else combine(answers) { it.toList() }.distinctUntilChanged()
    }

    private companion object {
        /** How often limits are read again while a connection stays up. */
        val LIMITS_EVERY = 15.minutes

        /** Changes that come together are drawn once. */
        val SETTLE = 1.seconds

        /** The least time between two drawings while sessions keep moving. */
        val APART = 5.seconds

        /** The same for a file that no widget shows yet. */
        val UNSEEN_APART = 60.seconds
    }
}
