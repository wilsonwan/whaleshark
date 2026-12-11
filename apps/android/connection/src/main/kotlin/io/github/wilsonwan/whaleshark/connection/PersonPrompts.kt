package io.github.wilsonwan.whaleshark.connection

data class HostKeyQuestion(
    val connectionName: String,
    val address: Address,
    val keyType: String,
    val fingerprint: String,
)

/** [text] is cut by [serverText]. [link] is a Tailscale sign-in address found in it, if any. */
data class SignInQuestion(
    val connectionName: String,
    val text: String,
    val echo: Boolean,
    val link: String?,
)

data class SignInNotice(val connectionName: String, val text: String, val link: String?)

/** What only a person can answer. Only an attempt the person started calls it. */
interface PersonPrompts {
    /** True when the person trusts the host key. */
    suspend fun trustHostKey(question: HostKeyQuestion): Boolean

    /** The answer, held only for the attempt, or null when the person cancelled. */
    suspend fun answer(question: SignInQuestion): String?

    fun notice(notice: SignInNotice)
}
