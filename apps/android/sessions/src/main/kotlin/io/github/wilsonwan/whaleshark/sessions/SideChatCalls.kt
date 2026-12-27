package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.protocol.REPLACE_SIDE_CHAT
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHATS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_KEYS
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SideChats
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class SideChatCalls
internal constructor(private val client: SessionClient, private val worker: CoroutineDispatcher) {
    private suspend fun <T> on(source: Connected, call: () -> SessionCall<T>) =
        withContext(worker) {
            if (client.online !== source || SIDE_CHATS !in source.features) client.disconnected()
            else client.call(call(), writeOn = source)
        }

    suspend fun open(
        source: Connected,
        session: String,
        replace: String? = null,
        check: String? = null,
    ) =
        if (replace != null && REPLACE_SIDE_CHAT !in source.features)
            SessionResult.Failure("Update the server to replace a side chat.")
        else
            on(source) {
                SideChats.open(session, replace, check.takeIf { SIDE_CHAT_KEYS in source.features })
            }

    suspend fun received(source: Connected, session: String, key: String) =
        on(source) { SideChats.received(session, key) }

    suspend fun send(
        source: Connected,
        chat: String,
        text: String,
        quotes: List<QuoteLink> = emptyList(),
        key: String? = null,
    ) =
        on(source) {
            SideChats.send(
                chat,
                text,
                if (QUOTE_PLACES in source.features) quotes else emptyList(),
                key.takeIf { SIDE_CHAT_KEYS in source.features },
            )
        }

    suspend fun stop(source: Connected, chat: String) = on(source) { SideChats.stop(chat) }

    suspend fun delete(source: Connected, chat: String) = on(source) { SideChats.delete(chat) }

    suspend fun restore(source: Connected, chat: String) = on(source) { SideChats.restore(chat) }
}
