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
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.unit.dp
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
internal fun Dictate(owner: ComposerState, connection: Connected) {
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
    fun covered() = (activity?.covers ?: 0) > 0 || owner.machine.page != null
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
    val label = if (owner.dictating) "Stop dictation" else "Dictate"
    val enabled =
        !permissionPending &&
            !owner.reserved &&
            !owner.busy(Operation.SEND) &&
            owner.draft.attempted == null &&
            (!controller.busy || owner.dictating) &&
            attempt?.finishing != true
    fun press() {
        if (permissionPending || !visible()) return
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
        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .testTag("dictate")
            .semantics {
                role = Role.Button
                contentDescription = label
                if (!enabled) disabled()
                onClick {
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
        if (owner.dictating) Disc(enabled, MaterialTheme.colorScheme.error) { StopMark() }
        else {
            val color = MaterialTheme.colorScheme.onSurfaceVariant
            Icon(
                LineIcons.mic,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = if (enabled) color else color.copy(alpha = MUTED_MIC),
            )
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
internal fun DictationBar(owner: ComposerState) {
    val controller = owner.machine.dictation
    val attempt = controller.current(owner)
    if (owner.dictating) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            var elapsed by remember(attempt) { mutableLongStateOf(0L) }
            LaunchedEffect(attempt, attempt?.finishing) {
                if (attempt != null && !attempt.finishing)
                    while (true) {
                        elapsed = attempt.since.elapsedNow().inWholeSeconds
                        delay(1000)
                    }
            }
            val status =
                when {
                    attempt == null -> "Starting…"
                    attempt.finishing -> "Finishing…"
                    else -> "Listening… ${elapsed/60}:${(elapsed%60).toString().padStart(2,'0')}"
                }
            Text(
                "$status ${attempt?.model.orEmpty()}",
                Modifier.weight(1f).testTag("dictation-status"),
            )
            Action("Cancel", "cancel-dictation") { controller.cancel(owner) }
        }
    }
    attempt?.notice?.let { MessageLine(it) }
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
        Text("${model.name.dictationMessage()} · $progress")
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
