package io.github.wilsonwan.whaleshark

import android.app.UiModeManager
import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.saved.KeptFilter
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.theme.ChangeColours
import io.github.wilsonwan.whaleshark.theme.ColourThemes
import io.github.wilsonwan.whaleshark.theme.readTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

internal enum class Theme(val label: String, val night: Int) {
    SYSTEM("System", UiModeManager.MODE_NIGHT_AUTO),
    LIGHT("Light", UiModeManager.MODE_NIGHT_NO),
    DARK("Dark", UiModeManager.MODE_NIGHT_YES);

    val word = name.lowercase()
}

/** How the app looks and starts sessions, which the person's other devices share. */
@Stable
internal class PhoneSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val shared: SharedSettings = sharedSettings(scope, context, io),
) {
    private val store = OrderedPreferences("phone", scope, context, io)
    private val modes = context?.getSystemService(UiModeManager::class.java)

    var issueFilters by mutableStateOf(shared[Settings.issueFilters])
        private set

    var pullRequestFilters by mutableStateOf(shared[Settings.pullRequestFilters])
        private set

    fun keepFilters(tab: ForgeTab, items: List<KeptFilter>) {
        require(tab != ForgeTab.RUNS)
        shared[if (tab == ForgeTab.ISSUES) Settings.issueFilters else Settings.pullRequestFilters] =
            items
    }

    private fun themes() =
        ColourThemes(
            shared[Settings.lightTheme],
            shared[Settings.darkTheme],
            shared.colourThemes.let { saved ->
                saved
                    .mapNotNull { (id, value) ->
                        readTheme(value, saved["$id/terminal"])?.let { id to it }
                    }
                    .toMap()
            },
            changeColours(),
        )

    private fun changeColours() =
        ChangeColours.entries.first { it.word == shared[Settings.changesColours] }

    var colours by mutableStateOf(themes())
        private set

    fun chooseColour(dark: Boolean, id: String) {
        shared[if (dark) Settings.darkTheme else Settings.lightTheme] = id
    }

    fun choose(changes: ChangeColours) {
        shared[Settings.changesColours] = changes.word
    }

    var changesStart by mutableStateOf(shared[Settings.changesStart])
        private set

    fun startChanges(start: String) {
        shared[Settings.changesStart] = start
    }

    var theme by mutableStateOf(Theme.SYSTEM)
        private set

    var askArchive by mutableStateOf(Settings.askArchive.initial)
        private set

    var waitForEnd by mutableStateOf(false)
        private set

    var snoozeTimes by mutableStateOf(shared[Settings.snoozeTimes])
        private set

    var fetchBeforeWorktree by mutableStateOf(true)
        private set

    /**
     * Whether an open session covers the tab bar on a phone, instead of sitting above it. It stays
     * on this phone.
     */
    var fullScreenSessions by mutableStateOf(false)
        private set

    /**
     * Whether the chats of projects show what their coordinators think and do. It stays on this
     * phone.
     */
    var projectSteps by mutableStateOf(false)
        private set

    private var fullScreenChosen = false
    private var projectStepsChosen = false
    private var loaded = false

    init {
        shared.onChange { name ->
            when (name) {
                Settings.lightTheme.name ->
                    colours = colours.copy(light = shared[Settings.lightTheme])
                Settings.darkTheme.name -> colours = colours.copy(dark = shared[Settings.darkTheme])
                Settings.changesColours.name -> colours = colours.copy(changes = changeColours())
                Settings.changesStart.name -> changesStart = shared[Settings.changesStart]
                Settings.issueFilters.name -> issueFilters = shared[Settings.issueFilters]
                Settings.pullRequestFilters.name ->
                    pullRequestFilters = shared[Settings.pullRequestFilters]
                Settings.theme.name -> showTheme()
                Settings.askArchive.name -> askArchive = shared[Settings.askArchive]
                Settings.waitForEnd.name -> waitForEnd = shared[Settings.waitForEnd]
                Settings.snoozeTimes.name -> snoozeTimes = shared[Settings.snoozeTimes]
                Settings.fetchFirst.name -> fetchBeforeWorktree = shared[Settings.fetchFirst]
                else -> if (name.startsWith("colourTheme/")) colours = themes()
            }
        }
    }

    private fun showTheme() {
        val next = Theme.entries.first { it.word == shared[Settings.theme] }
        if (next == theme) return
        theme = next
        if (loaded) keepColours()
    }

    /** Android keeps the choice for the next launch. */
    private fun keepColours() = modes?.setApplicationNightMode(theme.night)

    suspend fun load() {
        shared.load()
        var steps = false
        val (fetch, theme, fullScreen) =
            store.read {
                if (it.contains(FORMER_ICON)) it.edit { remove(FORMER_ICON) }
                steps = it.getBoolean(PROJECT_STEPS, false)
                Triple(
                    if (it.contains(FETCH)) it.getBoolean(FETCH, true) else null,
                    it.getString(THEME, null),
                    it.getBoolean(FULL_SCREEN_SESSIONS, false),
                )
            } ?: return
        shared.moveEarlier("phone") {
            this[Settings.fetchFirst] = fetch
            this[Settings.theme] = Theme.entries.find { it.name == theme }?.word
        }
        loaded = true
        if (!fullScreenChosen) fullScreenSessions = fullScreen
        if (!projectStepsChosen) projectSteps = steps
    }

    fun choose(theme: Theme) {
        shared[Settings.theme] = theme.word
        if (!loaded) keepColours()
    }

    fun waitForEnd(wait: Boolean) {
        shared[Settings.waitForEnd] = wait
    }

    fun fetchBeforeWorktree(fetch: Boolean) {
        shared[Settings.fetchFirst] = fetch
    }

    fun fullScreenSessions(fullScreen: Boolean) {
        fullScreenChosen = true
        fullScreenSessions = fullScreen
        store.save { putBoolean(FULL_SCREEN_SESSIONS, fullScreen) }
    }

    fun projectSteps(show: Boolean) {
        projectStepsChosen = true
        projectSteps = show
        store.save { putBoolean(PROJECT_STEPS, show) }
    }

    private companion object {
        /** A choice that earlier versions stored. */
        const val FORMER_ICON = "session-icon"
        const val FETCH = "fetch-before-worktree"
        const val FULL_SCREEN_SESSIONS = "full-screen-sessions"
        const val PROJECT_STEPS = "project-steps"
        const val THEME = "theme"
    }
}

internal val LocalPhoneSettings = staticCompositionLocalOf { PhoneSettings() }

internal fun Context.colourThemes() =
    (applicationContext as? WhalesharkApp)?.phone?.colours ?: ColourThemes()
