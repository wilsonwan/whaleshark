package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Icon
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.VectorPath
import androidx.compose.ui.graphics.vector.toPath
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.folderMarkColors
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
    val folder: String? = null,
    val choice: FolderIconChoice = FolderIconChoice(),
    val picture: ImageBitmap? = null,
) {
    /** The session with its title left out, for when app lock hides titles. */
    fun masked() = copy(title = project)

    fun withPicture(machines: List<Machine>): Flow<RecentSession> {
        val icons = machines.find { it.entry.id == machine }?.sessions?.icons
        if (icons == null || folder == null || choice.path == LETTER_ICON || choice.mark != null)
            return flowOf(this)
        return icons.pictures(folder, choice).flowOn(Dispatchers.Main.immediate).map {
            copy(picture = it)
        }
    }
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
                    val data = directory.project(it.session.project)
                    it.session.lastActivity to
                        RecentSession(
                            machine,
                            it.id,
                            it.title,
                            it.project,
                            it.session.project.takeIf { data != null },
                            data?.effectiveIcon ?: FolderIconChoice(),
                        )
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
private fun StateFlow<List<Machine>?>.recent(count: Int): Flow<List<RecentSession>> =
    filterNotNull().flatMapLatest { machines ->
        val linked = machines.mapNotNull { machine ->
            machine.sessions?.listed()?.map { machine.entry.id to it }
        }
        if (linked.isEmpty() || count <= 0) flowOf(emptyList())
        else
            combine(linked) { recentSessions(it.toList(), count) }
                .distinctUntilChanged()
                .flatMapLatest { recent ->
                    if (recent.isEmpty()) flowOf(emptyList())
                    else combine(recent.map { it.withPicture(machines) }) { it.toList() }
                }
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
                .recent(room - 1)
                .combine(lock.filterNotNull()) { recent, settings ->
                    recent.map { if (settings.enabled) it.masked() else it }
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
                .setIcon(Icon.createWithAdaptiveBitmap(tile(session)))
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

    private fun tile(session: RecentSession): Bitmap {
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
        val mark = session.choice.mark
        if (mark == null && session.picture != null) {
            val picture = session.picture.asAndroidBitmap()
            val scale = size * 0.56f / maxOf(picture.width, picture.height)
            val x = (size - scale * picture.width) / 2
            val y = (size - scale * picture.height) / 2
            paint.isFilterBitmap = true
            canvas.drawBitmap(picture, null, RectF(x, y, size - x, size - y), paint)
            return bitmap
        }
        if (mark is FolderMark.Symbol) {
            val symbol = folderPictures[mark.name]
            val color = folderMarkColors.getOrNull(mark.color)
            if (symbol != null && color != null) {
                val scale = size * 0.5f / 24f
                canvas.translate(size * 0.25f, size * 0.25f)
                canvas.scale(scale, scale)
                paint.color = color.light.toInt()
                paint.style = Paint.Style.STROKE
                paint.strokeCap = Paint.Cap.ROUND
                paint.strokeJoin = Paint.Join.ROUND
                for (path in symbol.image.root.filterIsInstance<VectorPath>()) {
                    paint.strokeWidth = path.strokeLineWidth
                    canvas.drawPath(path.pathData.toPath().asAndroidPath(), paint)
                }
                return bitmap
            }
        }
        val text =
            when (mark) {
                is FolderMark.Emoji -> mark.value
                is FolderMark.Initials -> {
                    folderMarkColors.getOrNull(mark.color)?.let {
                        paint.color = it.light.toInt()
                        canvas.drawColor(Color(paint.color).copy(alpha = 0.14f).toArgb())
                    }
                    mark.value
                }
                else -> tileLetter(session.project)
            }
        canvas.drawText(text, size / 2f, baseline, paint)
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
