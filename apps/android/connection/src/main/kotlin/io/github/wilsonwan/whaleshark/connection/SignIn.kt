package io.github.wilsonwan.whaleshark.connection

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal class SignInStopped(val failure: AttachResult.Failure) : Exception("The sign-in stopped")

internal class SignIn(
    private val entry: MachineEntry,
    private val address: Address,
    private val person: Boolean,
    private val keys: PhoneKeys,
    private val prompts: PersonPrompts,
    private val limits: AttachLimits,
) : SignInHandler {
    /** True once the person typed something that is not shown, such as a password. */
    var tookSecret = false
        private set

    /** True once the person had a part in it, so that it cannot be done again without them. */
    var askedPerson = false
        private set

    private var questions = 0
    private var notices = 0
    private var restartLimit: () -> Unit = {}
    private var stopLimit: () -> Unit = {}

    suspend fun run(connection: SshConnection): AttachResult.Failure? = coroutineScope {
        val limit = if (person) limits.personSignIn else limits.backgroundSignIn
        var late = false
        val signIn =
            async(start = CoroutineStart.LAZY) {
                connection.abortOnCancellation { connection.signIn(entry.user, this@SignIn) }
            }
        var timer: Job? = null
        restartLimit = {
            timer?.cancel()
            timer = launch {
                delay(limit)
                late = true
                signIn.cancel()
            }
        }
        stopLimit = { timer?.cancel() }
        restartLimit()
        val result =
            try {
                signIn.await()
            } catch (e: CancellationException) {
                if (!late) throw e
                return@coroutineScope AttachResult.Failed(
                    cutMessage("Signing in to ${entry.name} took too long.")
                )
            } finally {
                timer?.cancel()
            }
        when (result) {
            SignInResult.Success -> null
            SignInResult.Rejected ->
                AttachResult.NeedsPerson(
                    if (questions == 0) NeedsPersonReason.KeyNotKnown
                    else NeedsPersonReason.AuthRejected
                )
            is SignInResult.Failed ->
                (result.cause as? SignInStopped)?.failure
                    ?: AttachResult.Failed(cutMessage("Signing in to ${entry.name} failed."))
        }
    }

    override suspend fun publicKey(): ByteArray = withKeys { getOrMake().blob }

    override suspend fun sign(data: ByteArray): ByteArray = withKeys {
        sshString(SSH_KEY_TYPE) + sshString(sign(data))
    }

    override suspend fun answer(
        name: String,
        instruction: String,
        prompts: List<SignInPrompt>,
    ): List<String> {
        if (!person) signInNeeded()
        countQuestions(prompts.size)
        if (prompts.isEmpty()) notice(listOf(name, instruction).joinLines())
        return prompts.map { ask(listOf(name, instruction, it.text).joinLines(), it.echo) }
    }

    override suspend fun password(): String {
        if (!person) signInNeeded()
        countQuestions(1)
        return ask("Password for ${entry.user}@${address.host}", echo = false)
    }

    override suspend fun banner(text: String) {
        if (person) notice(text) else if (findTailscaleLink(text) != null) signInNeeded()
    }

    private fun notice(text: String) {
        if (text.isBlank() || notices == MAX_NOTICES) return
        notices++
        if (findTailscaleLink(text) != null) askedPerson = true
        prompts.notice(SignInNotice(entry.name, serverText(text), findTailscaleLink(text)))
        restartLimit()
    }

    private fun countQuestions(count: Int) {
        questions += count
        if (questions > MAX_SIGN_IN_QUESTIONS) {
            throw SignInStopped(
                AttachResult.Failed(
                    cutMessage(
                        "${entry.name} asked more than $MAX_SIGN_IN_QUESTIONS sign-in questions."
                    )
                )
            )
        }
    }

    private suspend fun ask(text: String, echo: Boolean): String {
        val question = SignInQuestion(entry.name, serverText(text), echo, findTailscaleLink(text))
        stopLimit()
        try {
            val answer =
                withTimeoutOrNull(limits.signInAnswer) { prompts.answer(question) }
                    ?: signInNeeded()
            askedPerson = true
            if (!echo) tookSecret = true
            return answer
        } finally {
            restartLimit()
        }
    }

    private fun signInNeeded(): Nothing =
        throw SignInStopped(AttachResult.NeedsPerson(NeedsPersonReason.SignInNeeded))

    private suspend fun withKeys(use: PhoneKeys.() -> ByteArray): ByteArray =
        try {
            withContext(Dispatchers.IO) { keys.use() }
        } catch (_: KeyUnreadableException) {
            throw SignInStopped(AttachResult.NeedsPerson(NeedsPersonReason.KeyUnreadable))
        }
}

private fun List<String>.joinLines() = filter { it.isNotEmpty() }.joinToString("\n")
