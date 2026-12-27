package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.SignInQuestion
import io.github.wilsonwan.whaleshark.connection.findTailscaleLink
import io.github.wilsonwan.whaleshark.protocol.ListedComputer

@Composable
internal fun PromptDialogs(
    queue: PromptQueue,
    /** The fingerprints that the list has for a connection, or none. */
    expected: (connection: String) -> Set<String> = { emptySet() },
    review: (ListedComputer) -> Unit = {},
) {
    val pending by queue.pending.collectAsState()
    val prompt = pending.firstOrNull() ?: return
    CoverConversation()
    key(prompt) {
        when (prompt) {
            is Prompt.Changed -> {
                val name = prompt.computer.name
                val close = { queue.dismiss(prompt) }
                AlertDialog(
                    onDismissRequest = close,
                    title = { Text(ConnectionRefusal.HOST_KEY_CHANGED.sentence(name)) },
                    text = {
                        Text(
                            "The hub sent a different host key for $name. This phone kept the saved key. Review it in Connections?\n\n" +
                                prompt.computer.fingerprints().joinToString("\n"),
                            Modifier.verticalScroll(rememberScrollState()),
                        )
                    },
                    confirmButton = {
                        Action(ConnectionRefusal.HOST_KEY_CHANGED.button, "hub-key-changed") {
                            close()
                            review(prompt.computer)
                        }
                    },
                    dismissButton = { Action("Cancel", "cancel", onClick = close) },
                )
            }
            is Prompt.Trust -> {
                val question = prompt.question
                val listed = expected(question.connectionId)
                val cancel: () -> Unit = { prompt.reply.complete(false) }
                if (listed.isEmpty() || question.fingerprint in listed)
                    TrustDialog(question, cancel) { prompt.reply.complete(true) }
                else OtherComputerDialog(question, cancel)
            }
            is Prompt.LetIn -> {
                val question = prompt.question
                val notNow: () -> Unit = { prompt.reply.complete(false) }
                AlertDialog(
                    onDismissRequest = notNow,
                    title = { Text("Let this phone in without a password?") },
                    text = {
                        Text(
                            "It can then connect to ${question.connectionName} as ${question.user} at any time, and do everything there that this app can. The password is not stored, and you will not need it again. If you choose Not now, you are asked for it each time this phone connects.",
                            Modifier.verticalScroll(rememberScrollState()),
                        )
                    },
                    confirmButton = {
                        Action("Let in", "let-phone-in", look = Look.FILLED) {
                            prompt.reply.complete(true)
                        }
                    },
                    dismissButton = { Action("Not now", "not-now", onClick = notNow) },
                )
            }
            is Prompt.Notice -> {
                val notice = prompt.notice
                AlertDialog(
                    onDismissRequest = { queue.dismiss(prompt) },
                    title = { Text(notice.connectionName) },
                    text = { Message(notice.text, notice.link) },
                    confirmButton = { Action("Close", "close") { queue.dismiss(prompt) } },
                )
            }
            is Prompt.Answer -> {
                val question = prompt.question
                val answer = remember { TextFieldState() }
                DisposableEffect(answer) { onDispose { answer.clearText() } }
                var refused by remember { mutableStateOf(false) }
                var shown by remember { mutableStateOf(question.echo) }
                fun finish(value: String?) {
                    answer.clearText()
                    prompt.reply.complete(value)
                }
                AlertDialog(
                    onDismissRequest = { finish(null) },
                    title = { Text(question.connectionName) },
                    text = {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            Text(question.text)
                            Link(question.link)
                            if (question.isPassword())
                                Text(
                                    "Enter your password for ${question.connectionName}. Whaleshark does not store it."
                                )
                            PasswordField(
                                answer,
                                if (question.isPassword()) "Password" else "Answer",
                                Modifier.testTag("answer"),
                                visible = shown,
                                inputTransformation = {
                                    refused =
                                        length > 4096 || !asCharSequence().toString().fits(4096)
                                    if (refused) revertAllChanges()
                                },
                                isError = refused,
                            )
                            if (refused) Text("Use at most 4 KiB for your answer.")
                            if (!question.echo)
                                Action(if (shown) "Hide" else "Show", "answer-show") {
                                    shown = !shown
                                }
                        }
                    },
                    confirmButton = {
                        Action("Continue", "continue", enabled = !refused, look = Look.FILLED) {
                            finish(answer.text.toString())
                        }
                    },
                    dismissButton = { Action("Cancel", "cancel") { finish(null) } },
                )
            }
        }
    }
}

@Composable
private fun TrustDialog(question: HostKeyQuestion, cancel: () -> Unit, trust: () -> Unit) {
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text("First connection to ${question.connectionName}") },
        text = { FirstConnection(question) },
        confirmButton = {
            Action("Trust and connect", "trust", look = Look.FILLED) {
                trust()
            }
        },
        dismissButton = { Action("Cancel", "cancel", onClick = cancel) },
    )
}

@Composable
private fun OtherComputerDialog(question: HostKeyQuestion, close: () -> Unit) {
    val name = question.connectionName
    AlertDialog(
        onDismissRequest = close,
        title = { Text("This is not the $name on your list") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    "The key that this computer shows at ${question.address.host} is not the one on your list for $name. Whaleshark does not connect to it."
                )
                Fingerprint(question)
            }
        },
        confirmButton = { Action("Close", "not-listed", onClick = close) },
    )
}

@Composable
internal fun FirstConnection(question: HostKeyQuestion) {
    var checking by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
        Text(
            "This phone remembers the computer from now on, and warns you if it ever changes.\n\n" +
                "Is it your own computer, on your own network? Then it is fine to go on."
        )
        DetailsToggle("How to check", "trust-check", checking) { checking = !checking }
        if (!checking) return@Column
        val file = hostKeyFile(question.keyType)
        Text(
            if (file == null)
                "Check this fingerprint on ${question.connectionName} itself. Cancel if it differs."
            else
                "Run the command on ${question.connectionName} itself. Cancel if the fingerprints differ."
        )
        Fingerprint(question)
        if (file != null)
            CodeBlock(
                MarkdownBlock.Code("Terminal", "ssh-keygen -lf $file"),
                wrap = true,
                copyLabel = "Copy fingerprint command",
                tag = "trust-command",
            )
    }
}

@Composable
private fun Fingerprint(question: HostKeyQuestion) =
    CodeBlock(
        MarkdownBlock.Code(question.keyType.oneLine(), question.fingerprint),
        wrap = true,
        copyLabel = "Copy host key fingerprint",
        tag = "trust-fingerprint",
    )

/** Where OpenSSH keeps the host key of this type, or null for a type it has no usual file for. */
private fun hostKeyFile(type: String): String? {
    val name =
        when {
            type == "ssh-ed25519" -> "ed25519"
            type.startsWith("ecdsa-sha2-") -> "ecdsa"
            type == "ssh-rsa" || type.startsWith("rsa-sha2-") -> "rsa"
            else -> return null
        }
    return "/etc/ssh/ssh_host_${name}_key.pub"
}

private fun SignInQuestion.isPassword() = !echo && text.contains("password", ignoreCase = true)

@Composable
private fun Message(text: String, link: String?) {
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text(text)
        Link(link)
    }
}

@Composable
private fun Link(link: String?) {
    if (link == null || findTailscaleLink(link) != link) return
    val context = LocalContext.current
    var unavailable by remember { mutableStateOf(false) }
    Action("Open in browser", "browser", look = Look.FILLED) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, link.toUri()))
        } catch (_: ActivityNotFoundException) {
            unavailable = true
        }
    }
    if (unavailable) Text("No browser is available.")
}
