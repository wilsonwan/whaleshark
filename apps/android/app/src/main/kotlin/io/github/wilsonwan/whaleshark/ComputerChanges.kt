package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PhoneKeyState
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.hub.SeenNotices
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.SessionNotice
import io.github.wilsonwan.whaleshark.protocol.deviceChange
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun PhoneKeys.ownPublicKey(): String? =
    withContext(Dispatchers.IO) {
        (read() as? PhoneKeyState.Present)?.let { Access.key(it.key.publicKey) }
    }

/**
 * Tells what changed on the person's computers, each change once, whichever computers tell it and
 * by any way. What the person did in this app, or this phone being let in, is no news here.
 */
internal class ComputerChanges(
    private val notices: Notices,
    private val seen: SeenNotices,
    private val app: () -> String,
    private val ownKey: suspend () -> String?,
) {
    fun isOwn(notice: SessionNotice) = notice.by != null && notice.by == app()

    /** [computer] is the one that tells it, and [name] what the person calls that one. */
    suspend fun heard(computer: String, name: String, notice: SessionNotice) {
        val self = ownKey()?.let(::deviceChange)
        if (!notices.allowed || seen.hasFromAny(notice.subject, notice.id)) return
        seen.saw(computer, notice.subject, notice.id)
        if (!isOwn(notice) && notice.subject != self) notices.showChange(notice, name)
    }
}
