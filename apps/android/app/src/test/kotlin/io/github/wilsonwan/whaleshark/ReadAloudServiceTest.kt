package io.github.wilsonwan.whaleshark

import android.app.Notification
import android.media.session.MediaController
import android.media.session.MediaSession
import android.os.Looper
import androidx.compose.runtime.snapshots.Snapshot
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val SECRET = "The answer nobody else may see."

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class ReadAloudServiceTest {
    private val app = RuntimeEnvironment.getApplication() as ScriptedApp
    private val player = app.readAloud.player

    private val voice =
        object : Voice {
            override fun say(text: String) =
                object : Utterance {
                    override suspend fun next() = Sound(ShortArray(1000), 1000)
                }
        }

    private fun settle() {
        Snapshot.sendApplyNotifications()
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun read() {
        player.read(ReadTarget("m", "s", "a")) {
            Prepared(
                listOf(SECRET, SECRET),
                voice,
                ReadingHold(app) { error("No connection is kept") }(null),
            )
        }
        settle()
    }

    @Test
    fun itRunsForAsLongAsSomethingIsRead() {
        read()
        val service = ReadAloudService::class.java.name
        assertEquals(service, shadowOf(app).nextStartedService.component?.className)
        assertNull(shadowOf(app).nextStoppedService)
        player.stop()
        assertEquals(service, shadowOf(app).nextStoppedService.component?.className)
    }

    @Test
    fun theLockScreenShowsWhereItIsAndNeverWhatIsRead() {
        read()
        val service =
            Robolectric.buildService(ReadAloudService::class.java).create().startCommand(0, 1)
        settle()
        val shown = shadowOf(service.get())
        fun words() =
            shown.lastForegroundNotification.extras.getCharSequence(Notification.EXTRA_TEXT)
        assertEquals("Reading aloud", words())
        player.pause()
        settle()
        assertEquals("Paused", words())
        val extras = shown.lastForegroundNotification.extras
        assertEquals("Read aloud", extras.getCharSequence(Notification.EXTRA_TITLE))
        assertFalse(SECRET in extras.keySet().joinToString { "${extras.getCharSequence(it)}" })
        val token =
            extras.getParcelable(Notification.EXTRA_MEDIA_SESSION, MediaSession.Token::class.java)
        assertNotNull(MediaController(app, checkNotNull(token)))
        service.destroy()
    }
}
