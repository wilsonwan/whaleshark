package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.Locale
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

internal const val NO_RECOGNITION = "Offline speech recognition is unavailable on this phone."
internal const val NO_SPEECH = "No speech was recognised."

internal interface PhoneRecognition {
    fun available(): Boolean

    suspend fun status(): String

    fun open(): PhoneListener
}

internal interface PhoneListener : AutoCloseable {
    fun start(words: PhoneWords)

    fun stop()
}

internal interface PhoneWords {
    fun preview(text: String)

    fun level(value: Float)

    fun finishing()

    fun result(text: String)

    fun failed(message: String)
}

private fun recognitionProblem(error: Int) =
    when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
            "This phone does not support offline speech in its current language."
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
            "The phone’s speech language is not installed for offline use."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
            "Allow microphone access to dictate on this phone."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Speech recognition is busy. Try again."
        SpeechRecognizer.ERROR_AUDIO -> "The phone could not use the microphone."
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
        SpeechRecognizer.ERROR_NO_MATCH -> NO_SPEECH
        else -> "The phone could not recognise speech. Try again."
    }

private fun request(language: Locale) =
    Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language.toLanguageTag())
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)

internal class AndroidRecognition(private val context: Context?) : PhoneRecognition {
    override fun available() =
        try {
            context != null && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
        } catch (_: RuntimeException) {
            false
        }

    private fun create() = SpeechRecognizer.createOnDeviceSpeechRecognizer(checkNotNull(context))

    override fun open(): PhoneListener = AndroidListener(create())

    override suspend fun status(): String {
        if (!available()) return NO_RECOGNITION
        val language = Locale.getDefault()
        val checked = CompletableDeferred<String>()
        val unknown = "Android could not check offline speech for ${language.displayName}."
        val recognizer =
            try {
                create()
            } catch (_: RuntimeException) {
                return NO_RECOGNITION
            }
        try {
            recognizer.checkRecognitionSupport(
                request(language),
                checkNotNull(context).mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        val installed = support.installedOnDeviceLanguages
                        val ready = installed.any {
                            val locale = Locale.forLanguageTag(it)
                            locale.language == language.language &&
                                (locale.country.isEmpty() || locale.country == language.country)
                        }
                        checked.complete(
                            if (ready) "Ready to dictate in ${language.displayName}."
                            else recognitionProblem(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)
                        )
                    }

                    override fun onError(error: Int) {
                        checked.complete(
                            if (error == SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) unknown
                            else recognitionProblem(error)
                        )
                    }
                },
            )
            return withTimeoutOrNull(5.seconds) { checked.await() } ?: unknown
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: RuntimeException) {
            return unknown
        } finally {
            recognizer.destroy()
        }
    }
}

private class AndroidListener(private val recognizer: SpeechRecognizer) : PhoneListener {
    override fun start(words: PhoneWords) {
        recognizer.setRecognitionListener(
            object : RecognitionListener {
                private fun first(results: Bundle?) =
                    results
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()
                        .orEmpty()
                        .trim()

                override fun onPartialResults(partialResults: Bundle?) =
                    words.preview(first(partialResults))

                override fun onResults(results: Bundle?) = words.result(first(results))

                override fun onError(error: Int) = words.failed(recognitionProblem(error))

                override fun onEndOfSpeech() = words.finishing()

                override fun onRmsChanged(rmsdB: Float) =
                    words.level((rmsdB / 10f).coerceIn(0f, 1f))

                override fun onReadyForSpeech(params: Bundle?) = Unit

                override fun onBeginningOfSpeech() = Unit

                override fun onBufferReceived(buffer: ByteArray?) = Unit

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            }
        )
        recognizer.startListening(request(Locale.getDefault()))
    }

    override fun stop() = recognizer.stopListening()

    override fun close() {
        try {
            recognizer.cancel()
        } finally {
            recognizer.destroy()
        }
    }
}
