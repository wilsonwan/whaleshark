package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import io.github.wilsonwan.whaleshark.theme.ColorTokens

/** Below this share left, the Usage tab warns, and so does the widget. */
private const val LOW_LEFT = 15.0

private const val CODE_LIMITS = 12
private const val CODE_CHOOSE = 15

private val smallSize = SizeF(100f, 40f)
private val fullSize = SizeF(150f, 110f)

private fun RemoteViews.show(limit: WidgetLimit, drawing: WidgetDrawing) =
    with(drawing) {
        setTextViewText(R.id.widget_name, noticeText(limit.name))
        color(R.id.widget_name, "setTextColor", ColorTokens.textPrimary)
        val left = limit.left
        setTextViewText(R.id.widget_percent, left?.let { percent(it) + " left" } ?: "Not reported")
        color(
            R.id.widget_percent,
            "setTextColor",
            if (left != null && left < LOW_LEFT) ColorTokens.statusApprBadgeFg
            else ColorTokens.textPrimary,
        )
        setViewVisibility(R.id.widget_bar, if (left == null) View.GONE else View.VISIBLE)
        setProgressBar(R.id.widget_bar, 1000, ((left ?: 0.0) * 10).toInt(), false)
        tint(
            R.id.widget_bar,
            "setProgressTintList",
            agentColors[limit.agent] ?: ColorTokens.textMuted,
        )
        tint(R.id.widget_bar, "setProgressBackgroundTintList", ColorTokens.borderSubtle)
    }

/** The usage widget: every chosen limit, or in a small one the limit with the least left. */
internal fun WidgetDrawing.limits(known: Known<WidgetLimit>, choice: WidgetChoice): RemoteViews {
    val chosen =
        known.copy(open = known.open - choice.withoutAgents).filterLimits {
            it.agent !in choice.withoutAgents
        }
    return RemoteViews(mapOf(smallSize to tightest(chosen), fullSize to all(chosen)))
}

private fun WidgetDrawing.open(asks: Boolean) =
    if (asks) activity(openLimits(context), CODE_CHOOSE)
    else activity(Intent(context, MainActivity::class.java), CODE_LIMITS)

/** Whether it has nothing to show because nobody answered what may be read. */
private val Known<WidgetLimit>.asks
    get() = items.isEmpty() && open.isNotEmpty()

internal fun WidgetDrawing.tightest(known: Known<WidgetLimit>): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_limit_small)
    views.tint(android.R.id.background, "setBackgroundTintList", ColorTokens.bgFill)
    views.setOnClickPendingIntent(android.R.id.background, open(known.asks))
    val limit = known.items.minByOrNull { it.left ?: Double.MAX_VALUE }
    if (limit == null) {
        views.setTextViewText(R.id.widget_name, context.getString(R.string.widget_limits))
        views.color(R.id.widget_name, "setTextColor", ColorTokens.textPrimary)
        views.setTextViewText(
            R.id.widget_percent,
            context.getString(
                if (known.asks) R.string.widget_choose else R.string.widget_unavailable
            ),
        )
        views.color(R.id.widget_percent, "setTextColor", ColorTokens.textMuted)
        views.setViewVisibility(R.id.widget_bar, View.GONE)
        views.setTextViewText(R.id.widget_when, "")
        return views
    }
    views.show(limit, this)
    views.setTextViewText(R.id.widget_when, if (known.live) stamp(known.at) else "Stale")
    views.color(R.id.widget_when, "setTextColor", ColorTokens.textMuted)
    return views
}

internal fun WidgetDrawing.all(known: Known<WidgetLimit>): RemoteViews {
    val views =
        frame(
            R.layout.widget_limits,
            context.getString(R.string.widget_limits),
            known,
            R.string.widget_no_limits,
            stale = "Last known",
            waiting = R.string.widget_unavailable,
        )
    views.setOnClickPendingIntent(R.id.widget_header, open(known.asks))
    if (known.asks) {
        views.setTextViewText(R.id.widget_when, "")
        views.setTextViewText(R.id.widget_empty, context.getString(R.string.widget_choose_limits))
        views.setOnClickPendingIntent(R.id.widget_empty, open(true))
    }
    val rows = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
    for ((index, limit) in known.items.withIndex()) {
        val row = RemoteViews(context.packageName, R.layout.widget_limit)
        row.show(limit, this)
        row.setTextViewText(
            R.id.widget_detail,
            limit.resetsAt?.let { resetWords(it, now, ::stamp) } ?: "",
        )
        row.color(R.id.widget_detail, "setTextColor", ColorTokens.textMuted)
        rows.addItem(index.toLong(), row)
    }
    views.setRemoteAdapter(R.id.widget_list, rows.build())
    return views
}
