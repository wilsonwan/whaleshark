package io.github.wilsonwan.whaleshark.connection

data class HostKeyQuestion(
    val connectionId: String,
    val connectionName: String,
    val address: Address,
    val keyType: String,
    val fingerprint: String,
)

/** [text] is cut by [serverText]; [link] comes from the uncut text. */
data class SignInQuestion(
    val connectionName: String,
    val text: String,
    val echo: Boolean,
    val link: String?,
)

data class SignInNotice(val connectionName: String, val text: String, val link: String?)

data class LetInQuestion(val connectionName: String, val user: String)

/** Only an attempt the person started calls it. */
interface PersonPrompts {
    suspend fun trustHostKey(question: HostKeyQuestion): Boolean

    /** Null when the person cancelled. */
    suspend fun answer(question: SignInQuestion): String?

    /** Whether to let this phone in without a password, asked after a sign-in that took one. */
    suspend fun letIn(question: LetInQuestion): Boolean

    fun notice(notice: SignInNotice)
}
