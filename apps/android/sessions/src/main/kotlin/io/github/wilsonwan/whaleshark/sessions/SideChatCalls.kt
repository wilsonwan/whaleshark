package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.COMPOSER_REFERENCES
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.protocol.REPLACE_SIDE_CHAT
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHATS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_KEYS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_LIST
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

    suspend fun list(source: Connected, session: String, archived: Boolean = false) =
        if (SIDE_CHAT_LIST !in source.features)
            SessionResult.Failure("Update the server to list side chats.")
        else on(source) { SideChats.list(session, archived) }

    suspend fun find(source: Connected, query: String) =
        withContext(worker) {
            if (client.online !== source || COMPOSER_REFERENCES !in source.features)
                client.disconnected()
            else client.call(SideChats.find(query), writeOn = source)
        }

    suspend fun open(
        source: Connected,
        session: String,
        replace: String? = null,
        check: String? = null,
        create: Boolean = false,
        chat: String? = null,
    ) =
        if ((create || chat != null) && SIDE_CHAT_LIST !in source.features)
            SessionResult.Failure("Update the server to choose a side chat.")
        else if (replace != null && REPLACE_SIDE_CHAT !in source.features)
            SessionResult.Failure("Update the server to replace a side chat.")
        else
            on(source) {
                SideChats.open(
                    session,
                    replace,
                    check.takeIf { SIDE_CHAT_KEYS in source.features },
                    create,
                    chat,
                )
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
