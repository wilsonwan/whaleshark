package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioSourceRulesTest {
    private val storageOrLog =
        Regex(
            """\b(java\.io(?!\.IOException\b)|java\.nio\.file|File|Files|OutputStream|Writer|SharedPreferences|Room|Bundle|SavedStateHandle|rememberSaveable|Saver|Parcelable|Log|Logger|log(?=\s*\()(?!\("the connection ended: \$\{reason\.name\}"\))|println|print|printStackTrace|System\.(out|err))\b"""
        )

    @Test
    fun microphoneAndAudioCallsHaveNoStorageSavedStateOrLogging() {
        val paths =
            listOf(
                "src/main",
                "../dictation/src/main",
                "../sessions/src/main",
                "../protocol/src/main",
                "../connection/src/main",
            )
        val required =
            setOf(
                "AndroidMicrophone.kt",
                "Microphone.kt",
                "Samples.kt",
                "Recording.kt",
                "DictationCalls.kt",
                "Dictation.kt",
                "ProtocolSession.kt",
                "AttachCarrier.kt",
                "MachineConnection.kt",
                "ClientConnection.kt",
            )
        val sources =
            paths
                .flatMap { kotlinFiles(File(it)) }
                .filter {
                    it.name in required ||
                        it.name.contains("Microphone") ||
                        it.name.contains("Dictation")
                }
        assertTrue(sources.map { it.name }.containsAll(required))
        for (file in sources) {
            assertEquals(file.name, null, storageOrLog.find(file.readText())?.value)
        }
    }

    @Test
    fun catchesAudioStorageAndLogging() {
        for (example in
            listOf(
                "File(path)",
                "rememberSaveable { pcm }",
                "Log.i(tag, pcm)",
                "println(samples)",
                "log(pcm)",
            )) {
            assertTrue(example, storageOrLog.containsMatchIn(example))
        }
    }
}
