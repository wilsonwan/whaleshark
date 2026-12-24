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
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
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
import kotlinx.coroutines.delay

private const val MUTED_MIC = 0.38f

@Composable
internal fun Dictate(owner: Dictated, connection: Connected, activate: (() -> Unit)? = null) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val power =
        remember(context) { checkNotNull(context.getSystemService(PowerManager::class.java)) }
    val controller = owner.machine.dictation
    val attempt = controller.current(owner)
    var permissionPending by remember(owner) { mutableStateOf(false) }
    var denied by remember(owner) { mutableStateOf(false) }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            permissionPending = false
            denied = !it
        }
    val activity = LocalActivity.current as? MainActivity
    fun covered() = (activity?.covers ?: 0) > 0 || owner.machine.visuals?.full != null
    fun visible() =
        !covered() &&
            lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) &&
            power.isInteractive
    if (!covered())
        DisposableEffect(owner, connection, lifecycle) {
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
    val label = if (owner.dictating) "Finish dictation" else "Dictate"
    val enabled =
        !permissionPending &&
            !owner.reserved &&
            !owner.sending &&
            owner.draft.attempted == null &&
            (!controller.busy || owner.dictating) &&
            attempt?.finishing != true
    fun press() {
        if (permissionPending || !visible()) return
        activate?.invoke()
        if (
            !owner.dictating &&
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED
        ) {
            permissionPending = true
            launcher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        denied = false
        controller.toggle(
            owner,
            connection,
            owner.machine.microphone ?: AndroidMicrophone(context.applicationContext),
            ::visible,
        )
    }
    val click by rememberUpdatedState { if (enabled) press() }
    Box(
        Modifier.sizeIn(minWidth = touchTarget, minHeight = touchTarget)
            .testTag("dictate")
            .semantics {
                role = Role.Button
                contentDescription = label
                if (!enabled) disabled()
                onClick(if (owner.dictating) "keep the words in the box" else null) {
                    click()
                    enabled
                }
            }
            .pointerInput(owner, connection) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val starting = !owner.dictating
                    click()
                    val up = waitForUpOrCancellation()
                    up?.consume()
                    if (
                        starting &&
                            (up == null || up.uptimeMillis - down.uptimeMillis >= 300) &&
                            owner.dictating
                    )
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
                DictateIcon(if (owner.dictating) LineIcons.check else LineIcons.mic, enabled)
            }
    }
    if (denied) {
        AlertDialog(
            onDismissRequest = { denied = false },
            text = { MessageLine("Whaleshark needs the microphone to dictate.") },
            dismissButton = { Action("Dismiss", "dismiss-microphone") { denied = false } },
            confirmButton = {
                Action("Settings", "microphone-settings", look = Look.FILLED) {
                    denied = false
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

/** How loud the microphone hears the person, with the newest moment at the right end. */
@Composable
internal fun RecordingLevel(owner: Dictated, modifier: Modifier = Modifier) {
    val attempt = owner.machine.dictation.current(owner)
    val levels = attempt?.levels?.collectAsState()
    val color = MaterialTheme.colorScheme.primary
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
        modifier.testTag("dictation-status").clearAndSetSemantics {
            contentDescription =
                listOf(owner.listening(), time, attempt?.model.orEmpty())
                    .filter { it.isNotEmpty() }
                    .joinToString(" ")
        },
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Canvas(Modifier.weight(1f).height(28.dp)) {
            val step = (barWidth + barGap).toPx()
            val heard = levels?.value.orEmpty()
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
    RetainedEffect(owner) { onRetire { controller.dismissOffer(owner) } }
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
    controller.offer(owner)?.let { model ->
        val download = model.download
        val progress =
            if (download.state == "downloading")
                "${fileSize(download.received)} of ${fileSize(download.total)}"
            else fileSize(model.bytes)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${model.name.dictationMessage()} · $progress", Modifier.weight(1f))
            IconAction(LineIcons.x, "Dismiss", "dismiss-offer") { controller.dismissOffer(owner) }
        }
        download.message?.let { MessageLine(it.dictationMessage()) }
        if (controller.ours(model))
            Action("Cancel", "cancel-download") { controller.download(owner, model, true) }
        else if (download.state != "downloading")
            Action("Download", "download") { controller.download(owner, model, false) }
    }
    owner.cleanUpFailure?.let {
        MessageLine(it)
        Action("Dismiss", "dismiss-clean-up") { owner.cleanUpFailure = null }
    }
}
