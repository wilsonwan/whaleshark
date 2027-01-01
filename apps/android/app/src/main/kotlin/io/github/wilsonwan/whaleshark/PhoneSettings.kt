package io.github.wilsonwan.whaleshark

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.compose.material3.ColorScheme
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

/** How the app looks and starts sessions, including choices that stay on this phone. */
@Stable
internal class PhoneSettings(
    scope: CoroutineScope? = null,
    private val context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val shared: SharedSettings = sharedSettings(scope, context, io),
    val recognition: PhoneRecognition = AndroidRecognition(context),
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
                        if ('/' in id) return@mapNotNull null
                        readTheme(
                                value,
                                saved["$id/terminal"],
                                saved["$id/selection"],
                                saved["$id/syntax"],
                            )
                            ?.let {
                                id to it
                            }
                    }
                    .toMap()
            },
            changeColours(),
        )

    private fun changeColours() =
        ChangeColours.entries.first { it.word == shared[Settings.changesColours] }

    private var sharedColours by mutableStateOf(themes())
    private var lightWallpaper by mutableStateOf(WallpaperChoice())
    private var darkWallpaper by mutableStateOf(WallpaperChoice())
    private var lightWallpaperChosen = false
    private var darkWallpaperChosen = false

    val colours: ColourThemes
        get() {
            val light = lightWallpaper.active
            val dark = darkWallpaper.active
            if (light == null && dark == null) return sharedColours
            return sharedColours.copy(lightOverride = light, darkOverride = dark)
        }

    fun wallpaper(dark: Boolean) = if (dark) darkWallpaper else lightWallpaper

    fun refreshWallpaper(scheme: (Boolean) -> ColorScheme? = { context?.wallpaperScheme(it) }) {
        lightWallpaper = lightWallpaper.copy(palette = wallpaperPalette(false, scheme))
        darkWallpaper = darkWallpaper.copy(palette = wallpaperPalette(true, scheme))
    }

    fun chooseWallpaper(dark: Boolean) = useWallpaper(dark, true)

    private fun useWallpaper(dark: Boolean, selected: Boolean) {
        if (dark) {
            darkWallpaperChosen = true
            darkWallpaper = darkWallpaper.copy(selected = selected)
        } else {
            lightWallpaperChosen = true
            lightWallpaper = lightWallpaper.copy(selected = selected)
        }
        store.save { putBoolean(if (dark) WALLPAPER_DARK else WALLPAPER_LIGHT, selected) }
    }

    fun chooseColour(dark: Boolean, id: String) {
        useWallpaper(dark, false)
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

    var returnKey by mutableStateOf(shared[Settings.returnKey])
        private set

    var openAtLastMessage by mutableStateOf(shared[Settings.openAtLastMessage])
        private set

    var showSkillsInSlash by mutableStateOf(shared[Settings.showSkillsInSlash])
        private set

    var dictateOnPhone by mutableStateOf(false)
        private set

    private var destinationChosen = false

    fun dictateOnPhone(selected: Boolean) {
        destinationChosen = true
        dictateOnPhone = selected
        store.save { putBoolean(DICTATE_ON_PHONE, selected) }
    }

    var dictationEnabled by mutableStateOf(shared[Settings.dictationEnabled])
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
        refreshWallpaper()
        shared.onChange { name ->
            when (name) {
                Settings.lightTheme.name ->
                    sharedColours = sharedColours.copy(light = shared[Settings.lightTheme])
                Settings.darkTheme.name ->
                    sharedColours = sharedColours.copy(dark = shared[Settings.darkTheme])
                Settings.changesColours.name ->
                    sharedColours = sharedColours.copy(changes = changeColours())
                Settings.changesStart.name -> changesStart = shared[Settings.changesStart]
                Settings.issueFilters.name -> issueFilters = shared[Settings.issueFilters]
                Settings.pullRequestFilters.name ->
                    pullRequestFilters = shared[Settings.pullRequestFilters]
                Settings.theme.name -> showTheme()
                Settings.askArchive.name -> askArchive = shared[Settings.askArchive]
                Settings.waitForEnd.name -> waitForEnd = shared[Settings.waitForEnd]
                Settings.returnKey.name -> returnKey = shared[Settings.returnKey]
                Settings.openAtLastMessage.name ->
                    openAtLastMessage = shared[Settings.openAtLastMessage]
                Settings.showSkillsInSlash.name ->
                    showSkillsInSlash = shared[Settings.showSkillsInSlash]
                Settings.dictationEnabled.name ->
                    dictationEnabled = shared[Settings.dictationEnabled]
                Settings.snoozeTimes.name -> snoozeTimes = shared[Settings.snoozeTimes]
                Settings.fetchFirst.name -> fetchBeforeWorktree = shared[Settings.fetchFirst]
                else -> if (name.startsWith("colourTheme/")) sharedColours = themes()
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

    private class Stored(
        val onPhone: Boolean?,
        val fetch: Boolean?,
        val theme: String?,
        val fullScreen: Boolean,
        val steps: Boolean,
        val lightWallpaper: Boolean,
        val darkWallpaper: Boolean,
    )

    suspend fun load() {
        shared.load()
        val stored =
            store.read {
                if (it.contains(FORMER_ICON)) it.edit { remove(FORMER_ICON) }
                Stored(
                    onPhone =
                        if (it.contains(DICTATE_ON_PHONE)) it.getBoolean(DICTATE_ON_PHONE, false)
                        else null,
                    fetch = if (it.contains(FETCH)) it.getBoolean(FETCH, true) else null,
                    theme = it.getString(THEME, null),
                    fullScreen = it.getBoolean(FULL_SCREEN_SESSIONS, false),
                    steps = it.getBoolean(PROJECT_STEPS, false),
                    lightWallpaper = it.getBoolean(WALLPAPER_LIGHT, false),
                    darkWallpaper = it.getBoolean(WALLPAPER_DARK, false),
                )
            } ?: return
        var firstLoad = false
        shared.moveEarlier("phone") {
            firstLoad = true
            this[Settings.fetchFirst] = stored.fetch
            this[Settings.theme] = Theme.entries.find { it.name == stored.theme }?.word
        }
        if (!destinationChosen) {
            if (stored.onPhone != null) dictateOnPhone = stored.onPhone
            else
                dictateOnPhone(
                    firstLoad &&
                        shared[Settings.dictationWith] == null &&
                        freshInstallation() &&
                        recognition.available()
                )
        }
        loaded = true
        if (!fullScreenChosen) fullScreenSessions = stored.fullScreen
        if (!projectStepsChosen) projectSteps = stored.steps
        if (!lightWallpaperChosen)
            lightWallpaper = lightWallpaper.copy(selected = stored.lightWallpaper)
        if (!darkWallpaperChosen)
            darkWallpaper = darkWallpaper.copy(selected = stored.darkWallpaper)
    }

    private fun freshInstallation(): Boolean {
        val app = context ?: return false
        val info =
            app.packageManager.getPackageInfo(
                app.packageName,
                PackageManager.PackageInfoFlags.of(0),
            )
        return info.firstInstallTime == info.lastUpdateTime
    }

    fun choose(theme: Theme) {
        shared[Settings.theme] = theme.word
        if (!loaded) keepColours()
    }

    fun waitForEnd(wait: Boolean) {
        shared[Settings.waitForEnd] = wait
    }

    fun returnKey(key: String) {
        shared[Settings.returnKey] = key
    }

    fun openAtLastMessage(open: Boolean) {
        shared[Settings.openAtLastMessage] = open
    }

    fun showSkillsInSlash(show: Boolean) {
        shared[Settings.showSkillsInSlash] = show
    }

    fun dictationEnabled(enabled: Boolean) {
        shared[Settings.dictationEnabled] = enabled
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
        const val DICTATE_ON_PHONE = "dictate-on-phone"
        const val FETCH = "fetch-before-worktree"
        const val FULL_SCREEN_SESSIONS = "full-screen-sessions"
        const val PROJECT_STEPS = "project-steps"
        const val WALLPAPER_LIGHT = "wallpaper-light"
        const val WALLPAPER_DARK = "wallpaper-dark"
        const val THEME = "theme"
    }
}

internal val LocalPhoneSettings = staticCompositionLocalOf { PhoneSettings() }

internal fun Context.colourThemes() =
    (applicationContext as? WhalesharkApp)?.phone?.colours ?: ColourThemes()
