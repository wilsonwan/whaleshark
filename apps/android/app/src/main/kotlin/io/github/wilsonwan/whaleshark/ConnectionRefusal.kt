package io.github.wilsonwan.whaleshark

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.connection.letInCommand
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What is wrong with a connection in one sentence, and what else the person needs to mend it. */
@Composable
internal fun RefusalText(
    name: String,
    user: String,
    refusal: ConnectionRefusal,
    state: MachineState?,
    keys: PhoneKeys,
) {
    val tone = if (refusal.failed) ColorTokens.statusError else ColorTokens.statusApprBadgeFg
    Text(
        refusal.sentence(name),
        Modifier.testTag("refusal"),
        color =
            if (refusal.isQuiet) MaterialTheme.colorScheme.onSurface
            else LocalWhalesharkColors.current[tone],
        style = MaterialTheme.typography.bodyLarge,
    )
    state.detail()?.let { Quieter(it) }
    if (refusal == ConnectionRefusal.HOST_KEY_CHANGED) {
        Quieter(
            "If you set the computer up again, review the new key. If not, someone may be in between: do not connect."
        )
        ChangedHostKeys(state)
    }
    if (refusal == ConnectionRefusal.NOT_LET_IN) LineToLetIn(name, user, keys)
    if (refusal == ConnectionRefusal.PAIRING_ENDED)
        Quieter(
            "Your saved connection and local data are still here. To pair again, choose Add a phone in Connections on a computer with access and scan the new code."
        )
}

@Composable
private fun Quieter(text: String) {
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun LineToLetIn(name: String, user: String, keys: PhoneKeys) {
    val context = LocalContext.current
    val line by
        produceState<String?>(null, keys) {
            value =
                withContext(Dispatchers.IO) {
                    try {
                        letInCommand(keys.getOrMake().publicKey)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                }
        }
    val command = line ?: return
    Quieter("Run this line in a terminal on $name as $user, then try again.")
    Text(
        command,
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(rowCorner))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .padding(12.dp)
            .testTag("let-in-line"),
        maxLines = 3,
        overflow = TextOverflow.Ellipsis,
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodySmall,
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CopyButton("Copy", "let-in-copy", command)
        Action("Share", "let-in-share") {
            val send =
                Intent(Intent.ACTION_SEND)
                    .setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, command)
            context.startActivity(Intent.createChooser(send, null))
        }
    }
}

/** Says that GitHub no longer takes the sign-in on a connected computer, and mends that. */
@Composable
internal fun ExpiredGitHubSignIn(machine: MachineSessions, name: String) {
    val connection = machine.connection
    val gitHub = machine.gitHub
    LaunchedEffect(connection) { if (gitHub.offered) gitHub.readAccount() }
    val account = (gitHub.account as? SessionResult.Success)?.value
    if (connection == null || !gitHub.offered || account?.expired != true) return
    Text(
        "GitHub needs you to sign in again on $name.",
        Modifier.testTag("github-expired"),
        color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
        style = MaterialTheme.typography.bodyLarge,
    )
    GitHubSignInButton(gitHub, "github-expired-sign-in")
}

@Composable
internal fun ChangedHostKeys(state: MachineState?) {
    for (change in state?.warnings().orEmpty()) Fingerprints(change)
}

@Composable
private fun Fingerprints(change: NeedsPersonReason.HostKeyChanged) {
    Quieter(
        "${change.address}\nPrevious fingerprint: ${change.stored}\nFingerprint from the computer answering now: ${change.offered}"
    )
}
