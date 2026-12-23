package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import io.github.wilsonwan.whaleshark.protocol.GitSetUp
import io.github.wilsonwan.whaleshark.protocol.SignInChange

internal fun notSignedIn(computer: String) = "GitHub is not signed in on $computer."

/** Opens the sign-in to GitHub, where the computer's server can do that. */
@Composable
internal fun GitHubSignInButton(signIn: GitHubSignIn, tag: String, modifier: Modifier = Modifier) {
    if (signIn.offered) Action("Sign in", tag, modifier, look = Look.FILLED, onClick = signIn::open)
}

/** Calls [read] after a sign-in to GitHub, for what was read without one. */
@Composable
internal fun AfterGitHubSignIn(signIns: Int, read: () -> Unit) {
    var known by remember { mutableIntStateOf(signIns) }
    LaunchedEffect(signIns) {
        if (signIns == known) return@LaunchedEffect
        known = signIns
        read()
    }
}

@Composable
internal fun GitHubSignInDialog(signIn: GitHubSignIn, computer: String) {
    val step = signIn.step ?: return
    val change = (step as? SignInStep.Changed)?.change
    val name = computer.marked()
    val private = SecureFlagPolicy.SecureOn
    CoverConversation()
    AlertDialog(
        onDismissRequest = signIn::back,
        modifier = Modifier.testTag("github-sign-in"),
        properties =
            DialogProperties(dismissOnClickOutside = !signIn.running, securePolicy = private),
        title = { Text("Sign in to GitHub") },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                Arrangement.spacedBy(12.dp),
            ) {
                when {
                    step == SignInStep.Choosing -> GitChoice(signIn, name)
                    step == SignInStep.Starting -> Text("Asking GitHub for a code…")
                    step == SignInStep.Lost ->
                        Text("The connection was lost, and that stopped the sign-in.")
                    change is SignInChange.GettingTool -> {
                        Text("Getting GitHub's tool. This is needed only once.")
                        LinearProgressIndicator(
                            { change.percent / 100f },
                            Modifier.fillMaxWidth()
                                .padding(vertical = 4.dp)
                                .testTag("github-tool-progress"),
                        )
                    }
                    change is SignInChange.Waiting -> Code(change)
                    change is SignInChange.SignedIn -> {
                        Text("Signed in as ${change.login.marked()}")
                        if (change.git == GitSetUp.FAILED)
                            Text(
                                "Git could not be set up. Run gh auth setup-git in a Whaleshark terminal on $name."
                            )
                    }
                    change is SignInChange.Failed ->
                        Text(fileLabel(change.message), inlineContent = marks)
                    change == SignInChange.TimedOut -> Text("The code was not used in time.")
                    else -> Text("The sign-in was stopped.")
                }
            }
        },
        confirmButton = {
            when {
                step == SignInStep.Choosing ->
                    Action(
                        "Get a code",
                        "github-start",
                        look = Look.FILLED,
                        onClick = signIn::start,
                    )
                change is SignInChange.SignedIn ->
                    Action("Done", "github-done", look = Look.FILLED, onClick = signIn::leave)
                !signIn.running ->
                    Action("Try again", "github-start", look = Look.FILLED, onClick = signIn::start)
            }
        },
        dismissButton = {
            if (change !is SignInChange.SignedIn)
                Action("Cancel", "github-cancel", onClick = signIn::leave)
        },
    )
    if (signIn.confirming)
        AlertDialog(
            onDismissRequest = { signIn.confirming = false },
            properties = DialogProperties(securePolicy = private),
            title = { Text("Stop signing in?") },
            text = { Text("The code stops working.") },
            confirmButton = {
                Action("Stop", "github-stop", look = Look.DANGER, onClick = signIn::leave)
            },
            dismissButton = {
                Action("Keep signing in", "github-keep") { signIn.confirming = false }
            },
        )
}

@Composable
private fun GitChoice(signIn: GitHubSignIn, name: String) {
    Text("GitHub gives you a one-time code for $name, which you enter on its website.")
    Row(
        Modifier.fillMaxWidth().heightIn(min = touchTarget).testTag("github-git").toggleable(
            signIn.git,
            role = Role.Switch,
        ) {
            signIn.git = it
        },
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                "This also lets Git use your GitHub account on $name.",
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                "Clone and push over HTTPS need it.",
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Switch(signIn.git, onCheckedChange = null)
    }
}

@Composable
private fun Code(waiting: SignInChange.Waiting) {
    val context = LocalContext.current
    var copied by remember(waiting) { mutableStateOf<Boolean?>(null) }
    var opened by remember(waiting) { mutableStateOf(true) }
    Text("Enter this code on GitHub:")
    SelectionContainer {
        Text(
            waiting.code,
            Modifier.fillMaxWidth()
                .background(fillColor(), MaterialTheme.shapes.large)
                .padding(horizontal = 8.dp, vertical = 20.dp)
                .testTag("github-code"),
            color = MaterialTheme.colorScheme.onSurface,
            fontFamily = FontFamily.Monospace,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.headlineLarge,
        )
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action(if (copied == true) "Copied" else "Copy", "github-copy") {
            copied = context.copyText(waiting.code)
        }
        Action("Open GitHub", "github-open", look = Look.FILLED) {
            opened = context.openPage(waiting.link)
        }
    }
    if (copied == false) Text("Could not copy it. Select the text instead.")
    if (!opened) Text("Open ${waiting.link} in a browser.")
    Text("Waiting for GitHub…", style = MaterialTheme.typography.bodySmall)
}
