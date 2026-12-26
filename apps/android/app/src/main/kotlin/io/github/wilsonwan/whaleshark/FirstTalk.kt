package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationDownload
import io.github.wilsonwan.whaleshark.protocol.DictationModel
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.ReadAloudModel
import io.github.wilsonwan.whaleshark.protocol.SPEECH_RECOMMENDATION
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Locale
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** What a press on the microphone or on voice still needs before it can start. */
internal enum class TalkNeeds(val model: Boolean, val voice: Boolean) {
    MODEL(true, false),
    VOICE(false, true),
    BOTH(true, true),
}

/** How many bytes of a download are there. */
internal data class Arriving(val done: Long, val total: Long)

private val DictationDownload.arriving
    get() = state == "downloading" || state == "ready"

private class Coming(val download: DictationDownload, val bytes: Long) {
    val received
        get() =
            when (download.state) {
                "ready" -> bytes
                "downloading" -> download.received
                else -> 0
            }
}

/** The languages of the phone, the first one first. */
internal fun spokenLanguages(): List<String> {
    val chosen = android.os.LocaleList.getDefault()
    return List(chosen.size()) { chosen[it] }
        .ifEmpty { listOf(Locale.getDefault()) }
        .map { it.toLanguageTag() }
}

/**
 * Gets what a first dictation or voice conversation lacks. Downloads go on when nobody waits for
 * them any more. Use it on the main thread.
 *
 * With [joins], a download that already runs is waited for from the start. [ready] is called once
 * everything is there.
 */
@Stable
internal class FirstTalk(
    val owner: Dictated,
    private val machine: MachineSessions,
    private val connection: Connected,
    val conversation: Boolean,
    val needs: TalkNeeds,
    private val speech: () -> DictationState?,
    private val reader: () -> ReadAloudModel?,
    joins: Boolean = true,
    private val ready: (FirstTalk) -> Unit,
) {
    private val calls = machine.actions.dictation
    private val began = speech()?.let { it.models.find { model -> model.id == it.model } }
    private val beganWith = owner.machine.dictationEngine()
    private val cloud =
        owner.machine.dictationMachine(true)?.let { selected ->
            selected.connection
                ?.takeIf { "dictation-engines" in it.features }
                ?.let {
                    SpeechOn(selected, it, owner.machine.scope)
                }
        }
    private val separateCloud = cloud?.takeIf { needs.model && it.sessions !== machine }
    private val cloudState
        get() = if (cloud?.sessions === machine) speech() else separateCloud?.state

    private var settled by mutableStateOf(!needs.model || began?.download?.state == "downloading")
    private var suits by mutableStateOf(began?.id)
    private var pickedWay by mutableStateOf<DictateWith?>(null)
    private var pickedService by mutableStateOf<String?>(null)
    private var chose by mutableStateOf(false)
    private var wanted by mutableStateOf(false)
    private var asking by mutableStateOf(false)
    private var refused by mutableStateOf<String?>(null)
    private var wereComing = false

    val name
        get() =
            if (way == DictateWith.CLOUD) cloud?.sessions?.name ?: machine.name else machine.name

    /** The model offered, or null until the server said which one suits. */
    val model: DictationModel?
        get() = if (settled) find(suits) ?: find(began?.id) else null

    val recommended
        get() = model != null && model?.id == suits

    val voice
        get() = if (needs.voice) reader() else null

    /** The services that need no more than a key and consent. */
    val services: List<CloudProvider>
        get() =
            if (!needs.model) emptyList()
            else
                cloudState
                    ?.let { state ->
                        state.cloud.filter {
                            it.id != "custom" || it.model != null && state.customAddress != null
                        }
                    }
                    .orEmpty()

    val cloudFirst
        get() = beganWith != LOCAL_ENGINE || settled && suits == null

    val way
        get() =
            when {
                services.isEmpty() -> DictateWith.MODEL
                else -> pickedWay ?: if (cloudFirst) DictateWith.CLOUD else DictateWith.MODEL
            }

    val service: CloudProvider?
        get() =
            services.find { it.id == pickedService }
                ?: services.find { it.id == beganWith }
                ?: services.find { it.keySet }
                ?: services.firstOrNull()

    val address
        get() = cloudState?.customAddress.takeIf { service?.id == "custom" }

    private val coming
        get() = buildList {
            if (needs.model && way == DictateWith.MODEL)
                model?.let { add(Coming(it.download, it.bytes)) }
            voice?.let { add(Coming(it.download, it.bytes)) }
        }

    private val failed
        get() = coming.firstNotNullOfOrNull {
            it.download.message.takeIf { _ -> it.download.state == "failed" }
        }

    val failure
        get() = (refused ?: failed.takeIf { !asking })?.dictationMessage()

    /** Whether an answer of the server is awaited before anything can be pressed. */
    val waiting
        get() = !settled || asking || way == DictateWith.MODEL && needs.model && model == null

    val downloading: Arriving?
        get() =
            coming
                .takeIf { wanted && !asking && failed == null && it.isNotEmpty() }
                ?.let { all -> Arriving(all.sumOf { it.received }, all.sumOf { it.bytes }) }

    /** Whether the button downloads something, and does not only allow it. */
    val downloads: Boolean
        get() = coming.isNotEmpty()

    init {
        wereComing = allComing()
        wanted = joins && settled && wereComing
        if (!settled) machine.scope.launch { recommend() }
    }

    private val cloudWatch = separateCloud?.let { server ->
        owner.machine.scope.launch {
            launch {
                server.sessions.link.state.first { it !== server.connection }
                val controller = owner.machine.dictation
                if (controller.firstTalk === this@FirstTalk) {
                    owner.failure =
                        "Lost the connection to ${server.sessions.name}. Dictation stopped."
                            .dictationMessage()
                    controller.closeFirstTalk(owner)
                }
            }
            launch { server.listen(::look) }
            server.follow()
            look()
        }
    }

    fun close() {
        cloudWatch?.cancel()
    }

    private fun find(id: String?) = speech()?.models?.find { it.id == id }

    private suspend fun recommend() {
        if (SPEECH_RECOMMENDATION in connection.features) {
            val reply = calls.recommend(connection, spokenLanguages())
            if (reply is SessionResult.Success) suits = reply.value.model
        }
        settled = true
    }

    private fun allComing() = coming.isNotEmpty() && coming.all { it.download.arriving }

    fun choose(way: DictateWith) {
        pickedWay = way
        refused = null
    }

    fun choose(service: String) {
        pickedService = service
        refused = null
    }

    /** Looks again at what is there, after the server said that something changed. */
    fun look() {
        val areComing = allComing()
        if (wereComing && !areComing) wanted = false
        wereComing = areComing
        if (wanted && !asking && modelThere() && voiceThere()) ready(this)
    }

    private fun modelThere() =
        when {
            !needs.model -> true
            way == DictateWith.CLOUD -> chose && service?.usable() == true
            else -> model?.let { it.download.state == "ready" && speech()?.model == it.id } == true
        }

    private fun voiceThere() = !needs.voice || voice?.download?.state == "ready"

    /** Gets everything that is missing. The [key] is the one typed for the cloud service. */
    fun get(settings: VoiceSettings, key: String? = null) {
        if (waiting) return
        refused = null
        asking = true
        wanted = true
        machine.scope.launch {
            val problem = getModel(settings, key) ?: getVoice()
            asking = false
            wereComing = allComing()
            if (problem != null) {
                wanted = false
                refused = problem
            } else look()
        }
    }

    private suspend fun getModel(settings: VoiceSettings, key: String?): String? {
        if (!needs.model) return null
        if (way == DictateWith.CLOUD) return service?.let { allow(it, settings, key) }
        val model = model ?: return null
        if (beganWith != LOCAL_ENGINE) settings.chooseModel()
        if (speech()?.model != model.id)
            calls.useModel(connection, model.id).problem()?.let {
                return it
            }
        return if (model.download.arriving) null else calls.download(connection, model.id).problem()
    }

    private suspend fun allow(
        service: CloudProvider,
        settings: VoiceSettings,
        key: String?,
    ): String? {
        val server = checkNotNull(cloud)
        val address = address
        if (key != null)
            server.calls.setKey(server.connection, service.id, key).problem()?.let {
                return it
            }
        if (!service.consented)
            server.calls.consent(server.connection, service.id, true, address).problem()?.let {
                return it
            }
        settings.chooseCloud(service.id)
        chose = true
        return null
    }

    private suspend fun getVoice(): String? {
        val voice = voice ?: return null
        return if (voice.download.arriving) null
        else machine.actions.readAloud.download(connection).problem()
    }

    fun cancel() {
        wanted = false
        machine.scope.launch {
            val model = model.takeIf { needs.model && it?.download?.state == "downloading" }
            val voice = voice?.takeIf { it.download.state == "downloading" }
            refused = coroutineScope {
                val first = async {
                    model?.let { calls.cancelDownload(connection, it.id).problem() }
                }
                val second = async {
                    voice?.let { machine.actions.readAloud.cancelDownload(connection).problem() }
                }
                first.await() ?: second.await()
            }
        }
    }

    private fun SessionResult<*>.problem() = (this as? SessionResult.Failure)?.message
}
