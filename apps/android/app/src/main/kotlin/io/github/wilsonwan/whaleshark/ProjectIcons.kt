package io.github.wilsonwan.whaleshark

import android.graphics.BitmapFactory
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FOLDER_CUSTOM_ICONS
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.protocol.projectIconTypes
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

internal data class FolderIconChoice(val path: String? = null, val mark: FolderMark? = null) {
    val automatic
        get() = path == null && mark == null
}

internal val EntityData.Project.effectiveIcon
    get() = if (iconChoice.automatic) FolderIconChoice(repositoryDefaults?.icon) else iconChoice

internal val EntityData.Project.iconChoice
    get() = FolderIconChoice(icon, folderMark)

/** The icons of the projects on one connection. A project's icon is asked for while it is shown. */
@Stable
internal class ProjectIcons(private val machine: MachineSessions) {
    private class Held(val version: String?, val image: ImageBitmap)

    private class Found(val version: String?, val data: ByteArray?)

    private class Asked(val connection: Connected, val at: TimeMark, var loading: Boolean = true)

    private var choices by mutableStateOf(emptyMap<String, FolderIconChoice>())
    private val images = mutableStateMapOf<String, Held>()
    private val asked = mutableMapOf<String, Asked>()
    private val shown = mutableMapOf<String, Int>()
    private val gate = Semaphore(MAX_ASKING)

    fun image(project: String): ImageBitmap? = images[project]?.image

    fun mark(project: String): FolderMark? = choices[project]?.mark

    fun pictures(project: String, choice: FolderIconChoice) = flow {
        val hide = show(project)
        try {
            val connections = machine.link.state.onEach { refresh(project) }
            val pictures = snapshotFlow { image(project).takeIf { choices[project] == choice } }
            emitAll(connections.combine(pictures) { _, picture -> picture })
        } finally {
            hide()
        }
    }

    fun observe(snapshot: DirectorySnapshot) {
        val previous = choices
        val now = buildMap {
            for (entity in snapshot.entities.values) {
                val project = entity.data as? EntityData.Project ?: continue
                put(entity.id, project.effectiveIcon)
            }
        }
        if (previous == now) return
        choices = now
        for (id in previous.keys + now.keys) {
            if (previous[id] == now[id]) continue
            asked.remove(id)
            images.remove(id)
            if (id in shown && id in now) refresh(id)
        }
    }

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
        val choice = choices[project] ?: return
        if (FEATURE !in connection.features || choice.path == LETTER_ICON || choice.mark != null)
            return
        val last = asked[project]
        if (
            last != null &&
                last.connection === connection &&
                (last.loading || last.at.elapsedNow() < age)
        )
            return
        val request = Asked(connection, machine.clock.markNow())
        asked[project] = request
        fun current() = asked[project] === request && machine.connection === connection
        machine.scope.launch {
            try {
                val found =
                    gate.withPermit {
                        if (!current()) return@launch
                        find(connection, project, choice.path, images[project]?.version)
                    } ?: return@launch
                if (!current()) return@launch
                val image = found.data?.let { withContext(machine.worker) { decodeIcon(it) } }
                if (!current()) return@launch
                if (image == null) images.remove(project)
                else images[project] = Held(found.version, image)
                trim()
            } finally {
                request.loading = false
            }
        }
    }

    private suspend fun find(
        connection: Connected,
        project: String,
        path: String?,
        version: String?,
    ): Found? {
        // Older servers can answer projects.icon with another picture when the chosen file is gone.
        if (
            path != null &&
                FOLDER_CUSTOM_ICONS !in connection.features &&
                PROJECT_CHOICES in connection.features
        ) {
            val offered = machine.actions.iconChoices(connection, project)
            if (offered !is SessionResult.Success) return null
            val picture = offered.value.find { it.path == path && it.type in projectIconTypes }
            return Found(null, picture?.data)
        }
        val result = machine.actions.projectIcon(connection, project, version)
        if (result !is SessionResult.Success) return null
        val icon = result.value
        if (icon != null && icon.version == version) return null
        return Found(icon?.version, icon?.data?.takeIf { icon.type in projectIconTypes })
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
    ProjectIcon(
        name,
        modifier,
        size,
        project?.let { icons?.image(it) },
        project?.let { icons?.mark(it) },
    )
}
