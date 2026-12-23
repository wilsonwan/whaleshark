package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class ReadAloudCalls
internal constructor(private val client: SessionClient, private val worker: CoroutineDispatcher) {
    private suspend fun <T> on(source: Connected, call: () -> SessionCall<T>) =
        withContext(worker) {
            if (client.online !== source || READ_ALOUD !in source.features) client.disconnected()
            else client.call(call(), writeOn = source)
        }

    suspend fun subscribe(source: Connected) = on(source) { subscribeReadAloud() }

    suspend fun download(source: Connected) = on(source) { downloadReadAloud() }

    suspend fun cancelDownload(source: Connected) = on(source) { cancelReadAloudDownload() }

    suspend fun deleteModel(source: Connected) = on(source) { deleteReadAloudModel() }

    suspend fun configure(source: Connected, address: String?) =
        on(source) { configureReadAloud(address) }

    suspend fun setKey(source: Connected, service: String, key: String) =
        on(source) { setReadAloudKey(service, key) }

    suspend fun removeKey(source: Connected, service: String) =
        on(source) { removeReadAloudKey(service) }

    suspend fun consent(source: Connected, service: String, given: Boolean, address: String?) =
        on(source) { consentReadAloud(service, given, address) }

    suspend fun models(source: Connected, service: String) =
        on(source) { readAloudCloudModels(service) }

    suspend fun voices(source: Connected, service: String, model: String?) =
        on(source) { readAloudCloudVoices(service, model) }

    suspend fun start(source: Connected, text: String, voice: ReadingVoice) =
        on(source) { startReading(text, voice) }

    suspend fun next(source: Connected, reading: String) = on(source) { nextPiece(reading) }

    suspend fun stop(source: Connected, reading: String) = on(source) { stopReading(reading) }
}
