package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.dictation.PcmMicrophone
import io.github.wilsonwan.whaleshark.dictation.PcmSource

internal class AndroidMicrophone(context: Context, echoCancelled: Boolean = false) :
    Microphone by PcmMicrophone({ rate ->
        openRecorder(
            context,
            rate,
            if (echoCancelled) MediaRecorder.AudioSource.VOICE_COMMUNICATION
            else MediaRecorder.AudioSource.VOICE_RECOGNITION,
        )
    })

private fun openRecorder(context: Context, rate: Int, source: Int): PcmSource {
    if (
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
    )
        throw SecurityException()
    val channel = AudioFormat.CHANNEL_IN_MONO
    val encoding = AudioFormat.ENCODING_PCM_16BIT
    val minimum = AudioRecord.getMinBufferSize(rate, channel, encoding)
    check(minimum > 0)
    val record =
        AudioRecord.Builder()
            .setAudioSource(source)
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(encoding)
                    .setChannelMask(channel)
                    .setSampleRate(rate)
                    .build()
            )
            .setBufferSizeInBytes(maxOf(minimum, rate / 5 * 2))
            .build()
    return object : PcmSource {
        override fun start() {
            check(record.state == AudioRecord.STATE_INITIALIZED && record.sampleRate == rate)
            record.startRecording()
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        }

        override val silenced: Boolean
            get() = record.activeRecordingConfiguration?.isClientSilenced == true

        override fun read(buffer: ShortArray) =
            record.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)

        override fun stop() = record.stop()

        override fun close() = record.release()
    }
}
