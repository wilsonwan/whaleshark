package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Takes a tap on a notice or a launcher shortcut and hands it to the screen that is already up, so
 * that one screen opens the session. It shows nothing.
 */
class TapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as WhalesharkApp
        when (intent.action) {
            NEW_SESSION -> app.sharing.startNew()
            SPEAK_SESSION -> if (app.phone.dictationEnabled) app.sharing.startNew(speak = true)
            else -> intent.opening()?.let(app.watch::tap)
        }
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
        )
        finish()
    }
}
