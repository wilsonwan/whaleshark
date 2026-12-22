package io.github.wilsonwan.whaleshark

import android.app.UiModeManager
import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

internal enum class Theme(val label: String, val night: Int) {
    SYSTEM("System", UiModeManager.MODE_NIGHT_AUTO),
    LIGHT("Light", UiModeManager.MODE_NIGHT_NO),
    DARK("Dark", UiModeManager.MODE_NIGHT_YES),
}

/** Settings that live on this phone only. */
@Stable
internal class PhoneSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("phone", scope, context, io)
    private val modes = context?.getSystemService(UiModeManager::class.java)

    var theme by mutableStateOf(Theme.SYSTEM)
        private set

    private var themeChosen = false

    var fetchBeforeWorktree by mutableStateOf(true)
        private set

    private var fetchChosen = false

    /** Whether an open session covers the tab bar on a phone, instead of sitting above it. */
    var fullScreenSessions by mutableStateOf(false)
        private set

    private var fullScreenChosen = false

    suspend fun load() {
        val (fetch, theme, fullScreen) =
            store.read {
                if (it.contains(FORMER_ICON)) it.edit { remove(FORMER_ICON) }
                Triple(
                    it.getBoolean(FETCH, true),
                    it.getString(THEME, null),
                    it.getBoolean(FULL_SCREEN_SESSIONS, false),
                )
            } ?: return
        if (!fetchChosen) fetchBeforeWorktree = fetch
        if (!fullScreenChosen) fullScreenSessions = fullScreen
        if (!themeChosen) Theme.entries.find { it.name == theme }?.let { this.theme = it }
    }

    /** The system keeps the choice and recreates the screen in the chosen colours. */
    fun choose(theme: Theme) {
        themeChosen = true
        this.theme = theme
        modes?.setApplicationNightMode(theme.night)
        store.save { putString(THEME, theme.name) }
    }

    fun fetchBeforeWorktree(fetch: Boolean) {
        fetchChosen = true
        fetchBeforeWorktree = fetch
        store.save { putBoolean(FETCH, fetch) }
    }

    fun fullScreenSessions(fullScreen: Boolean) {
        fullScreenChosen = true
        fullScreenSessions = fullScreen
        store.save { putBoolean(FULL_SCREEN_SESSIONS, fullScreen) }
    }

    private companion object {
        /** A choice that earlier versions stored. */
        const val FORMER_ICON = "session-icon"
        const val FETCH = "fetch-before-worktree"
        const val FULL_SCREEN_SESSIONS = "full-screen-sessions"
        const val THEME = "theme"
    }
}

internal val LocalPhoneSettings = staticCompositionLocalOf { PhoneSettings() }
