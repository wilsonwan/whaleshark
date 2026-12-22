package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.onNodeWithText
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationState
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class DictationEngineTest {
    private fun state(vararg cloud: CloudProvider) =
        DictationState("base", emptyList(), false, null, "local", null, cloud.toList())

    @Test
    fun aCloudProviderIsUsedOnlyOnceItHasAKeyAndConsent() {
        val ready = CloudProvider("groq", null, keySet = true, consented = true)
        val keyless = CloudProvider("openai", null, keySet = false, consented = true)
        val unagreed = CloudProvider("xai", null, keySet = true, consented = false)
        val custom = CloudProvider("custom", null, keySet = true, consented = true)
        val all = state(ready, keyless, unagreed, custom)
        assertEquals("groq", dictationEngine("groq", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("openai", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("xai", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("custom", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("groq", state(), engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine(null, all, engines = true))
        assertNull(dictationEngine("groq", all, engines = false))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class VoiceSettingsTest {
    @Test
    fun eachConnectionKeepsItsOwnChoice() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val voice = VoiceSettings(backgroundScope, app)
        voice.choose("m1", "groq")
        voice.choose("m2", LOCAL_ENGINE)
        assertEquals("groq", voice.engine("m1"))
        assertEquals(LOCAL_ENGINE, voice.engine("m3"))
        val stored = app.getSharedPreferences("voice", 0)
        val deadline = System.currentTimeMillis() + 5000
        while (stored.all.size < 2 && System.currentTimeMillis() < deadline) Thread.sleep(10)
        stored.edit().putString("engine.m4", "elsewhere").commit()
        val again = VoiceSettings(null, app)
        runBlocking { again.load() }
        assertEquals(mapOf("m1" to "groq", "m2" to LOCAL_ENGINE), again.engines)
    }

    @Test
    fun aRenamedComputerKeepsItsEngineAlsoBeforeTheLoad() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val stored = app.getSharedPreferences("voice", 0)
        stored.edit().putString("engine.m1", "groq").putString("engine.x", "openai").commit()
        val voice = VoiceSettings(backgroundScope, app)
        voice.rename("m1", "x")
        runBlocking { voice.load() }
        assertEquals(mapOf("x" to "groq"), voice.engines)
        val deadline = System.currentTimeMillis() + 5000
        while ("engine.m1" in stored.all && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertEquals(mapOf("engine.x" to "groq"), stored.all)
        voice.rename("x", "y")
        assertEquals("groq", voice.engine("y"))
        assertEquals(LOCAL_ENGINE, voice.engine("x"))
    }
}

class DictationPageTest : ShellFixture() {
    @Test
    fun withoutAServerThatDictatesThePageSaysWhatToDo() {
        openSettings("dictation")
        awaitTag("dictation-settings")
        compose
            .onNodeWithText("Connect to a server that dictates to choose how it does.")
            .assertExists()
    }
}
