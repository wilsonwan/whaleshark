package io.github.wilsonwan.whaleshark

import android.view.View
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected

@Composable
internal fun SecretSheet(
    request: PendingRequest,
    state: MachineState?,
    agent: String,
    project: String,
    machine: String,
) {
    val details = request.sheet ?: return
    val connection = state as? Connected
    val activity = checkNotNull(LocalActivity.current)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val field = remember(request) { SecretField(activity, details.mcp != null) }
    val dispatch = remember(request) { SecretDispatch() }
    fun cancel() {
        dispatch.dispose()
        field.discard()
        request.dismiss()
    }
    val ready = connection != null && request.confirmed(connection) == details && request.able
    fun provide() {
        if (connection == null || !ready || !field.valid || !request.able) return
        val value = field.text.toString()
        field.erase()
        field.isEnabled = false
        request.secret(connection, details, dispatch, value)
        if (request.able) field.isEnabled = true
    }
    DisposableEffect(activity, request) {
        val window = activity.window
        val protected = window.attributes.flags and FLAG_SECURE != 0
        window.addFlags(FLAG_SECURE)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) field.display(false)
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            dispatch.dispose()
            field.discard()
            if (!activity.isChangingConfigurations) request.disposeSheet()
            if (!protected) window.clearFlags(FLAG_SECURE)
        }
    }
    Dialog(
        onDismissRequest = ::cancel,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
    ) {
        val root = LocalView.current.rootView
        DisposableEffect(root) {
            root.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            root.importantForContentCapture =
                View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
            onDispose {}
        }
        Surface(shape = MaterialTheme.shapes.large) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Revealed(details.mcp?.variable ?: details.label)
                if (details.mcp != null)
                    Text("This computer saves the key privately. The agent never receives it.")
                details.reason?.let { Revealed(it) }
                Revealed(agent)
                Revealed(project)
                val color = MaterialTheme.colorScheme.onSurface.toArgb()
                AndroidView(
                    factory = { field },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    update = {
                        it.contentDescription =
                            revealHidden(details.mcp?.variable ?: details.label).text
                        it.setTextColor(color)
                        it.isEnabled = request.able
                        it.submit = ::provide
                    },
                )
                field.feedback?.let { MessageLine(it) }
                Row {
                    Action(
                        if (field.visible) "Hide" else "Show",
                        "show-secret",
                        enabled = request.able,
                    ) {
                        field.display(!field.visible)
                    }
                    Action("Paste", "paste-secret", enabled = request.able) {
                        field.onTextContextMenuItem(android.R.id.paste)
                    }
                }
                offline(machine, state)?.let { OfflineLine(it) }
                request.failure?.let { MessageLine(it) }
                if (request.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                PausedNote(request.pause)
                Action(
                    if (details.mcp != null) "Save key" else "Provide",
                    "provide-secret",
                    enabled = ready && field.valid,
                    look = Look.FILLED,
                    onClick = ::provide,
                )
                if (details.mcp != null)
                    Action("Decline", "decline-key", enabled = ready) {
                        if (connection != null && ready) {
                            field.erase()
                            request.secret(connection, details, dispatch, null)
                        }
                    }
                Action("Cancel", "cancel-secret", onClick = ::cancel)
            }
        }
    }
}
