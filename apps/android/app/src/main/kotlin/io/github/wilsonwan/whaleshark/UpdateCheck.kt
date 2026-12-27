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
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Date
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Where the project publishes its releases; the desktop app reads the same place. */
internal const val RELEASES = "https://github.com/wilsonwan/whaleshark/releases"
internal const val RELEASE_TAGS = "$RELEASES/tag/v"

private val plain = Regex("(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})")

/** A published version: three parts of at most three digits, without a suffix, not 0.0.0. */
internal fun release(value: String) = value != "0.0.0" && plain.matches(value)

private fun parts(value: String) = value.split('.').map(String::toInt)

internal fun newerRelease(version: String, running: String): Boolean {
    if (!release(version) || !release(running)) return false
    val (a, b) = parts(version) to parts(running)
    for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
    return false
}

internal open class Unreadable : IOException("The release page could not be read.")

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

internal const val NIGHTLY_FEED = "$RELEASES/download/nightly-feed/nightly.json"

/** The version that a `nightly.json` names, or null when it names no nightly. */
internal fun nightlyFrom(bytes: ByteArray): String? {
    val feed =
        try {
            Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true))
        } catch (_: CharacterCodingException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    val version = ((feed as? JsonObject)?.get("version") as? JsonPrimitive) ?: return null
    return version.content.takeIf { version.isString && Nightly.parse(it) != null }
}

/**
 * Reads which nightly is the newest from the pointer that GitHub stores, with the limits of a
 * release's `SHA256SUMS`. Gives null when the pointer is missing or names no nightly.
 */
internal class NightlyFeed(
    running: String,
    open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    private val web = ReleaseWeb(running, open)

    suspend fun latest(): String? {
        val feed =
            try {
                within(LIST_TIME) { web.small(NIGHTLY_FEED, SUMS_LIMIT) }
            } catch (_: Missing) {
                return null
            } catch (_: Oversized) {
                return null
            }
        return nightlyFrom(feed)
    }
}

/** Where a build of [running] learns of the newest version of its own channel. */
internal fun latestFeed(running: String): suspend () -> String? =
    when (ReleaseChannel.of(running)) {
        ReleaseChannel.STABLE -> ReleaseFeed(running)::latest
        ReleaseChannel.NIGHTLY -> NightlyFeed(running)::latest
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

/** How often it looks again while it offers a version, which may be old by then. */
internal const val UPDATE_AGAIN = 600_000L

internal class Updates(
    private val context: Context,
    private val scope: CoroutineScope,
    val running: String,
    private val latest: suspend () -> String? = latestFeed(running),
    private val installer: () -> UpdateInstall? = { null },
    private val wall: () -> Long = System::currentTimeMillis,
) {
    var state by mutableStateOf(UpdateState())
        private set

    /** Whether it looks for the newest version before it downloads one. */
    var looking by mutableStateOf(false)
        private set

    val channel = ReleaseChannel.of(running)

    /** Whether this build has a published version to compare with. */
    val published
        get() = channel.publishes(running)

    /** Null until it is loaded, and in a build that can only open the release page. */
    var install by mutableStateOf<UpdateInstall?>(null)
        private set

    private var loaded = false
    private val loading = Mutex()
    private val io = Dispatchers.IO.limitedParallelism(1)

    private fun store() = context.getSharedPreferences("updates", Context.MODE_PRIVATE)

    /** The newer version to tell the person about, unless they put it off. */
    val offer: String?
        get() {
            val version = state.version ?: return null
            if (!channel.newer(version, running)) return null
            val dismissed = state.dismissed
            return version.takeIf { dismissed == null || channel.newer(it, dismissed) }
        }

    private suspend fun load() = loading.withLock {
        if (loaded) return@withLock
        val prefs = withContext(io) { store() }
        val known = prefs.getString(VERSION, null)?.takeIf { channel.newer(it, running) }
        state =
            state.copy(
                automatic = prefs.getBoolean(AUTOMATIC, true),
                version = known,
                dismissed = prefs.getString(DISMISSED, null)?.takeIf(channel::publishes),
                result = known?.let { UpdateResult.AVAILABLE },
            )
        install = withContext(io) { installer() }?.also { it.recover(known != null) }
        loaded = true
    }

    /**
     * Comes each time the app is opened. Reads what was stored, goes on with an update that waited
     * for Android's settings, and looks for a newer version if a day has passed, or sooner while it
     * offers one.
     */
    suspend fun start() {
        load()
        install?.returned { channel.newer(it, running) }
        if (install?.active == true) return
        if (!state.automatic) return
        val now = wall()
        val started = withContext(io) { store().getLong(STARTED, 0) }
        val every = if (offer == null) UPDATE_EVERY else UPDATE_AGAIN
        if (started in (now - every + 1)..now) return
        withContext(io) { store().edit { putLong(STARTED, now) } }
        check()
    }

    /** Checks in the app's own scope, so that leaving the page does not cut the check short. */
    fun checkNow() {
        scope.launch { check() }
    }

    suspend fun check() {
        if (state.checking || install?.active == true || !published) return
        state = state.copy(checking = true)
        val found =
            try {
                withContext(Dispatchers.IO) { runCatching { latest() } }
            } finally {
                state = state.copy(checking = false)
            }
        val version = found.getOrNull()
        val available = version != null && channel.newer(version, running)
        val offered =
            if (found.isFailure || install?.active == true) state.version
            else version?.takeIf { available }
        if (offered != state.version) install?.cancel()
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
                version = offered,
            )
        if (found.isSuccess) save { putString(VERSION, state.version) }
    }

    /** Installs the newest version there is now, or the known one when it cannot be looked up. */
    fun download() {
        if (looking || install?.active == true || state.version == null) return
        looking = true
        scope.launch {
            try {
                if (state.checking) snapshotFlow { state.checking }.first { !it } else check()
                state.version?.takeIf { channel.newer(it, running) }?.let { install?.start(it) }
            } finally {
                looking = false
            }
        }
    }

    fun later() {
        install?.cancel()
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
                "Asks the project's releases on GitHub once a day. GitHub sees this phone's address and the app's version.",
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
            state.result == UpdateResult.CURRENT -> "This is the newest version.$checked"
            state.result == UpdateResult.OFFLINE -> "Could not check: no connection.$checked"
            state.result == UpdateResult.UNREADABLE ->
                "Could not check: the release could not be read.$checked"
            !updates.published -> "This build has no release to compare with."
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
    Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
        val enabled = !state.checking && updates.install?.active != true && updates.published
        Action("Check now", "update-check", enabled = enabled) { updates.checkNow() }
    }
    UpdateOffer(updates)
}
