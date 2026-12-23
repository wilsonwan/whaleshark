package io.github.wilsonwan.whaleshark

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Bundle
import android.os.PowerManager
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val STOP = "stop"

/** Longer than a paragraph takes. The lock is taken again for each one. */
private val AWAKE = 15.minutes

/**
 * Runs while something is read aloud, so that Android lets it go on when the app is hidden and the
 * phone locked, and shows its controls there. They never show what is read.
 */
class ReadAloudService : Service() {
    private var following: Job? = null
    private lateinit var session: MediaSession
    private lateinit var awake: PowerManager.WakeLock

    private val app
        get() = application as WhalesharkApp

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        val player = app.readAloud.player
        session = MediaSession(this, READING)
        session.setCallback(
            object : MediaSession.Callback() {
                override fun onPlay() = player.resume()

                override fun onPause() = player.pause()

                override fun onSkipToPrevious() = player.back()

                override fun onSkipToNext() = player.forward()

                override fun onStop() = player.stop()

                override fun onCustomAction(action: String, extras: Bundle?) {
                    if (action == STOP) player.stop()
                }
            }
        )
        awake =
            getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Whaleshark:read-aloud")
        awake.setReferenceCounted(false)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) app.readAloud.player.stop()
        if (following == null)
            following =
                app.scope.launch {
                    val player = app.readAloud.player
                    snapshotFlow { Shown(player.phase, player.part, player.parts, player.target) }
                        .collect(::show)
                }
        return START_NOT_STICKY
    }

    private data class Shown(
        val phase: ReadingPhase?,
        val part: Int,
        val parts: Int,
        val target: ReadTarget?,
    )

    private fun show(shown: Shown) {
        val phase = shown.phase ?: return
        val runs = phase == ReadingPhase.PLAYING || phase == ReadingPhase.STARTING
        if (runs) awake.acquire(AWAKE.inWholeMilliseconds) else if (awake.isHeld) awake.release()
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, "Read aloud")
                .putString(MediaMetadata.METADATA_KEY_ARTIST, place(shown.part, shown.parts))
                .build()
        )
        session.setPlaybackState(state(phase))
        session.isActive = true
        try {
            startForeground(
                READ_ALOUD_ID,
                notification(phase, shown.target),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
            )
        } catch (_: IllegalStateException) {
            stopSelf()
        }
    }

    private fun state(phase: ReadingPhase): PlaybackState {
        val kind =
            when (phase) {
                ReadingPhase.STARTING -> PlaybackState.STATE_BUFFERING
                ReadingPhase.PLAYING -> PlaybackState.STATE_PLAYING
                ReadingPhase.PAUSED -> PlaybackState.STATE_PAUSED
                ReadingPhase.FAILED -> PlaybackState.STATE_ERROR
            }
        return PlaybackState.Builder()
            .setActions(
                PlaybackState.ACTION_PLAY or
                    PlaybackState.ACTION_PAUSE or
                    PlaybackState.ACTION_PLAY_PAUSE or
                    PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackState.ACTION_SKIP_TO_NEXT or
                    PlaybackState.ACTION_STOP
            )
            .addCustomAction(STOP, "Stop", R.drawable.ic_stop)
            .setState(kind, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
            .build()
    }

    private fun notification(phase: ReadingPhase, target: ReadTarget?): Notification {
        val place = target?.takeIf { it.session.isNotEmpty() }
        return Notification.Builder(this, READING)
            .setSmallIcon(R.drawable.ic_whale_shark)
            .setContentTitle("Read aloud")
            .setContentText(phase.words)
            .setContentIntent(
                app.watch.notices.tap(place?.let { NoticeDestination(it.machine, it.session) })
            )
            .setOngoing(true)
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken))
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    override fun onDestroy() {
        following?.cancel()
        session.release()
        if (awake.isHeld) awake.release()
        super.onDestroy()
    }
}

/** Keeps the app running, and a connection open, while something is read aloud. */
internal class ReadingHold(
    private val context: Context,
    private val connections: () -> MachineConnections,
) : (MachineConnection?) -> () -> Unit {
    private val service = Intent(context, ReadAloudService::class.java)
    private var holds = 0

    /** What it gives ends the hold. */
    override fun invoke(connection: MachineConnection?): () -> Unit {
        val release = connection?.let { connections().keep(it) }
        if (holds++ == 0)
            try {
                context.startService(service)
            } catch (_: IllegalStateException) {}
        return {
            release?.invoke()
            if (--holds == 0) context.stopService(service)
        }
    }
}

internal fun place(part: Int, parts: Int) = if (parts > 1) "${part + 1} of $parts" else ""
