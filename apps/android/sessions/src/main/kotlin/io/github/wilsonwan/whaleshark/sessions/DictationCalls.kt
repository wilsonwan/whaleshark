package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.addTerm as addTermCall
import io.github.wilsonwan.whaleshark.protocol.removeTerm as removeTermCall
import io.github.wilsonwan.whaleshark.protocol.updateTerm as updateTermCall
import io.github.wilsonwan.whaleshark.protocol.wordList as wordListCall
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class DictationCalls
internal constructor(private val client: SessionClient, private val worker: CoroutineDispatcher) {
    private suspend fun <T> on(source: Connected, call: () -> SessionCall<T>) =
        withContext(worker) {
            if (client.online !== source || "dictation" !in source.features) client.disconnected()
            else {
                val result = client.call(call(), writeOn = source)
                if (result is SessionResult.Failure && result.replyLost)
                    result.copy(message = cutMessage("${result.message} Dictation stopped."))
                else result
            }
        }

    suspend fun subscribe(source: Connected) = on(source) { subscribeDictation() }

    suspend fun begin(
        source: Connected,
        project: String?,
        agent: String?,
        engine: String? = null,
        terms: List<DictationTerm>? = null,
        context: DictationContext? = null,
    ) =
        on(source) {
            val nearby = context?.takeIf { "dictation-corrections" in source.features }
            if ("dictation-engines" in source.features)
                beginDictation(project, agent, engine, terms, nearby)
            else beginDictation(project, agent, context = nearby)
        }

    /** The model to offer a person who speaks [languages], the most used first. */
    suspend fun recommend(source: Connected, languages: List<String>) =
        on(source) { recommendDictation(languages) }

    suspend fun useModel(source: Connected, model: String) =
        on(source) { configureDictation(DictationChange(model = model)) }

    suspend fun recognition(source: Connected, change: DictationChange): SessionResult<Unit> {
        if (
            DICTATION_OPTIONS !in source.features &&
                (change.device == null || change != DictationChange(device = change.device))
        )
            return SessionResult.Failure("Update the server to change recognition settings.")
        return on(source) { configureDictation(change) }
    }

    suspend fun unload(source: Connected) =
        if (DICTATION_OPTIONS in source.features) on(source) { unloadDictation() }
        else SessionResult.Failure("Update the server to unload the model.")

    suspend fun cleanUp(source: Connected, on: Boolean) = on(source) { configureDictation(on) }

    suspend fun setKey(source: Connected, provider: String, key: String) =
        on(source) { setDictationKey(provider, key) }

    /** [address] is the one of the custom provider that the person agreed to. */
    suspend fun consent(
        source: Connected,
        provider: String,
        given: Boolean,
        address: String? = null,
    ) = on(source) { consentDictation(provider, given, address) }

    suspend fun audio(source: Connected, id: String, seq: Long, samples: ShortArray) =
        on(source) {
            val bytes = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
            bytes.asShortBuffer().put(samples)
            dictationAudio(id, seq, Base64.getEncoder().encodeToString(bytes.array()))
        }

    suspend fun skipCleanUp(source: Connected, id: String) = on(source) { skipDictationCleanUp(id) }

    suspend fun finish(source: Connected, id: String) = on(source) { finishDictation(id) }

    suspend fun cancel(source: Connected, id: String) = on(source) { cancelDictation(id) }

    suspend fun download(source: Connected, model: String) = on(source) { downloadDictation(model) }

    suspend fun cancelDownload(source: Connected, model: String) =
        on(source) { cancelDictationDownload(model) }

    suspend fun deleteModel(source: Connected, model: String) =
        on(source) { deleteDictationModel(model) }

    /** The terms of a project, or the person's own without one. */
    suspend fun wordList(source: Connected, project: String?) = on(source) { wordListCall(project) }

    suspend fun addTerm(source: Connected, project: String?, term: String, heardAs: List<String>) =
        on(source) { addTermCall(project, term, heardAs) }

    suspend fun updateTerm(
        source: Connected,
        entry: WordListTerm,
        term: String,
        heardAs: List<String>,
    ) =
        on(source) {
            updateTermCall(
                entry.id,
                term,
                heardAs,
                entry.takeIf { "checked-word-edits" in source.features },
            )
        }

    suspend fun removeTerm(source: Connected, entry: WordListTerm) =
        on(source) {
            removeTermCall(entry.id, entry.takeIf { "checked-word-edits" in source.features })
        }
}
