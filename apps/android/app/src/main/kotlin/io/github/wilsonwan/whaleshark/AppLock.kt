package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.SystemClock
import android.view.ViewTreeObserver
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class LockAfter(val ms: Long, val label: String) {
    IMMEDIATELY(0, "Immediately"),
    MINUTE(60_000, "After 1 minute"),
    FIVE_MINUTES(300_000, "After 5 minutes"),
    FIFTEEN_MINUTES(900_000, "After 15 minutes"),
    HOUR(3_600_000, "After 1 hour"),
}

internal data class LockSettings(
    val enabled: Boolean = false,
    val after: LockAfter = LockAfter.IMMEDIATELY,
)

/**
 * Whether coming back needs an unlock. [left] is when the person went home or the screen went off;
 * [stopped] is when the app was last out of sight for any reason, such as a file picker, which
 * counts only once it lasts longer than [PICKER_GRACE].
 */
internal fun lockDue(settings: LockSettings, left: Long?, stopped: Long?, now: Long): Boolean {
    if (!settings.enabled) return false
    if (left != null && now - left >= settings.after.ms) return true
    return stopped != null && now - stopped >= maxOf(settings.after.ms, PICKER_GRACE)
}

/** Time out of sight in another app the app opened, such as the camera, before it locks. */
internal const val PICKER_GRACE = 300_000L

private const val ENABLED = "enabled"
private const val AFTER = "after"

private fun SharedPreferences.lockSettings() =
    LockSettings(
        getBoolean(ENABLED, false),
        LockAfter.entries.find { it.name == getString(AFTER, null) } ?: LockAfter.IMMEDIATELY,
    )

/** The stored setting, read where the app's state is not at hand. It reads a file. */
internal fun storedLock(context: Context) =
    context.getSharedPreferences("lock", Context.MODE_PRIVATE).lockSettings()

internal class AppLock(
    private val context: Context,
    private val scope: CoroutineScope,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val changed: (LockSettings) -> Unit = {},
) {
    private val _settings = MutableStateFlow<LockSettings?>(null)

    /** Null until read from storage. */
    val settings: StateFlow<LockSettings?> = _settings

    /** Whether titles and message text stay out of notices, widgets and shortcuts. */
    val hidesText
        get() = _settings.value?.enabled ?: true

    var locked by mutableStateOf(true)
        private set

    /** Asks the person to prove it is them; replaced in tests. */
    var confirm: (Activity, String, (Boolean) -> Unit) -> Unit = { activity, title, done ->
        activity.confirmPerson(title, done)
    }

    /** Why the phone cannot lock the app, or null; replaced in tests. */
    var unavailable: (Context) -> String? = ::lockUnavailable

    val windows = CoveredWindows()

    private var left: Long? = null
    private var stopped: Long? = null

    private fun store() = context.getSharedPreferences("lock", Context.MODE_PRIVATE)

    suspend fun load() {
        val stored = withContext(Dispatchers.IO) { store().lockSettings() }
        if (_settings.value == null) {
            _settings.value = stored
            locked = stored.enabled
            changed(stored)
        }
    }

    private val io = Dispatchers.IO.limitedParallelism(1)

    private fun save(next: LockSettings) {
        _settings.value = next
        changed(next)
        scope.launch(io) {
            val latest = _settings.value ?: return@launch
            store().edit(commit = true) {
                putBoolean(ENABLED, latest.enabled)
                putString(AFTER, latest.after.name)
            }
        }
    }

    fun turn(on: Boolean) {
        val current = _settings.value ?: return
        locked = false
        save(current.copy(enabled = on))
    }

    fun choose(after: LockAfter) {
        val current = _settings.value ?: return
        save(current.copy(after = after))
    }

    fun unlocked() {
        locked = false
        left = null
        stopped = null
    }

    /** The person went home, to recent apps, or turned the screen off. */
    fun leaving() {
        left = left ?: elapsed()
    }

    /**
     * The app is out of sight. Android shows the last picture of a window that is hidden only on
     * the way back, so the windows are hidden here already.
     */
    fun hidden() {
        stopped = stopped ?: elapsed()
        if (_settings.value?.enabled == true) windows.hide()
    }

    fun shown() {
        val current = _settings.value ?: return
        if (lockDue(current, left, stopped, elapsed())) {
            locked = true
            windows.hide()
        }
        if (!locked) windows.show()
        left = null
        stopped = null
    }
}

/** Why the phone cannot lock the app, or null when it can. */
internal fun lockUnavailable(context: Context): String? {
    val manager = context.getSystemService(BiometricManager::class.java)
    val result =
        manager?.canAuthenticate(LOCK_WAYS) ?: BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
    return when (result) {
        BiometricManager.BIOMETRIC_SUCCESS -> null
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ->
            "Set a screen lock on the phone first: a PIN, pattern or password."
        else -> "This phone cannot check who is using it."
    }
}

private const val LOCK_WAYS =
    Authenticators.BIOMETRIC_STRONG or
        Authenticators.BIOMETRIC_WEAK or
        Authenticators.DEVICE_CREDENTIAL

/** Asks for a fingerprint, the face or the phone's PIN; [done] gets whether it worked. */
internal fun Activity.confirmPerson(title: String, done: (Boolean) -> Unit): CancellationSignal {
    val signal = CancellationSignal()
    BiometricPrompt.Builder(this)
        .setTitle(title)
        .setAllowedAuthenticators(LOCK_WAYS)
        .build()
        .authenticate(
            signal,
            mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(
                    result: BiometricPrompt.AuthenticationResult
                ) = done(true)

                override fun onAuthenticationError(code: Int, message: CharSequence) = done(false)
            },
        )
    return signal
}

internal val LocalAppLock = staticCompositionLocalOf<AppLock?> { null }

/**
 * Keeps every other window hidden. One can open meanwhile when the state of the app changes. This
 * window then draws in the same frame and before the new one, which hides that in time.
 */
@Composable
private fun CoverWindows(windows: CoveredWindows) {
    val root = LocalView.current.rootView
    DisposableEffect(root, windows) {
        val beforeDrawing = ViewTreeObserver.OnPreDrawListener {
            windows.hide()
            true
        }
        root.viewTreeObserver.addOnPreDrawListener(beforeDrawing)
        root.requestLayout()
        onDispose {
            root.viewTreeObserver.removeOnPreDrawListener(beforeDrawing)
            windows.show()
        }
    }
    LaunchedEffect(root) {
        val changes = Channel<Unit>(Channel.CONFLATED)
        val watch = Snapshot.registerApplyObserver { _, _ -> changes.trySend(Unit) }
        try {
            for (change in changes) withFrameNanos { root.requestLayout() }
        } finally {
            watch.dispose()
        }
    }
}

/**
 * Shows [content] only once the person has unlocked, while app lock is on. The content stays
 * composed under the lock, so what was open is still open after unlocking.
 */
@Composable
internal fun LockGate(lock: AppLock, content: @Composable () -> Unit) {
    val settings by lock.settings.collectAsState()
    val activity = LocalActivity.current
    val on = settings?.enabled == true
    LaunchedEffect(on) { activity?.setRecentsScreenshotEnabled(!on) }
    val covered = settings == null || (on && lock.locked)
    CompositionLocalProvider(LocalAppLock provides lock) {
        Box(Modifier.fillMaxSize()) {
            if (settings != null)
                Box(Modifier.then(if (covered) Modifier.clearAndSetSemantics {} else Modifier)) {
                    content()
                }
            if (covered) {
                CoverWindows(lock.windows)
                LockScreen(settings == null, activity, lock)
            }
        }
    }
}

@Composable
private fun LockScreen(loading: Boolean, activity: Activity?, lock: AppLock) {
    var asking by remember { mutableStateOf(false) }
    fun unlock() {
        val host = activity ?: return
        if (asking) return
        asking = true
        lock.confirm(host, "Unlock Whaleshark") { ok ->
            asking = false
            if (ok) lock.unlocked()
        }
    }
    LaunchedEffect(loading) { if (!loading) unlock() }
    Surface(Modifier.fillMaxSize().testTag("app-lock")) {
        if (!loading)
            Column(
                Modifier.fillMaxSize().safeDrawingPadding(),
                Arrangement.Center,
                Alignment.CenterHorizontally,
            ) {
                Quiet(LineIcons.lockKeyhole, "Whaleshark is locked")
                Action("Unlock", "unlock", enabled = !asking, look = Look.FILLED) { unlock() }
            }
    }
}

/** The App lock page in Settings. */
@Composable
internal fun AppLockScreen(back: (() -> Unit)?) {
    val lock = LocalAppLock.current ?: return
    val settings = lock.settings.collectAsState().value ?: return
    val activity = LocalActivity.current
    val context = activity ?: return
    var problem by remember { mutableStateOf<String?>(null) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    Page("App lock", back, Modifier.testTag("app-lock-page")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 56.dp)
                    .toggleable(settings.enabled, role = Role.Switch) { on ->
                        problem = null
                        if (!on) lock.turn(false)
                        else {
                            problem = lock.unavailable(context)
                            if (problem == null)
                                lock.confirm(context, "Turn on app lock") { ok ->
                                    if (ok) lock.turn(true)
                                }
                        }
                    }
                    .padding(horizontal = 20.dp, vertical = 8.dp)
                    .testTag("app-lock-switch"),
                Arrangement.spacedBy(16.dp),
                Alignment.CenterVertically,
            ) {
                Text(
                    "Lock Whaleshark",
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.bodyLarge,
                )
                Switch(settings.enabled, null)
            }
            problem?.let {
                Text(
                    it,
                    Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
                        .testTag("app-lock-problem"),
                    color = MaterialTheme.colorScheme.error,
                )
            }
            NavRow(
                "Lock",
                "app-lock-after",
                value = settings.after.label,
                enabled = settings.enabled,
            ) {
                choosing = true
            }
            Text(
                "Asks for your fingerprint, face or the phone's PIN when Whaleshark opens and after time away. While it is on, recent apps show no picture of Whaleshark, and widgets, shortcuts and notifications show no session titles or message text.",
                Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
    if (choosing)
        Sheet("Lock", { choosing = false }) {
            Column(Modifier.padding(vertical = 8.dp)) {
                for (after in LockAfter.entries) Option(
                    after.label,
                    "lock-after-$after",
                    settings.after == after,
                ) {
                    lock.choose(after)
                    choosing = false
                }
            }
        }
}

/** A session with its title left out, for where app lock hides titles. */
internal fun LiveSession.masked() = copy(title = "Session in $project")
