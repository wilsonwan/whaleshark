package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.text.format.DateFormat
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import androidx.core.net.toUri
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Date
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Where the project publishes its releases; the desktop app reads the same place. */
internal const val RELEASES = "https://github.com/wilsonwan/whaleshark/releases"
internal const val RELEASE_TAGS = "$RELEASES/tag/v"

private val plain = Regex("(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})")

/** A published version: three parts of at most three digits, without a suffix, not 0.0.0. */
internal fun release(value: String) = value != "0.0.0" && plain.matches(value)

private fun parts(value: String) = value.split('.').map(String::toInt)

internal fun newer(version: String, running: String): Boolean {
    if (!release(version) || !release(running)) return false
    val (a, b) = parts(version) to parts(running)
    for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
    return false
}

internal class Unreadable : IOException("The release page could not be read.")

/** The version the latest release redirect names, from its status and Location headers. */
internal fun latestFrom(status: Int, locations: List<String>): String {
    if (status !in setOf(301, 302, 303, 307, 308) || locations.size != 1) throw Unreadable()
    val target = locations.single()
    if (target.length > 256 || !target.startsWith(RELEASE_TAGS)) throw Unreadable()
    return target.removePrefix(RELEASE_TAGS).takeIf(::release) ?: throw Unreadable()
}

/** Reads which version is the latest release, without following the redirect. */
internal class ReleaseFeed(
    private val running: String,
    private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    fun latest(): String {
        val connection = open(URL("$RELEASES/latest"))
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = TIMEOUT
            connection.readTimeout = TIMEOUT
            connection.useCaches = false
            connection.setRequestProperty("User-Agent", "Whaleshark/$running")
            val status = connection.responseCode
            val locations =
                connection.headerFields.entries
                    .filter { it.key.equals("Location", ignoreCase = true) }
                    .flatMap { it.value }
            return latestFrom(status, locations)
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        /** The desktop app waits as long for the release page. */
        const val TIMEOUT = 30_000
    }
}

internal enum class UpdateResult {
    CURRENT,
    AVAILABLE,
    OFFLINE,
    UNREADABLE,
}

internal data class UpdateState(
    val automatic: Boolean = true,
    val checking: Boolean = false,
    val checked: Long? = null,
    val result: UpdateResult? = null,
    val version: String? = null,
    val dismissed: String? = null,
)

/** How often the app looks for a newer version by itself, as the desktop app does. */
internal const val UPDATE_EVERY = 86_400_000L

internal class Updates(
    private val context: Context,
    private val scope: CoroutineScope,
    val running: String,
    private val latest: () -> String = ReleaseFeed(running)::latest,
    private val wall: () -> Long = System::currentTimeMillis,
) {
    var state by mutableStateOf(UpdateState())
        private set

    private var loaded = false
    private val io = Dispatchers.IO.limitedParallelism(1)

    private fun store() = context.getSharedPreferences("updates", Context.MODE_PRIVATE)

    /** The newer version to tell the person about, unless they put it off. */
    val offer: String?
        get() {
            val version = state.version ?: return null
            if (!newer(version, running)) return null
            val dismissed = state.dismissed
            return version.takeIf { dismissed == null || newer(it, dismissed) }
        }

    /** Reads what was stored, then looks for a newer version if a day has passed. */
    suspend fun start() {
        if (!loaded) {
            val prefs = withContext(io) { store() }
            val known = prefs.getString(VERSION, null)?.takeIf { newer(it, running) }
            state =
                state.copy(
                    automatic = prefs.getBoolean(AUTOMATIC, true),
                    version = known,
                    dismissed = prefs.getString(DISMISSED, null)?.takeIf(::release),
                    result = known?.let { UpdateResult.AVAILABLE },
                )
            loaded = true
        }
        if (!state.automatic) return
        val now = wall()
        val started = withContext(io) { store().getLong(STARTED, 0) }
        if (started in (now - UPDATE_EVERY + 1)..now) return
        withContext(io) { store().edit { putLong(STARTED, now) } }
        check()
    }

    /** Checks in the app's own scope, so that leaving the page does not cut the check short. */
    fun checkNow() {
        scope.launch { check() }
    }

    suspend fun check() {
        if (state.checking || !release(running)) return
        state = state.copy(checking = true)
        val found =
            try {
                withContext(Dispatchers.IO) { runCatching { latest() } }
            } finally {
                state = state.copy(checking = false)
            }
        val version = found.getOrNull()
        val available = version != null && newer(version, running)
        state =
            state.copy(
                checking = false,
                checked = wall(),
                result =
                    when {
                        found.exceptionOrNull() is Unreadable -> UpdateResult.UNREADABLE
                        found.isFailure -> UpdateResult.OFFLINE
                        available -> UpdateResult.AVAILABLE
                        else -> UpdateResult.CURRENT
                    },
                version = if (found.isFailure) state.version else version?.takeIf { available },
            )
        if (found.isSuccess) save { putString(VERSION, state.version) }
    }

    fun later() {
        val version = offer ?: return
        state = state.copy(dismissed = version)
        save { putString(DISMISSED, version) }
    }

    fun automatic(on: Boolean) {
        state = state.copy(automatic = on)
        save { putBoolean(AUTOMATIC, on) }
        if (on) scope.launch { start() }
    }

    private fun save(change: SharedPreferences.Editor.() -> Unit) {
        scope.launch(io) { store().edit(commit = true, action = change) }
    }

    private companion object {
        const val AUTOMATIC = "automatic"
        const val STARTED = "started"
        const val VERSION = "version"
        const val DISMISSED = "dismissed"
    }
}

internal fun Context.openRelease(version: String) {
    try {
        startActivity(Intent(Intent.ACTION_VIEW, (RELEASE_TAGS + version).toUri()))
    } catch (_: ActivityNotFoundException) {
        return
    }
}

/** The update check on the About page. */
@Composable
internal fun UpdateSection() {
    val app = LocalContext.current.applicationContext as? WhalesharkApp ?: return
    UpdateSection(app.updates)
}

/** Says on the list that a newer version is out. */
@Composable
internal fun UpdateLine(updates: Updates) {
    val version = updates.offer ?: return
    val context = LocalContext.current
    SlimLine(
        "Version $version is available.",
        "Release page",
        "update-open",
        LineIcons.circleArrowUp,
        dismiss = updates::later,
        dismissTag = "update-later",
    ) {
        context.openRelease(version)
    }
}

@Composable
internal fun UpdateSection(updates: Updates) {
    val context = LocalContext.current
    val state = updates.state
    val time = remember { DateFormat.getTimeFormat(context) }
    Row(
        Modifier.fillMaxWidth()
            .toggleable(state.automatic, role = Role.Switch, onValueChange = updates::automatic)
            .testTag("update-automatic")
            .heightIn(min = 56.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Check for updates", style = MaterialTheme.typography.bodyLarge)
            Text(
                "Once a day. The app opens the release page and installs nothing.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Switch(state.automatic, null)
    }
    val checked = state.checked?.let { " Checked " + time.format(Date(it)) + "." } ?: ""
    val words =
        when {
            state.checking -> "Checking for updates."
            state.result == UpdateResult.AVAILABLE && state.version != null ->
                "Version ${state.version} is available."
            state.result == UpdateResult.CURRENT -> "This is the newest version.$checked"
            state.result == UpdateResult.OFFLINE -> "Could not check: no connection.$checked"
            state.result == UpdateResult.UNREADABLE ->
                "Could not check: the release could not be read.$checked"
            !release(updates.running) -> "This build has no release to compare with."
            else -> null
        }
    words?.let {
        Text(
            it,
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("update-status"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        Action("Check now", "update-check", enabled = !state.checking && release(updates.running)) {
            updates.checkNow()
        }
        state.version
            ?.takeIf { newer(it, updates.running) }
            ?.let { version ->
                Action("Release page", "update-release", look = Look.FILLED) {
                    context.openRelease(version)
                }
            }
    }
}
