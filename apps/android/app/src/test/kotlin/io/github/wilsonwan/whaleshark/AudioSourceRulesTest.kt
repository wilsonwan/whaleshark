package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioSourceRulesTest {
    private val storageOrLog =
        Regex(
            """\b(java\.io|java\.nio\.file|File|Files|OutputStream|Writer|SharedPreferences|Room|Bundle|SavedStateHandle|rememberSaveable|Saver|Parcelable|Log|Logger|println|print|printStackTrace|System\.(out|err))\b"""
        )

    @Test
    fun microphoneAndAudioCallsHaveNoStorageSavedStateOrLogging() {
        val paths = listOf("src/main", "../dictation/src/main", "../sessions/src/main")
        val sources =
            paths
                .flatMap { kotlinFiles(File(it)) }
                .filter {
                    it.name.contains("Microphone") ||
                        it.name.contains("Dictation") ||
                        it.name == "Samples.kt" ||
                        it.name == "Recording.kt"
                }
        val required =
            setOf(
                "AndroidMicrophone.kt",
                "Microphone.kt",
                "Samples.kt",
                "Recording.kt",
                "DictationCalls.kt",
            )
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
            )) {
            assertTrue(example, storageOrLog.containsMatchIn(example))
        }
    }
}
