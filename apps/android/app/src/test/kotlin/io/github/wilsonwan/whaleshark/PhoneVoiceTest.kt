package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class PhoneVoiceTest {
    @get:Rule val files = TemporaryFolder()

    @Test
    fun thePlayerOffersRetryWhenItCannotCreateTheSoundFile() = runTest {
        val engine = PhoneSpeech(RuntimeEnvironment.getApplication()).engine
        val voice = PhoneVoice(engine, files.newFile())
        val speakers = FakeSpeakers()
        val player = ReadAloudPlayer(backgroundScope, { speakers }, speakers.turn) { 1.0 }
        player.read(ReadTarget("m", "s", "reply")) { Prepared(listOf("Hello"), voice) }
        testScheduler.runCurrent()
        assertEquals(ReadingPhase.FAILED, player.phase)
        assertTrue(player.canRetry)
        player.stop()
        voice.close()
    }
}
