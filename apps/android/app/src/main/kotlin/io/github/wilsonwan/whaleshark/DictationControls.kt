package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.delay

private const val MUTED_MIC = 0.38f

/** After this long in which nothing changes, a forgotten conversation lets the screen turn off. */
private val LONGEST_QUIET = 30.minutes

internal fun Modifier.dictationKeys(owner: Dictated) = onPreviewKeyEvent { event ->
    if (event.type != KeyEventType.KeyDown || owner.conversation != null)
        return@onPreviewKeyEvent false
    val key = event.nativeKeyEvent
    when {
        event.key == Key.Escape && owner.dictating -> {
            if (key.repeatCount == 0) owner.machine.dictation.cancel(owner)
            true
        }
        event.key == Key.D &&
            key.isCtrlPressed &&
            key.isShiftPressed &&
            !key.isAltPressed &&
            !key.isMetaPressed -> {
            val press = owner.input.dictationShortcut ?: return@onPreviewKeyEvent false
            if (key.repeatCount == 0) press()
            true
        }
        event.key == Key.Z &&
            (key.isCtrlPressed || key.isMetaPressed) &&
            !key.isShiftPressed &&
            !key.isAltPressed -> owner.input.undoInsertion()
        else -> false
    }
}

@Composable
internal fun Dictate(
    owner: Dictated,
    connection: Connected?,
    activate: (() -> Unit)? = null,
    focus: FocusRequester? = null,
) {
    val context = LocalContext.current
    val phone = LocalPhoneSettings.current
    val controller = owner.machine.dictation
    if (owner.conversation == null && (!phone.dictationEnabled || !controller.enabled)) return
    val keyboard = LocalSoftwareKeyboardController.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val power =
        remember(context) { checkNotNull(context.getSystemService(PowerManager::class.java)) }
    val attempt = controller.current(owner)
    val access = key(owner) { rememberMicrophoneAccess() }
    val activity = LocalActivity.current as? MainActivity
    val depth = LocalSheetDepth.current
    fun covered() =
        (activity?.covers ?: 0) > depth || owner.machine.visuals?.full?.reviewed == false
    fun visible() =
        !covered() &&
            lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) &&
            power.isInteractive
    if (!covered())
        DisposableEffect(owner, lifecycle) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP) controller.leave(owner)
            }
            val receiver =
                object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        if (intent.action == Intent.ACTION_SCREEN_OFF) controller.leave(owner)
                    }
                }
            lifecycle.addObserver(observer)
            context.registerReceiver(
                receiver,
                IntentFilter(Intent.ACTION_SCREEN_OFF),
                Context.RECEIVER_NOT_EXPORTED,
            )
            onDispose {
                controller.leave(owner)
                lifecycle.removeObserver(observer)
                context.unregisterReceiver(receiver)
            }
        }
    if (owner.dictating || owner.conversation != null)
        key(owner.conversation?.phase) { KeepAwake(LONGEST_QUIET) }
    val label = if (owner.dictating) "Finish dictation" else "Dictate"
    val enabled =
        !access.asking &&
            (owner.canDictate || (owner.dictating && !owner.reserved && !owner.sending)) &&
            (!controller.busy || owner.dictating) &&
            attempt?.finishing != true
    fun press() {
        if (owner.conversation == null && (!phone.dictationEnabled || !controller.enabled)) return
        if (access.asking || !visible()) return
        activate?.invoke()
        if (owner.conversation == null && !owner.dictating && focus != null) {
            focus.requestFocus()
            keyboard?.show()
        }
        if (!owner.dictating && !access.given()) return
        controller.dropWish()
        if (owner.conversation == null && phone.dictateOnPhone)
            controller.togglePhone(owner, phone.recognition, ::visible)
        else if (connection != null)
            controller.toggle(
                owner,
                connection,
                owner.machine.microphone ?: AndroidMicrophone(context.applicationContext),
                ::visible,
            )
    }
    WhenReady(owner, conversation = false, ::press)
    val lock = LocalAppLock.current
    val locked = lock != null && lock.locked && lock.hidesText
    LaunchedEffect(access.denied) { if (access.denied) controller.dropWish() }
    val listens = enabled && !access.denied && !locked && !covered()
    val wished = controller.wishes(owner) && listens && owner.place != null
    LaunchedEffect(wished) { if (wished && !owner.dictating) press() }
    val click by rememberUpdatedState { if (enabled) press() }
    DisposableEffect(owner) {
        owner.input.dictationShortcut = { click() }
        onDispose { owner.input.dictationShortcut = null }
    }
    Box(
        Modifier.sizeIn(minWidth = touchTarget, minHeight = touchTarget)
            .testTag("dictate")
            .semantics(mergeDescendants = true) {
                role = Role.Button
                contentDescription = label
                if (!enabled) disabled()
                onClick(if (owner.dictating) "keep the words in the box" else null) {
                    click()
                    enabled
                }
            }
            .pointerInput(owner) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val starting = !owner.dictating
                    click()
                    // Starting can move the button away from under the finger.
                    var last = down
                    while (last.pressed) {
                        last = awaitPointerEvent().changes.find { it.id == down.id } ?: break
                        last.consume()
                    }
                    if (starting && last.uptimeMillis - down.uptimeMillis >= 300 && owner.dictating)
                        controller.stop(owner)
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        if (owner.dictating && owner.conversation != null)
            Disc(enabled, size = 40.dp) {
                Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
            }
        else
            QuietDisc {
                when {
                    attempt?.finishing == true ->
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    owner.dictating ->
                        Box(
                            Modifier.size(15.dp)
                                .background(
                                    MaterialTheme.colorScheme.error,
                                    RoundedCornerShape(3.dp),
                                )
                        )
                    else -> DictateIcon(LineIcons.mic, enabled)
                }
            }
    }
}

/** Whether the app may listen, and the question about it. */
@Stable
internal class MicrophoneAccess(val allowed: () -> Boolean, private val ask: () -> Unit) {
    var asking by mutableStateOf(false)
        private set

    var denied by mutableStateOf(false)
        private set

    /** Asks the person when the app may not listen yet, and is false then. */
    fun given(): Boolean {
        denied = false
        if (allowed()) return true
        asking = true
        ask()
        return false
    }

    fun answered(yes: Boolean) {
        asking = false
        denied = !yes
    }

    fun dismiss() {
        denied = false
    }
}

@Composable
internal fun rememberMicrophoneAccess(): MicrophoneAccess {
    val context = LocalContext.current
    val answered = remember { mutableStateOf<(Boolean) -> Unit>({}) }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            answered.value(it)
        }
    val access =
        remember(context, launcher) {
            MicrophoneAccess(
                {
                    context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                        PackageManager.PERMISSION_GRANTED
                },
                { launcher.launch(Manifest.permission.RECORD_AUDIO) },
            )
        }
    SideEffect { answered.value = access::answered }
    if (access.denied) {
        AlertDialog(
            onDismissRequest = access::dismiss,
            text = { MessageLine("Whaleshark needs the microphone to dictate.") },
            dismissButton = { Action("Dismiss", "dismiss-microphone") { access.dismiss() } },
            confirmButton = {
                Action("Settings", "microphone-settings", look = Look.FILLED) {
                    access.dismiss()
                    context.startActivity(
                        Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", context.packageName, null),
                        )
                    )
                }
            },
        )
    }
    return access
}

@Composable
private fun DictateIcon(icon: ImageVector, enabled: Boolean) {
    val color = LocalContentColor.current
    Icon(
        icon,
        contentDescription = null,
        Modifier.size(iconSize),
        tint = if (enabled) color else color.copy(alpha = MUTED_MIC),
    )
}

/** What the empty box says while it takes dictated text. */
internal fun Dictated.listening(): String {
    val attempt = machine.dictation.current(this)
    return when {
        attempt == null -> "Starting…"
        attempt.send != null -> "Writing, then sending…"
        attempt.finishing -> "Finishing…"
        else -> "Listening…"
    }
}

@Composable
internal fun CancelDictation(owner: Dictated) =
    IconAction(LineIcons.x, "Cancel dictation", "cancel-dictation") {
        owner.machine.dictation.cancel(owner)
    }

private val barWidth = 3.dp
private val barGap = 3.dp

/** One bar for each moment, with the newest one at the right end. */
@Composable
internal fun LevelBars(heard: List<Float>, modifier: Modifier) {
    val color = MaterialTheme.colorScheme.primary
    Canvas(modifier) {
        val step = (barWidth + barGap).toPx()
        val count = (size.width / step).toInt()
        for (index in 0 until count) {
            val level = heard.getOrElse(heard.size - count + index) { 0f }
            val height = lerp(barWidth.toPx(), size.height, level)
            drawRoundRect(
                color,
                Offset(size.width - (count - index) * step, (size.height - height) / 2),
                Size(barWidth.toPx(), height),
                CornerRadius(barWidth.toPx() / 2),
            )
        }
    }
}

/** How loud the microphone hears the person, with the newest moment at the right end. */
@Composable
internal fun RecordingLevel(owner: Dictated, modifier: Modifier = Modifier) {
    val attempt = owner.machine.dictation.current(owner)
    if (attempt?.cleaning == true) {
        Row(
            modifier.testTag("dictation-status"),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            Action("Skip", "skip-clean-up") { attempt.skipCleanUp() }
        }
        return
    }
    val levels = attempt?.levels?.collectAsState()
    var elapsed by remember(attempt) { mutableLongStateOf(0L) }
    LaunchedEffect(attempt, attempt?.finishing) {
        if (attempt != null && !attempt.finishing)
            while (true) {
                elapsed = attempt.since.elapsedNow().inWholeSeconds
                delay(1000)
            }
    }
    val time = "${elapsed / 60}:${(elapsed % 60).toString().padStart(2, '0')}"
    Row(
        modifier
            .widthIn(max = 176.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape)
            .padding(horizontal = 12.dp)
            .testTag("dictation-status")
            .clearAndSetSemantics {
                contentDescription =
                    listOf(owner.listening(), time, attempt?.model.orEmpty())
                        .filter { it.isNotEmpty() }
                        .joinToString(" ")
            },
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        if (attempt?.finishing == true)
            Text(
                "Finishing…",
                Modifier.weight(1f).heightIn(min = 28.dp).wrapContentHeight(),
                maxLines = 1,
                style = MaterialTheme.typography.labelLarge,
            )
        else LevelBars(levels?.value.orEmpty(), Modifier.weight(1f).height(28.dp))
        Text(
            time,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

/** What the dictation has to say outside the box. */
@Composable
internal fun DictationNotes(owner: Dictated) {
    val controller = owner.machine.dictation
    val attempt = controller.current(owner)
    RetainedEffect(owner) { onRetire { controller.closeFirstTalk(owner) } }
    controller.missing
        ?.takeIf { it.words == owner.failure }
        ?.let { problem ->
            SpeechRecovery(problem, owner.machine.dictationEngine()) { owner.failure = null }
        }
    if (controller.phoneFailure != null && controller.phoneFailure == owner.failure) {
        val open = LocalOpenSettings.current
        Action("Change dictation", "change-dictation") { open("dictation") }
    }
    attempt?.notice?.let { MessageLine(it) }
    attempt?.moved?.let {
        val open = LocalOpenSettings.current
        SlimLine(it, "Change", "speech-moved", LineIcons.mic, announced = true) {
            open("dictation")
        }
    }
    attempt?.preview?.let {
        val muted = LocalWhalesharkColors.current[ColorTokens.textMuted]
        Text(
            buildAnnotatedString {
                append("Live text ")
                append(it.committed.oneLine())
                withStyle(SpanStyle(color = muted)) { append(it.tentative.oneLine()) }
            },
            Modifier.testTag("live-text"),
        )
    }
    controller.firstTalk
        ?.takeIf { it.owner === owner }
        ?.let { FirstTalkSheet(it) { controller.closeFirstTalk(owner) } }
    owner.cleanUpFailure?.let {
        MessageLine(it)
        Action("Dismiss", "dismiss-clean-up") { owner.cleanUpFailure = null }
    }
}
