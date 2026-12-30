package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens

private val WidgetSession.dot
    get() =
        when {
            away -> ColorTokens.textMuted
            needsYou -> ColorTokens.statusApprBadgeFg
            state == SessionState.WORKING -> ColorTokens.statusWorking
            state == SessionState.ERROR -> ColorTokens.statusError
            unread -> ColorTokens.statusWorking
            else -> ColorTokens.textMuted
        }

internal fun WidgetSession.row(drawing: WidgetDrawing) =
    with(drawing) {
        RemoteViews(context.packageName, R.layout.widget_session).apply {
            val name = noticeText(title)
            val detail = if (away) "Not up to date" else noticeText(line ?: status, MOST_DETAIL)
            tint(R.id.widget_dot, "setBackgroundTintList", dot)
            setTextViewText(R.id.widget_name, name)
            color(R.id.widget_name, "setTextColor", ColorTokens.textPrimary)
            setTextViewText(R.id.widget_detail, detail)
            color(
                R.id.widget_detail,
                "setTextColor",
                if (needsYou) ColorTokens.statusApprBadgeFg else ColorTokens.textMuted,
            )
            setContentDescription(
                R.id.widget_row,
                listOfNotNull(name, status.takeUnless { away }, detail)
                    .distinct()
                    .joinToString(", "),
            )
            setOnClickFillInIntent(R.id.widget_row, target.into(Intent()))
        }
    }

/** The sessions widget [id]: how many need the person, the two ways to start, and the rows. */
internal fun WidgetDrawing.sessions(
    id: Int,
    known: Known<WidgetSession>,
    choice: WidgetChoice,
): RemoteViews {
    val selected = known.computers - choice.withoutComputers
    val snapshot =
        when {
            known.computers.isEmpty() -> known
            selected.isEmpty() -> Known<WidgetSession>()
            known.live && selected.values.any { it.live } -> known
            else ->
                Known(
                    known.items
                        .filter { it.target.machine in selected }
                        .map { it.copy(away = false) },
                    selected.values.map { it.at }.filter { it > 0 }.minOrNull() ?: 0L,
                )
        }
    val shown = choice.shown(snapshot.items, now)
    val asking = shown.asking.size
    val views =
        frame(
            R.layout.widget_sessions,
            if (asking == 0) context.getString(R.string.app_name)
            else if (asking == 1) "1 needs you" else "$asking need you",
            snapshot,
            if (!snapshot.live && selected.isNotEmpty()) null
            else if (WidgetRows.RUNNING in choice.rows) R.string.widget_nothing_running
            else R.string.widget_no_sessions,
            waiting =
                if (known.computers.isNotEmpty() && selected.isEmpty()) R.string.widget_no_computers
                else R.string.widget_waiting,
        )
    if (asking > 0) views.color(R.id.widget_title, "setTextColor", ColorTokens.statusApprBadgeFg)
    val open = Intent().setClassName(context, TAP)
    val first = shown.asking.firstOrNull()
    views.setOnClickPendingIntent(
        R.id.widget_header,
        activity(first?.target?.into(open) ?: open, FIRST_NEXT_CODE + id),
    )
    views.setContentDescription(
        R.id.widget_header,
        when (asking) {
            0 -> "Open Whaleshark"
            1 -> "1 session needs you. Open it"
            else -> "$asking sessions need you. Open the next one"
        },
    )
    for ((button, action, code) in
        listOf(
            Triple(R.id.widget_talk, SPEAK_SESSION, CODE_TALK),
            Triple(R.id.widget_new, NEW_SESSION, CODE_NEW),
        )) {
        if (
            button == R.id.widget_talk &&
                (context.applicationContext as? WhalesharkApp)?.phone?.dictationEnabled == false
        ) {
            views.setViewVisibility(button, View.GONE)
            continue
        }
        views.setViewVisibility(button, View.VISIBLE)
        views.color(button, "setColorFilter", ColorTokens.textPrimary)
        views.setOnClickPendingIntent(
            button,
            activity(Intent(action).setClass(context, TapActivity::class.java), code),
        )
    }
    views.setPendingIntentTemplate(
        R.id.widget_list,
        activity(Intent().setClassName(context, TAP), CODE_ROW, mutable = true),
    )
    val rows = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
    for ((index, session) in shown.rows.withIndex()) rows.addItem(
        index.toLong(),
        session.row(this),
    )
    views.setRemoteAdapter(R.id.widget_list, rows.build())
    return views
}

private const val MOST_DETAIL = 160
private const val CODE_ROW = 11
private const val CODE_NEW = 13
private const val CODE_TALK = 14

/** The number at the top of each placed widget opens another session, so each has a code. */
private const val FIRST_NEXT_CODE = 1000
