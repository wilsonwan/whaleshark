package io.github.wilsonwan.whaleshark

import android.graphics.BitmapFactory
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ProjectIconImage
import io.github.wilsonwan.whaleshark.protocol.projectIconTypes
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** The icons of the projects on one connection. A project's icon is asked for while it is shown. */
@Stable
internal class ProjectIcons(private val machine: MachineSessions) {
    private class Held(val version: String, val image: ImageBitmap)

    private class Asked(val connection: Connected, val at: TimeMark)

    private val images = mutableStateMapOf<String, Held>()
    private val asked = mutableMapOf<String, Asked>()
    private val loading = mutableSetOf<String>()
    private val shown = mutableMapOf<String, Int>()
    private val gate = Semaphore(MAX_ASKING)

    fun image(project: String): ImageBitmap? = images[project]?.image

    /** Keeps [project] among those shown until the returned call. */
    fun show(project: String): () -> Unit {
        shown[project] = (shown[project] ?: 0) + 1
        return {
            val left = (shown[project] ?: 1) - 1
            if (left == 0) shown.remove(project) else shown[project] = left
            trim()
        }
    }

    /** Asks for the icon when the connection changed since the last answer, or it is [age] old. */
    fun refresh(project: String, age: Duration = REFRESH_AFTER) {
        val connection = machine.connection ?: return
        if (FEATURE !in connection.features || project in loading) return
        val last = asked[project]
        if (last != null && last.connection === connection && last.at.elapsedNow() < age) return
        asked[project] = Asked(connection, machine.clock.markNow())
        loading += project
        machine.scope.launch {
            try {
                val held = images[project]
                val result = gate.withPermit {
                    machine.actions.projectIcon(connection, project, held?.version)
                }
                if (machine.connection === connection && result is SessionResult.Success)
                    take(project, held, result.value)
            } finally {
                loading -= project
            }
        }
    }

    /** Asks again for the icon of a project that got another one. */
    fun changed(project: String) {
        if (project in asked) refresh(project, Duration.ZERO)
    }

    private suspend fun take(project: String, held: Held?, icon: ProjectIconImage?) {
        if (icon != null && icon.version == held?.version) return
        val data = icon?.data?.takeIf { icon.type in projectIconTypes }
        val image = data?.let { withContext(machine.worker) { decodeIcon(it) } }
        if (icon == null || image == null) images.remove(project)
        else images[project] = Held(icon.version, image)
        trim()
    }

    private fun trim() {
        val hidden = images.keys.filter { it !in shown }
        hidden.take(maxOf(0, images.size - MAX_HELD)).forEach(images::remove)
    }

    private companion object {
        const val FEATURE = "project-icons"
        const val MAX_ASKING = 4
        const val MAX_HELD = 100
        val REFRESH_AFTER = 5.minutes
    }
}

/** The longest side an icon is decoded to: enough for a 48dp tile on the densest screens. */
private const val ICON_PIXELS = 192

internal fun decodeIcon(bytes: ByteArray): ImageBitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val side = maxOf(bounds.outWidth, bounds.outHeight)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    while (side / (sample * 2) >= ICON_PIXELS) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
}

/** The project's own icon from [sessions] where it has one, otherwise its lettered tile. */
@Composable
internal fun ProjectMark(
    sessions: MachineSessions?,
    project: String?,
    name: String,
    modifier: Modifier = Modifier,
    size: Dp = 34.dp,
) {
    val icons = sessions?.icons
    if (icons != null && project != null) {
        val connection by sessions.link.state.collectAsState()
        DisposableEffect(icons, project) { onDispose(icons.show(project)) }
        LifecycleResumeEffect(icons, project, connection) {
            icons.refresh(project)
            onPauseOrDispose {}
        }
    }
    ProjectIcon(name, modifier, size, project?.let { icons?.image(it) })
}
