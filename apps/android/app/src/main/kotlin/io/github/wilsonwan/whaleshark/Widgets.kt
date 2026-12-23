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
import android.view.View
import android.widget.RemoteViews
import androidx.compose.ui.graphics.toArgb
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.watch.watched
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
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
            val (state, hidden) =
                withContext(Dispatchers.IO) {
                    runCatching { widgets.read() }.getOrDefault(WidgetState()) to
                        runCatching { widgets.hidden() }.getOrDefault(true)
                }
            widgets.render(state, hidden)
        } finally {
            pending?.finish()
        }
    }
    app.widgets.wanted()
}

class SessionsWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
        redraw(context)
}

class LimitsWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
        redraw(context)
}

private fun RemoteViews.color(id: Int, method: String, token: ColorToken) =
    setColorInt(id, method, token.light.toArgb(), token.dark.toArgb())

private fun RemoteViews.tint(id: Int, method: String, token: ColorToken) =
    setColorStateList(
        id,
        method,
        ColorStateList.valueOf(token.light.toArgb()),
        ColorStateList.valueOf(token.dark.toArgb()),
    )

/** "Updated 14:05", or the last known time when no connection was up. */
internal fun asOf(at: Long, live: Boolean, now: Long, time: (Long) -> String): String {
    val zone = ZoneId.systemDefault()
    val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val stamp =
        if (day == today) time(at)
        else DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH).format(day) + ", " + time(at)
    return if (live) "Updated $stamp" else "Offline · last known $stamp"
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

/** Draws the home screen widgets from what the app last stored. */
internal class Widgets(
    private val context: Context,
    private val now: () -> Long = System::currentTimeMillis,
    private val hides: () -> Boolean = { storedLock(context).enabled },
) {
    private val manager = AppWidgetManager.getInstance(context)
    private val store by lazy { WidgetStore(File(context.noBackupFilesDir, "widgets")) }
    private val time = DateFormat.getTimeFormat(context)

    private fun ids(kind: Class<*>) = manager.getAppWidgetIds(ComponentName(context, kind))

    val sessionsShown
        get() = ids(SessionsWidget::class.java).isNotEmpty()

    val limitsShown
        get() = ids(LimitsWidget::class.java).isNotEmpty()

    fun read() = store.read()

    fun write(state: WidgetState) {
        store.write(state)
        render(state)
    }

    fun hidden() = hides()

    /** [hidden] reads a file, so callers on the main thread read it elsewhere first. */
    fun render(state: WidgetState = store.read(), hidden: Boolean = hides()) {
        val sessions = ids(SessionsWidget::class.java)
        val shown =
            if (hidden) state.sessions.copy(items = state.sessions.items.map { it.masked() })
            else state.sessions
        if (sessions.isNotEmpty()) manager.updateAppWidget(sessions, sessions(shown))
        val limits = ids(LimitsWidget::class.java)
        if (limits.isNotEmpty()) manager.updateAppWidget(limits, limits(state.limits))
    }

    private fun stamp(at: Long) = time.format(Date(at))

    private fun frame(layout: Int, title: String, known: Known<*>, empty: Int) =
        RemoteViews(context.packageName, layout).apply {
            tint(android.R.id.background, "setBackgroundTintList", ColorTokens.bgFill)
            setTextViewText(R.id.widget_title, title)
            color(R.id.widget_title, "setTextColor", ColorTokens.textPrimary)
            setTextViewText(
                R.id.widget_when,
                if (known.at == 0L) context.getString(R.string.widget_waiting)
                else asOf(known.at, known.live, now(), ::stamp),
            )
            color(R.id.widget_when, "setTextColor", ColorTokens.textMuted)
            setTextViewText(R.id.widget_empty, if (known.at == 0L) "" else context.getString(empty))
            color(R.id.widget_empty, "setTextColor", ColorTokens.textMuted)
            setEmptyView(R.id.widget_list, R.id.widget_empty)
        }

    private fun open(target: Intent, code: Int, mutable: Boolean = false) =
        PendingIntent.getActivity(
            context,
            code,
            target,
            PendingIntent.FLAG_UPDATE_CURRENT or
                if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE,
        )

    private fun sessions(known: Known<LiveSession>): RemoteViews {
        val running = known.items.count { !it.needsYou }
        val asking = known.items.size - running
        val title =
            listOfNotNull(
                    "$running running".takeIf { running > 0 },
                    (if (asking == 1) "1 needs you" else "$asking need you").takeIf { asking > 0 },
                )
                .joinToString(" · ")
                .ifEmpty { context.getString(R.string.widget_sessions) }
        val views = frame(R.layout.widget_sessions, title, known, R.string.widget_nothing_running)
        views.setOnClickPendingIntent(
            R.id.widget_header,
            open(Intent().setClassName(context, TAP), CODE_SESSIONS),
        )
        views.setPendingIntentTemplate(
            R.id.widget_list,
            open(Intent().setClassName(context, TAP), CODE_ROW, mutable = true),
        )
        val items = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
        for ((index, session) in known.items.withIndex()) {
            val row = RemoteViews(context.packageName, R.layout.widget_session)
            row.setTextViewText(R.id.widget_tile, tileLetter(session.project))
            row.setColorStateList(
                R.id.widget_tile,
                "setBackgroundTintList",
                ColorStateList.valueOf(tileColor(session.project).toArgb()),
                ColorStateList.valueOf(tileColor(session.project).toArgb()),
            )
            row.color(R.id.widget_tile, "setTextColor", ColorTokens.qrLight)
            row.setTextViewText(R.id.widget_name, noticeText(session.title))
            row.color(R.id.widget_name, "setTextColor", ColorTokens.textPrimary)
            row.setTextViewText(
                R.id.widget_detail,
                noticeText("${session.status} · ${session.project}"),
            )
            row.color(
                R.id.widget_detail,
                "setTextColor",
                if (session.needsYou) ColorTokens.statusApprBadgeFg else ColorTokens.statusWorking,
            )
            row.setOnClickFillInIntent(
                R.id.widget_row,
                Intent()
                    .putExtra("machine", session.target.machine)
                    .putExtra("session", session.target.id),
            )
            items.addItem(index.toLong(), row)
        }
        views.setRemoteAdapter(R.id.widget_list, items.build())
        return views
    }

    private fun limits(known: Known<WidgetLimit>): RemoteViews {
        val views =
            frame(
                R.layout.widget_limits,
                context.getString(R.string.widget_limits),
                known,
                R.string.widget_no_limits,
            )
        views.setOnClickPendingIntent(
            R.id.widget_header,
            open(Intent(context, MainActivity::class.java), CODE_LIMITS),
        )
        val items = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
        for ((index, limit) in known.items.withIndex()) {
            val row = RemoteViews(context.packageName, R.layout.widget_limit)
            row.setTextViewText(R.id.widget_name, noticeText(limit.name))
            row.color(R.id.widget_name, "setTextColor", ColorTokens.textPrimary)
            val left = limit.left
            row.setTextViewText(
                R.id.widget_percent,
                left?.let { percent(it) + " left" } ?: "Not reported",
            )
            row.setViewVisibility(R.id.widget_bar, if (left == null) View.GONE else View.VISIBLE)
            row.color(
                R.id.widget_percent,
                "setTextColor",
                if (left != null && left < LOW_LEFT) ColorTokens.statusApprBadgeFg
                else ColorTokens.textPrimary,
            )
            row.setProgressBar(R.id.widget_bar, 1000, ((left ?: 0.0) * 10).toInt(), false)
            row.tint(
                R.id.widget_bar,
                "setProgressTintList",
                agentColors[limit.agent] ?: ColorTokens.textMuted,
            )
            row.tint(R.id.widget_bar, "setProgressBackgroundTintList", ColorTokens.borderSubtle)
            row.setTextViewText(
                R.id.widget_detail,
                limit.resetsAt?.let { resetWords(it, now(), ::stamp) } ?: "",
            )
            row.color(R.id.widget_detail, "setTextColor", ColorTokens.textMuted)
            items.addItem(index.toLong(), row)
        }
        views.setRemoteAdapter(R.id.widget_list, items.build())
        return views
    }

    private companion object {
        const val CODE_SESSIONS = 10
        const val CODE_ROW = 11
        const val CODE_LIMITS = 12

        /** Below this share left, the Usage tab warns, and so does the widget. */
        const val LOW_LEFT = 15.0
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

    private suspend fun change(update: (WidgetState) -> WidgetState) = lock.withLock {
        withContext(io) {
            val before = widgets.read()
            val after = update(before)
            if (after != before) widgets.write(after)
        }
    }

    /** Reads again now, as a widget was just placed or the system asked for a redraw. */
    fun wanted() {
        asked.value++
    }

    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    fun follow(machines: StateFlow<List<Machine>?>) {
        scope.launch {
            change {
                it.copy(
                    sessions = it.sessions.copy(live = false),
                    limits = it.limits.copy(live = false),
                )
            }
            machines
                .filterNotNull()
                .flatMapLatest { all -> all.fresh().map { all.map { it.entry.id }.toSet() to it } }
                .combine(asked) { latest, _ -> latest }
                .debounce(1.seconds)
                .collect { (ids, fresh) ->
                    if (!widgets.sessionsShown) return@collect
                    change { it.copy(sessions = mergeSessions(it.sessions, fresh, ids, wall())) }
                }
        }
        scope.launch {
            machines
                .filterNotNull()
                .flatMapLatest { all -> all.connected() }
                .distinctUntilChanged()
                .combine(asked) { connected, _ -> connected }
                .collectLatest { connected ->
                    if (connected.isEmpty()) {
                        change { it.copy(limits = it.limits.copy(live = false)) }
                        return@collectLatest
                    }
                    while (true) {
                        if (widgets.limitsShown) readLimits(connected)
                        delay(LIMITS_EVERY)
                    }
                }
        }
    }

    private suspend fun readLimits(connected: List<Machine>) {
        val readings = connected.flatMap { machine ->
            val sessions = machine.sessions ?: return@flatMap emptyList()
            val connection = sessions.connection ?: return@flatMap emptyList()
            when (val result = sessions.actions.usageLimits(connection, false)) {
                is SessionResult.Success ->
                    result.value.map { Reading(machine.entry.id, machine.name, it) }
                is SessionResult.Failure -> emptyList()
            }
        }
        val limits =
            accounts(readings).flatMap { plan ->
                plan.limits.windows.map {
                    WidgetLimit(
                        plan.agent,
                        "${usageAgentName(plan.agent)} · ${windowName(plan.agent, it)}",
                        it.percentUsed?.let { used -> (100 - used).coerceIn(0.0, 100.0) },
                        it.resetsAt,
                    )
                }
            }
        change { it.copy(limits = Known(limits.take(MOST_WIDGET_ROWS), wall(), live = true)) }
    }

    private fun List<Machine>.fresh(): Flow<Map<String, List<LiveSession>>> {
        val linked = mapNotNull { machine ->
            val link = machine.sessions?.link ?: return@mapNotNull null
            combine(link.state, link.directory.snapshot, link.directory.activity) {
                state,
                snapshot,
                activity ->
                if (state !is MachineState.Connected || !activity.current) null
                else
                    machine.entry.id to
                        snapshot
                            .live(machine.entry.id, machine.name, watched(snapshot, wall()))
                            .leading()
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

    private companion object {
        /** How often limits are read again while a connection stays up. */
        val LIMITS_EVERY = 15.minutes
    }
}
