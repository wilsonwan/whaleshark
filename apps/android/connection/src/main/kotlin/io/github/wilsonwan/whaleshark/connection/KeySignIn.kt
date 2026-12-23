package io.github.wilsonwan.whaleshark.connection

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal sealed interface Signed {
    class In(val connection: SshConnection) : Signed

    data object Rejected : Signed

    data object OtherKey : Signed

    class Unreachable(val kind: UnreachableKind) : Signed

    data object Failed : Signed
}

/** Signs in on a new connection without asking anyone. */
internal class KeySignIn(private val client: SshClient, private val limits: AttachLimits) {
    /** Offers only the key of [handler], and only to a computer that has the host key [pin]. */
    suspend fun with(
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
}

internal class PhoneKeyHandler(private val keys: PhoneKeys, private val phone: PhoneKey) :
    KeyOnlyHandler() {
    override suspend fun publicKey() = phone.blob

    override suspend fun rawSignature(data: ByteArray) =
        withContext(Dispatchers.IO) { keys.sign(data) }
}

internal abstract class KeyOnlyHandler : SignInHandler {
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
