package io.github.wilsonwan.whaleshark.connection

import com.google.crypto.tink.subtle.Ed25519Sign
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

const val ONE_TIME_SEED_BYTES = 32

private const val PAIR_COMMAND = "pair"
private const val STATUS_START = "WHALESHARK-PAIR 1 "
private const val MAX_PAIR_OUTPUT_BYTES = 64 * 1024
private const val MAX_PHONE_NAME_LENGTH = 64
private const val NUMBER_DOMAIN = "whaleshark-phone-number 1\n"
private const val NUMBERS = 1_000_000L

/** The key in a code. It works for one phone, and [forget] wipes it. */
class OneTimeKey(seed: ByteArray) {
    private val seed = seed.copyOf()
    val publicKey: ByteArray

    init {
        require(seed.size == ONE_TIME_SEED_BYTES) { "A one-time key is $ONE_TIME_SEED_BYTES bytes" }
        publicKey = Ed25519Sign.KeyPair.newKeyPairFromSeed(this.seed).publicKey
    }

    internal fun sign(data: ByteArray): ByteArray = Ed25519Sign(seed).sign(data)

    fun forget() = seed.fill(0)
}

/** The six digits that the phone and the computer both show for one request. */
fun phoneNumber(oneTimeKey: ByteArray, phoneKey: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(NUMBER_DOMAIN.toByteArray(Charsets.US_ASCII))
    digest.update(oneTimeKey)
    val hash = digest.digest(phoneKey)
    val value = ByteBuffer.wrap(hash).int.toLong() and 0xFFFF_FFFFL
    return (value % NUMBERS).toString().padStart(6, '0')
}

sealed interface PairingResult {
    /** The phone's own key works on [address] from now on. */
    data class LetIn(val address: Address) : PairingResult

    /** The phone's own key worked before anyone was asked. */
    data class AlreadyIn(val address: Address) : PairingResult

    data object Refused : PairingResult

    /** The code was used, ran out or was closed. */
    data object CodeOver : PairingResult

    /** No address had the host key of the code, and [address] had another one. */
    data class OtherComputer(val address: Address) : PairingResult

    data class Unreachable(val failures: List<AttachResult.Unreachable>) : PairingResult

    data object KeyUnreadable : PairingResult

    data object NotRunning : PairingResult

    /** The computer could not add the phone's key. It shows the reason. */
    data object NotAdded : PairingResult

    data object ConnectionFailed : PairingResult
}

/** Asks a computer to let this phone in, with the one-time key of a code. */
class PhonePairing(
    private val client: SshClient,
    private val keys: PhoneKeys,
    private val deviceName: String,
    private val limits: AttachLimits = AttachLimits(),
    private val answer: Duration = 6.minutes,
) {
    /**
     * Uses the first address of [pins] that answers with its host key, and calls [waiting] with the
     * number once the computer asks its person. Cancelling takes the request back. [once] is
     * forgotten in every case.
     */
    suspend fun ask(
        user: String,
        pins: Map<Address, HostKey>,
        once: OneTimeKey,
        waiting: (String) -> Unit,
    ): PairingResult {
        try {
            val phone = withContext(Dispatchers.IO) { keys.getOrMake() }
            val unreachable = mutableListOf<AttachResult.Unreachable>()
            var other: Address? = null
            for ((address, pin) in pins) {
                when (val own = signIn(address, pin, user, PhoneKeyHandler(phone))) {
                    is Signed.In -> {
                        withContext(NonCancellable) { own.connection.close() }
                        return PairingResult.AlreadyIn(address)
                    }
                    Signed.Rejected -> return askAt(address, pin, user, once, phone, waiting)
                    Signed.Failed -> return PairingResult.ConnectionFailed
                    Signed.OtherKey -> if (other == null) other = address
                    is Signed.Unreachable ->
                        unreachable += AttachResult.Unreachable(address, own.kind)
                }
            }
            return other?.let(PairingResult::OtherComputer)
                ?: PairingResult.Unreachable(unreachable)
        } catch (_: KeyUnreadableException) {
            return PairingResult.KeyUnreadable
        } finally {
            once.forget()
        }
    }

    private suspend fun askAt(
        address: Address,
        pin: HostKey,
        user: String,
        once: OneTimeKey,
        phone: PhoneKey,
        waiting: (String) -> Unit,
    ): PairingResult =
        when (val signed = signIn(address, pin, user, OneTimeHandler(once))) {
            is Signed.In ->
                try {
                    signed.connection.abortOnCancellation {
                        withTimeoutOrNull(answer) {
                            request(signed.connection, address, once, phone, waiting)
                        } ?: PairingResult.CodeOver
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    PairingResult.ConnectionFailed
                } finally {
                    withContext(NonCancellable) { signed.connection.close() }
                }
            Signed.Rejected -> PairingResult.CodeOver
            Signed.OtherKey -> PairingResult.OtherComputer(address)
            is Signed.Unreachable ->
                PairingResult.Unreachable(listOf(AttachResult.Unreachable(address, signed.kind)))
            Signed.Failed -> PairingResult.ConnectionFailed
        }

    private suspend fun request(
        connection: SshConnection,
        address: Address,
        once: OneTimeKey,
        phone: PhoneKey,
        waiting: (String) -> Unit,
    ): PairingResult = coroutineScope {
        val command = connection.run(PAIR_COMMAND) ?: return@coroutineScope PairingResult.CodeOver
        val errors = launch { command.stderr.consumeEach {} }
        try {
            command.write(requestLine(phone))
            var held = ByteArray(0)
            var total = 0
            for (bytes in command.stdout) {
                total += bytes.size
                if (total > MAX_PAIR_OUTPUT_BYTES) break
                held += bytes
                while (true) {
                    val end = held.indexOf('\n'.code.toByte())
                    if (end < 0) break
                    val line = held.decodeToString(0, end)
                    held = held.copyOfRange(end + 1, held.size)
                    if (!line.startsWith(STATUS_START)) continue
                    val status = line.removePrefix(STATUS_START)
                    if (status == "waiting") waiting(phoneNumber(once.publicKey, phone.publicKey))
                    else return@coroutineScope resultOf(status, address)
                }
            }
            PairingResult.ConnectionFailed
        } finally {
            errors.cancel()
        }
    }

    private fun resultOf(status: String, address: Address) =
        when (status) {
            "let-in" -> PairingResult.LetIn(address)
            "refused" -> PairingResult.Refused
            "closed",
            "expired",
            "used" -> PairingResult.CodeOver
            "failed" -> PairingResult.NotAdded
            "not-running" -> PairingResult.NotRunning
            else -> PairingResult.ConnectionFailed
        }

    private fun requestLine(phone: PhoneKey): ByteArray {
        val key = Base64.getEncoder().encodeToString(phone.publicKey)
        val name = serverText(deviceName).replace('\n', ' ').take(MAX_PHONE_NAME_LENGTH)
        val request = JsonObject(mapOf("key" to JsonPrimitive(key), "name" to JsonPrimitive(name)))
        return "$request\n".toByteArray()
    }

    private suspend fun signIn(
        address: Address,
        pin: HostKey,
        user: String,
        handler: SignInHandler,
    ): Signed {
        var connected: SshConnectResult? = null
        var signedIn = false
        try {
            val result =
                withTimeoutOrNull(limits.connect) {
                    client.connect(address, pin.type) { it == pin }.also { connected = it }
                } ?: return Signed.Unreachable(UnreachableKind.TimeOut)
            return when (result) {
                is SshConnectResult.Connected -> {
                    val answer =
                        result.connection.abortOnCancellation {
                            withTimeoutOrNull(limits.backgroundSignIn) {
                                result.connection.signIn(user, handler)
                            }
                        }
                    when (answer) {
                        SignInResult.Success -> {
                            signedIn = true
                            Signed.In(result.connection)
                        }
                        SignInResult.Rejected -> Signed.Rejected
                        is SignInResult.Failed ->
                            throw answer.cause as? KeyUnreadableException ?: return Signed.Failed
                        null -> Signed.Failed
                    }
                }
                SshConnectResult.HostKeyRefused,
                SshConnectResult.NoHostKeyOfType -> Signed.OtherKey
                is SshConnectResult.Unreachable -> Signed.Unreachable(result.kind)
                SshConnectResult.NoCommonAlgorithm,
                SshConnectResult.Failed -> Signed.Failed
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: KeyUnreadableException) {
            throw e
        } catch (_: Exception) {
            return Signed.Failed
        } finally {
            val open = connected
            if (!signedIn && open is SshConnectResult.Connected)
                withContext(NonCancellable) { open.connection.close() }
        }
    }

    private sealed interface Signed {
        class In(val connection: SshConnection) : Signed

        data object Rejected : Signed

        data object OtherKey : Signed

        class Unreachable(val kind: UnreachableKind) : Signed

        data object Failed : Signed
    }

    private inner class PhoneKeyHandler(private val phone: PhoneKey) : KeyOnlyHandler() {
        override suspend fun publicKey() = phone.blob

        override suspend fun rawSignature(data: ByteArray) =
            withContext(Dispatchers.IO) { keys.sign(data) }
    }

    private class OneTimeHandler(private val once: OneTimeKey) : KeyOnlyHandler() {
        override suspend fun publicKey() = sshString(SSH_KEY_TYPE) + sshString(once.publicKey)

        override suspend fun rawSignature(data: ByteArray) = once.sign(data)
    }
}

private abstract class KeyOnlyHandler : SignInHandler {
    abstract suspend fun rawSignature(data: ByteArray): ByteArray

    override suspend fun sign(data: ByteArray) =
        sshString(SSH_KEY_TYPE) + sshString(rawSignature(data))

    override suspend fun answer(
        name: String,
        instruction: String,
        prompts: List<SignInPrompt>,
    ): List<String>? = null

    override suspend fun password(): String? = null

    override suspend fun banner(text: String) = Unit
}
