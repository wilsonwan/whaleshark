package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val STATUS_START = "WHALESHARK-KEY 1 "
private const val MAX_KEY_OUTPUT_BYTES = 64 * 1024

// R8 moves classes to another package in a release build, so a name relative to one finds nothing.
private const val SCRIPT_FILE = "/io/github/wilsonwan/whaleshark/connection/phone-key.sh"

/** The script this build carries, or null when it carries none. */
internal fun packedKeyScript(): String? =
    try {
        PhoneKey::class.java.getResource(SCRIPT_FILE)?.readText()
    } catch (_: IOException) {
        null
    }

internal enum class KeyAction(val word: String) {
    ADD("add"),
    /** Takes the line away when nothing was written after it. */
    TAKE_BACK("take-back"),
}

/** What `sh -s` reads to change `~/.ssh/authorized_keys` in the home folder of its user. */
internal fun keyScript(script: String, action: KeyAction, id: String, line: String): String {
    fun quoted(text: String) = "'${text.replace("'", "'\\''")}'"
    return "action=${action.word}\nid=$id\nline=${quoted(line)}\n$script"
}

internal sealed interface LetInOutcome {
    /** [connection] is signed in with the phone's key, and null when none could be opened. */
    class In(val connection: SshConnection?) : LetInOutcome

    class Not(val message: String) : LetInOutcome
}

/** Lets the phone's own key in over a connection that someone signed in to with a password. */
internal class LettingPhoneIn(
    client: SshClient,
    private val keys: PhoneKeys,
    limits: AttachLimits,
    private val limit: Duration = 30.seconds,
    private val readScript: () -> String? = ::packedKeyScript,
) {
    private val signIn = KeySignIn(client, limits)

    suspend fun over(
        connection: SshConnection,
        entry: MachineEntry,
        address: Address,
        pin: HostKey,
    ): LetInOutcome {
        val script =
            withContext(Dispatchers.IO) { readScript() }
                ?: return LetInOutcome.Not(
                    notLetIn(entry.name, "A file is missing from this app. Install it again.")
                )
        val phone =
            try {
                withContext(Dispatchers.IO) { keys.getOrMake() }
            } catch (_: KeyUnreadableException) {
                return LetInOutcome.Not(
                    "This phone's key cannot be read. Make a new one in Settings, under Phone key."
                )
            }
        val status = write(connection, script, KeyAction.ADD, phone)
        if (status != "done" && status != "already")
            return LetInOutcome.Not(refusal(status, entry.name))
        val signed = signIn.with(address, pin, entry.user, PhoneKeyHandler(keys, phone))
        if (signed is Signed.In) return LetInOutcome.In(signed.connection)
        if (signed != Signed.Rejected) return LetInOutcome.In(null)
        if (status == "done") write(connection, script, KeyAction.TAKE_BACK, phone)
        return LetInOutcome.Not(
            "The SSH server on ${entry.name} did not take this phone's key, so it still asks " +
                "for the password. It may allow no keys, or read them from another file than " +
                "$KEYS_FILE."
        )
    }

    private suspend fun write(
        connection: SshConnection,
        script: String,
        action: KeyAction,
        phone: PhoneKey,
    ): String? {
        val id = phoneLineId(phone.publicKey)
        val input = keyScript(script, action, id, phoneLine(id, phone.publicKey)).toByteArray()
        return try {
            withTimeoutOrNull(limit) { status(connection, input) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private suspend fun status(connection: SshConnection, input: ByteArray): String? =
        coroutineScope {
            val command = connection.run("sh -s") ?: return@coroutineScope null
            val errors = launch { command.stderr.consumeEach {} }
            try {
                command.write(input)
                command.finishInput()
                var output = ByteArray(0)
                for (bytes in command.stdout) {
                    output += bytes
                    if (output.size > MAX_KEY_OUTPUT_BYTES) break
                }
                output
                    .decodeToString()
                    .lineSequence()
                    .lastOrNull { it.startsWith(STATUS_START) }
                    ?.removePrefix(STATUS_START)
            } finally {
                errors.cancel()
                command.release()
            }
        }
}

private const val KEYS_FILE = "~/.ssh/authorized_keys"

private fun refusal(status: String?, name: String): String {
    val reason =
        when (status) {
            "folder-link" -> "~/.ssh is a link to another folder."
            "folder-other" -> "~/.ssh is not a folder."
            "folder-owner" -> "~/.ssh belongs to another user."
            "folder-read-only" -> "~/.ssh is read-only."
            "file-link" -> "$KEYS_FILE is a link to another file."
            "file-other" -> "$KEYS_FILE is not a file."
            "file-owner" -> "$KEYS_FILE belongs to another user."
            "file-read-only" -> "$KEYS_FILE is read-only."
            "too-large" -> "$KEYS_FILE is too large for Whaleshark to change."
            "unreadable" -> "$KEYS_FILE cannot be read."
            "busy" -> "Something else keeps changing $KEYS_FILE."
            else -> "$KEYS_FILE could not be changed."
        }
    return notLetIn(name, reason)
}

private fun notLetIn(name: String, reason: String) =
    "This phone could not be let in on $name. $reason To add its key by hand, open Settings, " +
        "Phone key."
