package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.net.toUri
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import io.github.wilsonwan.whaleshark.sessions.mcp.McpAccess
import io.github.wilsonwan.whaleshark.sessions.mcp.McpSignInProblem
import io.github.wilsonwan.whaleshark.sessions.mcp.McpSignInStep
import io.github.wilsonwan.whaleshark.sessions.mcp.mcpHost
import java.util.UUID

/** The extra that makes a browser show a page over the app. Its value may be empty. */
private const val CUSTOM_TAB = "android.support.customtabs.extra.SESSION"

/** Changes with every start of the app, so that a sign-in of an earlier one is known as ended. */
internal var thisProcess = UUID.randomUUID().toString()

/** The person's browser, or null when Android would ask which one to use. */
private fun Context.browser(): String? {
    val anyPage =
        Intent(Intent.ACTION_VIEW, Uri.fromParts("https", "", null))
            .addCategory(Intent.CATEGORY_BROWSABLE)
    val flags = PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong())
    val chosen = packageManager.resolveActivity(anyPage, flags)?.activityInfo?.packageName
    return chosen?.takeIf { it != "android" }
}

/**
 * Opens [page] in a browser and in no other app, also when an app has claimed that address. Its
 * page lies in the app's own task, because Android then lets the app close it again.
 */
private fun Context.openSignIn(page: String): Boolean {
    val browser = browser()
    val intent =
        if (browser != null) Intent(Intent.ACTION_VIEW).setPackage(browser)
        else
            Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
                .setAction(Intent.ACTION_VIEW)
    intent.setData(page.toUri()).putExtras(Bundle().apply { putBinder(CUSTOM_TAB, null) })
    return try {
        startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}

@Composable
internal fun McpSignInDialog(sessions: MachineSessions) {
    val book = sessions.mcp
    val state = book.signIn.state.collectAsState().value
    var left by rememberSaveable { mutableStateOf<String?>(null) }
    val own = "$thisProcess/"
    LaunchedEffect(state?.server?.id, state?.running) {
        if (state != null) left = if (state.running) own + state.server.id else null
        else if (left?.startsWith(own) == true) left = null
    }
    if (state != null) SigningIn(sessions, state.server, state.step, state.asked)
    else
        left
            ?.takeIf { !it.startsWith(own) }
            ?.let {
                Interrupted(sessions, it.substringAfter('/')) { left = null }
            }
}

@Composable
private fun Interrupted(sessions: MachineSessions, id: String, close: () -> Unit) {
    val server = sessions.mcpList()?.servers?.find { it.id == id }
    val connected = sessions.link.state.collectAsState().value is MachineState.Connected
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("mcp-sign-in-dialog"),
        title = { Text("The sign-in was stopped") },
        text = {
            Text(
                "Android closed Whaleshark while you were in the browser" +
                    (server?.let { ", so ${it.name} is still signed out" }.orEmpty()) +
                    ". Sign in again and come back within ten minutes."
            )
        },
        confirmButton = {
            Action(
                "Sign in",
                "mcp-sign-in-start",
                enabled = connected && server != null,
                look = Look.FILLED,
            ) {
                close()
                server?.let { sessions.mcp.signIn.start(it) }
            }
        },
        dismissButton = { Action("Close", "mcp-sign-in-close", onClick = close) },
    )
}

@Composable
private fun SigningIn(
    sessions: MachineSessions,
    server: McpServer,
    step: McpSignInStep,
    asked: Boolean,
) {
    val signIn = sessions.mcp.signIn
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val computer = sessions.name.marked()
    val host =
        (server.transport as? McpTransport.Remote)?.let { mcpHost(it.url).marked() }.orEmpty()
    var opened by remember(server.id) { mutableStateOf(true) }
    val running = step !is McpSignInStep.Ended
    fun open() {
        opened = signIn.takePage()?.let(context::openSignIn) ?: true
    }
    if (asked && step == McpSignInStep.Waiting(opened = false))
        LaunchedEffect(Unit) { lifecycle.withResumed { open() } }
    CoverConversation()
    AlertDialog(
        onDismissRequest = { if (!running) signIn.cancel() },
        modifier = Modifier.testTag("mcp-sign-in-dialog"),
        properties = DialogProperties(dismissOnClickOutside = !running),
        title = {
            Text(
                if ((step as? McpSignInStep.Ended)?.problem == McpSignInProblem.NOT_FOUND)
                    "No sign-in found"
                else "Sign in to ${server.name}"
            )
        },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                Arrangement.spacedBy(12.dp),
            ) {
                when (step) {
                    McpSignInStep.Starting -> Text("Asking $host for its sign-in…")
                    is McpSignInStep.Confirming -> {
                        Text("The client secret you saved is sent to this address:")
                        Text(step.tokenEndpoint, color = MaterialTheme.colorScheme.onSurface)
                        Text("The sign-in is from:")
                        Text(step.issuer, color = MaterialTheme.colorScheme.onSurface)
                        Text("Go on only if both belong to the provider you expect.")
                    }
                    is McpSignInStep.Waiting -> {
                        if (step.opened)
                            Text(
                                "Finish the sign-in in the browser. Whaleshark waits for it for ten minutes."
                            )
                        else
                            Text(
                                "$host wants you to sign in. The page opens in the browser of this phone, and then all agents on $computer can use ${server.name}."
                            )
                        if (!opened)
                            MessageLine("This phone has no browser that can open the page.")
                    }
                    McpSignInStep.Finishing -> Text("Finishing the sign-in…")
                    is McpSignInStep.Ended -> Text(step.problem.words(server.name, host, computer))
                }
                if ((step as? McpSignInStep.Ended)?.problem == McpSignInProblem.TOO_OLD)
                    UpdateHere(sessions)
                if ((step as? McpSignInStep.Ended)?.problem == McpSignInProblem.NOT_FOUND) {
                    Action("Use it without a sign-in", "mcp-use-open", Modifier.fillMaxWidth()) {
                        sessions.mcp.enter(server, McpAccess.OPEN)
                    }
                    Action("Use a key", "mcp-use-key", Modifier.fillMaxWidth()) {
                        sessions.mcp.enter(server, McpAccess.KEY)
                    }
                }
            }
        },
        confirmButton = {
            when (step) {
                is McpSignInStep.Confirming ->
                    Action(
                        "Go on",
                        "mcp-sign-in-confirm",
                        look = Look.FILLED,
                        onClick = signIn::confirm,
                    )
                is McpSignInStep.Waiting ->
                    Action(
                        if (step.opened) "Open the page again" else "Sign in",
                        "mcp-sign-in-open",
                        look = if (step.opened) Look.OUTLINED else Look.FILLED,
                        onClick = ::open,
                    )
                is McpSignInStep.Ended ->
                    if (step.problem.again)
                        Action(
                            if (step.problem == McpSignInProblem.NOT_FOUND) "Look again"
                            else "Sign in",
                            "mcp-sign-in-start",
                            look = Look.FILLED,
                        ) {
                            signIn.start(server)
                        }
                else -> {}
            }
        },
        dismissButton = {
            Action(
                if (running) "Cancel" else "Close",
                "mcp-sign-in-close",
                onClick = signIn::cancel,
            )
        },
    )
}

private val McpSignInProblem.again
    get() =
        this != McpSignInProblem.TOO_OLD &&
            this != McpSignInProblem.GONE &&
            this != McpSignInProblem.NEEDS_CLIENT

private fun McpSignInProblem.words(name: String, host: String, computer: String) =
    when (this) {
        McpSignInProblem.NOT_FOUND ->
            "$host has no sign-in that works with Whaleshark, or $computer cannot reach it now. Some servers need a key instead, and some need nothing."
        McpSignInProblem.NEEDS_CLIENT ->
            "$host wants you to register an app with its provider first. Do that on its website, with http://127.0.0.1/mcp/callback as the address to go back to. Then edit $name and add the client ID under More."
        McpSignInProblem.BUSY ->
            "Another device is signing in to $name now. Finish it there, or try again in a moment."
        McpSignInProblem.REFUSED -> "The sign-in was refused or stopped in the browser."
        McpSignInProblem.EXPIRED -> "The sign-in took too long, so it ended."
        McpSignInProblem.LOST ->
            "The connection to $computer was lost, and that stopped the sign-in."
        McpSignInProblem.UNSAFE ->
            "The sign-in page of $host is not safe to open, so Whaleshark did not open it."
        McpSignInProblem.ISSUER_MISSING ->
            "The answer did not say which sign-in page it came from, so it was not used. Sign in again."
        McpSignInProblem.TOO_MANY ->
            "Four sign-ins are open on $computer already. Finish one of them first."
        McpSignInProblem.TOO_OLD -> "The server on $computer is too old to sign in from this phone."
        McpSignInProblem.GONE -> "$name is no longer on $computer."
        McpSignInProblem.FAILED -> "The sign-in did not work. Try again."
    }
