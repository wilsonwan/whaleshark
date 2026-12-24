package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Icon
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

internal const val NEW_SESSION = "io.github.wilsonwan.whaleshark.NEW_SESSION"

/** As [NEW_SESSION], and the message box starts to take dictated text. */
internal const val SPEAK_SESSION = "io.github.wilsonwan.whaleshark.SPEAK_SESSION"

internal data class RecentSession(
    val machine: String,
    val id: String,
    val title: String,
    val project: String,
) {
    /** The session with its title left out, for when app lock hides titles. */
    fun masked() = copy(title = project)
}

/** The newest sessions that are neither archived nor a subagent's, newest first. */
internal fun recentSessions(
    all: List<Pair<String, DirectorySnapshot>>,
    count: Int,
): List<RecentSession> =
    all.flatMap { (machine, directory) ->
            directory
                .sessions()
                .filter { it.session.archivedAt == null && it.session.parent == null }
                .map {
                    it.session.lastActivity to RecentSession(machine, it.id, it.title, it.project)
                }
        }
        .sortedByDescending { it.first }
        .take(count)
        .map { it.second }

/** The directory, or the last list the phone kept while the server sent none. */
private fun MachineSessions.listed(): Flow<DirectorySnapshot> {
    val kept = last?.snapshot ?: return link.directory.snapshot
    return combine(link.directory.snapshot, kept) { directory, last ->
        if (directory.cursor == null && last != null) last else directory
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
private fun StateFlow<List<Machine>?>.directories(): Flow<List<Pair<String, DirectorySnapshot>>> =
    filterNotNull().flatMapLatest { machines ->
        val linked = machines.mapNotNull { machine ->
            machine.sessions?.listed()?.map { machine.entry.id to it }
        }
        if (linked.isEmpty()) flowOf(emptyList()) else combine(linked) { it.toList() }
    }

/** Keeps New session and the newest sessions on the app's launcher icon. */
internal class Shortcuts(private val context: Context) {
    private val manager = context.getSystemService(ShortcutManager::class.java)

    private val room
        get() = (manager?.maxShortcutCountPerActivity ?: 0).coerceAtMost(MOST)

    @OptIn(FlowPreview::class)
    fun follow(
        scope: CoroutineScope,
        machines: StateFlow<List<Machine>?>,
        lock: StateFlow<LockSettings?>,
    ) {
        scope.launch {
            machines
                .directories()
                .combine(lock.filterNotNull()) { all, settings ->
                    recentSessions(all, room - 1).map { if (settings.enabled) it.masked() else it }
                }
                .distinctUntilChanged()
                .debounce(2.seconds)
                .flowOn(Dispatchers.Default)
                .collect(::publish)
        }
    }

    fun publish(recent: List<RecentSession>) {
        val manager = manager ?: return
        if (room < 1) return
        try {
            manager.dynamicShortcuts = shortcuts(recent.take(room - 1))
        } catch (_: IllegalStateException) {
            return
        } catch (_: IllegalArgumentException) {
            return
        }
    }

    private fun shortcuts(recent: List<RecentSession>): List<ShortcutInfo> {
        val start =
            ShortcutInfo.Builder(context, NEW_ID)
                .setShortLabel(START_LABEL)
                .setIcon(Icon.createWithResource(context, R.drawable.shortcut_new))
                .setIntent(Intent(NEW_SESSION).setClass(context, TapActivity::class.java))
                .setRank(0)
                .build()
        val sessions = recent.mapIndexed { index, session ->
            val target = NoticeDestination(session.machine, session.id)
            ShortcutInfo.Builder(context, "session:${target.tag}")
                .setShortLabel(noticeText(session.title, SHORT_LABEL))
                .setLongLabel(noticeText("${session.title} · ${session.project}", LONG_LABEL))
                .setIcon(Icon.createWithAdaptiveBitmap(tile(session.project)))
                .setIntent(
                    Intent(Intent.ACTION_VIEW)
                        .setClassName(context, TAP)
                        .putExtra("machine", session.machine)
                        .putExtra("session", session.id)
                )
                .setRank(index + 1)
                .build()
        }
        return listOf(start) + sessions
    }

    /** The project's letter tile, as the lists show it, filling an adaptive launcher icon. */
    private fun tile(project: String): Bitmap {
        val size = (ICON_DP * context.resources.displayMetrics.density).toInt()
        val bitmap = createBitmap(size, size)
        val canvas = Canvas(bitmap)
        canvas.drawColor(ColorTokens.bgFillStrong.light.toArgb())
        val paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = ColorTokens.textMuted.light.toArgb()
                textSize = size * LETTER_SIZE
                typeface = Typeface.create(Typeface.DEFAULT, 600, false)
                textAlign = Paint.Align.CENTER
            }
        val baseline = size / 2f - (paint.descent() + paint.ascent()) / 2
        canvas.drawText(tileLetter(project), size / 2f, baseline, paint)
        return bitmap
    }

    private companion object {
        const val NEW_ID = "new-session"
        const val START_LABEL = "New session"
        const val MOST = 4
        const val SHORT_LABEL = 25
        const val LONG_LABEL = 60

        /** Adaptive icons are 108 dp, with the middle 72 dp always shown. */
        const val ICON_DP = 108
        const val LETTER_SIZE = 0.3f
    }
}
