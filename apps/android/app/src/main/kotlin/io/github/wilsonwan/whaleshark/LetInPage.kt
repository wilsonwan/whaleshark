package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.PairingResult
import io.github.wilsonwan.whaleshark.connection.UnreachableKind
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle

private const val NUMBER_GROUP = 3

internal data class LetInWords(val title: String, val text: String)

/** What the person sees at [step], and what to do when it went wrong. */
internal fun letInWords(computer: String, step: LetInStep): LetInWords =
    when (step) {
        LetInStep.LocalNetwork -> LetInWords("Connecting to $computer", LAN_ASKED)
        LetInStep.Connecting -> LetInWords("Connecting to $computer", "This takes a few seconds.")
        is LetInStep.Waiting ->
            LetInWords(
                "Waiting for you to let this phone in on $computer",
                "Whaleshark on the computer shows this number too. Choose Let in there.",
            )
        LetInStep.LocalNetworkRefused ->
            LetInWords(
                "This phone cannot reach $computer",
                "$LAN_REFUSED Then scan the code again.",
            )
        is LetInStep.Over -> overWords(computer, step.result)
    }

private fun overWords(computer: String, result: PairingResult): LetInWords =
    when (result) {
        is PairingResult.LetIn,
        is PairingResult.AlreadyIn -> LetInWords("$computer let this phone in", "")
        PairingResult.Refused ->
            LetInWords(
                "This phone was not let in",
                "Refuse was chosen on $computer. To try again, make a new code there and scan it.",
            )
        PairingResult.CodeOver ->
            LetInWords(
                "This code no longer works",
                "A code works for five minutes and for one phone, while $computer shows it. Make a new code there and scan it.",
            )
        is PairingResult.OtherComputer ->
            LetInWords(
                "This is not the computer in the code",
                "Another computer answered at ${result.address}, so this phone did not go on. Make sure the phone is on the same network as $computer, then make a new code there and scan it.",
            )
        is PairingResult.Unreachable ->
            if (result.failures.any { it.kind == UnreachableKind.Refused })
                LetInWords(
                    "$computer does not take SSH connections",
                    "It answered, but not on the port in the code. Check that its SSH server is on, then make a new code there and scan it.",
                )
            else
                LetInWords(
                    "This phone cannot reach $computer",
                    "Put the phone on the same network as $computer, or turn on Tailscale on both. Then scan the code again.",
                )
        PairingResult.KeyUnreadable ->
            LetInWords(
                "This phone's key cannot be read",
                "Make a new one in Settings, under Phone key. Then make a new code on $computer and scan it.",
            )
        PairingResult.NotRunning ->
            LetInWords(
                "Whaleshark stopped on $computer",
                "Open Whaleshark there again, make a new code and scan it.",
            )
        PairingResult.NotAdded ->
            LetInWords(
                "$computer could not add this phone",
                "Whaleshark on the computer shows the reason.",
            )
        PairingResult.ConnectionFailed ->
            LetInWords(
                "The connection to $computer ended",
                "Wait a minute, then make a new code on the computer and scan it.",
            )
    }

@Composable
internal fun LetInPage(
    request: LetInRequest,
    proceed: () -> Unit,
    stop: () -> Unit,
    scanAgain: () -> Unit,
) {
    val step = request.step
    val words = letInWords(request.computer, step)
    BackHandler(onBack = stop)
    if (step == LetInStep.LocalNetwork) AskForLocalNetwork(proceed)
    val over = step is LetInStep.Over || step == LetInStep.LocalNetworkRefused
    if (!over) KeepAwake()
    Page("Add a connection", stop) {
        Column(
            Modifier.fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp)
                .testTag("let-in"),
            Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
            Alignment.CenterHorizontally,
        ) {
            if (!over) CircularProgressIndicator(Modifier.size(32.dp))
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    words.title,
                    Modifier.semantics {
                            heading()
                            liveRegion = LiveRegionMode.Polite
                        }
                        .testTag("let-in-title"),
                    style = pageTitle.copy(fontSize = 24.sp, lineHeight = 30.sp),
                    textAlign = TextAlign.Center,
                )
                if (step is LetInStep.Waiting) LetInNumber(step.number)
                Text(
                    words.text,
                    Modifier.testTag("let-in-text"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyLarge,
                    textAlign = TextAlign.Center,
                )
            }
            if (step == LetInStep.LocalNetworkRefused) AppSettingsAction()
            if (over)
                Action(
                    "Scan a code",
                    "let-in-again",
                    Modifier.widthIn(min = 240.dp),
                    look = Look.FILLED,
                    icon = LineIcons.scanLine,
                    onClick = scanAgain,
                )
            Action(
                if (over) "Close" else "Cancel",
                "let-in-stop",
                Modifier.widthIn(min = 240.dp),
                onClick = stop,
            )
        }
    }
}

@Composable
private fun LetInNumber(number: String) {
    Text(
        number.chunked(NUMBER_GROUP).joinToString(" "),
        Modifier.semantics { contentDescription = "Number ${number.toList().joinToString(" ")}" }
            .testTag("let-in-number"),
        style = MaterialTheme.typography.displayMedium.copy(fontFeatureSettings = "tnum"),
    )
}

@Composable
private fun AskForLocalNetwork(done: () -> Unit) {
    val answered by rememberUpdatedState(done)
    val permission = rememberLauncherForActivityResult(RequestPermission()) { answered() }
    var asked by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (asked) return@LaunchedEffect
        asked = true
        if (Build.VERSION.SDK_INT >= 37) permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        else answered()
    }
}
