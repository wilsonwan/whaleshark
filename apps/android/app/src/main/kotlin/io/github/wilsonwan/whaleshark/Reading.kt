package io.github.wilsonwan.whaleshark

import android.content.Context
import android.graphics.Typeface
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

internal enum class ReaderMode(val label: String, val explanation: String) {
    MINIMAL(
        "Minimal",
        "Show your messages, final answers and failures. Open the steps when you need them.",
    ),
    BALANCED("Balanced", "Show progress updates and group related steps together."),
    FULL("Full", "Show progress updates, tool calls and reasoning in order."),
}

/** A size on top of the text size the phone asks for. */
internal enum class TextSize(val label: String, val scale: Float) {
    SMALLER("Smaller", 0.9f),
    NORMAL("Normal", 1f),
    LARGER("Larger", 1.15f),
    LARGEST("Largest", 1.3f),
}

/** Monospaced families every Android phone has. */
internal enum class CodeFont(val label: String, val typeface: Typeface) {
    MONOSPACE("Monospace", Typeface.MONOSPACE),
    TYPEWRITER("Typewriter", Typeface.create("serif-monospace", Typeface.NORMAL));

    val family = FontFamily(typeface)
}

/** The places after Sessions, which stays first and shown, in the order the person chose. */
internal fun placesIn(order: List<Place>, hidden: Set<Place>): List<Place> {
    val others = order.filter { it != Place.SESSIONS }.distinct()
    val complete = others + Place.entries.filter { it != Place.SESSIONS && it !in others }
    return listOf(Place.SESSIONS) + complete.filter { it !in hidden }
}

/** What the person's other devices call a place, and whether they show it. */
private val sharedPlaces =
    mapOf(
        Place.FORGE to Settings.sidebarForge,
        Place.BOTS to Settings.sidebarBots,
        Place.AUTOMATIONS to Settings.sidebarAutomations,
    )

/** The places that only this phone hides. */
private val ownPlaces = setOf(Place.USAGE, Place.MISSIONS)

private val Place.word
    get() = name.lowercase()

/**
 * How text reads, which stays on this phone, and which places the bar shows, which the person's
 * other devices share. Usage and Projects are hidden for this phone only.
 */
@Stable
internal class ReadingSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val shared: SharedSettings = sharedSettings(scope, context, io),
) {
    private val store = OrderedPreferences("reading", scope, context, io)

    var mode by mutableStateOf(ReaderMode.BALANCED)
        private set

    var foldReports by mutableStateOf(false)
        private set

    var messages by mutableStateOf(TextSize.NORMAL)
        private set

    var code by mutableStateOf(TextSize.NORMAL)
        private set

    var font by mutableStateOf(CodeFont.MONOSPACE)
        private set

    /** Every place but Sessions, in order. */
    var order by mutableStateOf(Place.entries.filter { it != Place.SESSIONS })
        private set

    var pinnedFolders by mutableStateOf(shared[Settings.pinnedFolders])
        private set

    var folderOrderMode by mutableStateOf(shared[Settings.folderOrderMode])
        private set

    var sessionPinOrder by mutableStateOf(shared[Settings.sessionPinOrder])
        private set

    fun arrangeSessions(keys: List<String>): Boolean {
        if (!Settings.canOrderSessions(keys)) return false
        shared[Settings.sessionPinOrder] = keys
        return shared[Settings.sessionPinOrder] == keys
    }

    var folderOrder by mutableStateOf(shared[Settings.folderOrder])
        private set

    fun automaticFolders() {
        shared[Settings.folderOrderMode] = "automatic"
    }

    /** Goes back to the order that was arranged before. */
    fun manualFolders() {
        shared[Settings.folderOrderMode] = "manual"
    }

    fun correctFolders(order: List<String>) {
        if (Settings.canOrder(order)) shared.correct(Settings.folderOrder, order)
    }

    fun arrangeFolders(order: List<String>): Boolean {
        if (!Settings.canOrder(order)) return false
        shared[Settings.folderOrder] = order
        shared[Settings.folderOrderMode] = "manual"
        return true
    }

    fun setPins(pins: List<String>) {
        shared[Settings.pinnedFolders] = pins
    }

    var hidden by mutableStateOf(emptySet<Place>())
        private set

    val places
        get() = placesIn(order, hidden)

    private var changed = false

    init {
        shared.onChange { name ->
            if (name == Settings.pinnedFolders.name) pinnedFolders = shared[Settings.pinnedFolders]
            if (name == Settings.sessionPinOrder.name)
                sessionPinOrder = shared[Settings.sessionPinOrder]
            if (name == Settings.folderOrder.name) folderOrder = shared[Settings.folderOrder]
            if (name == Settings.folderOrderMode.name)
                folderOrderMode = shared[Settings.folderOrderMode]
            if (name == Settings.sidebarOrder.name) showOrder()
            sharedPlaces.entries
                .find { it.value.name == name }
                ?.let { (place, shown) -> setHidden(place, !shared[shown]) }
        }
    }

    private fun showOrder() {
        val places =
            shared[Settings.sidebarOrder].mapNotNull { word ->
                Place.entries.find { it.word == word }
            }
        order = placesIn(places, emptySet()).drop(1)
    }

    private fun setHidden(place: Place, hide: Boolean) {
        hidden = if (hide) hidden + place else hidden - place
    }

    suspend fun load() {
        shared.load()
        val stored = store.read { it.all } ?: return
        val hiddenPlaces = (stored[HIDDEN] as? String)?.let(::places).orEmpty()
        shared.moveEarlier("reading") {
            this[Settings.sidebarOrder] = (stored[ORDER] as? String)?.let(::places)?.map { it.word }
            for ((place, shown) in sharedPlaces) if (place in hiddenPlaces) this[shown] = false
        }
        if (changed) return
        foldReports = stored[FOLD_REPORTS] == true
        mode = ReaderMode.entries.find { it.label == stored[MODE] } ?: ReaderMode.BALANCED
        TextSize.entries.find { it.name == stored[MESSAGES] }?.let { messages = it }
        TextSize.entries.find { it.name == stored[CODE] }?.let { code = it }
        CodeFont.entries.find { it.name == stored[FONT] }?.let { font = it }
        for (place in ownPlaces) setHidden(place, place in hiddenPlaces)
    }

    private fun places(names: String) =
        names.split(',').mapNotNull { name ->
            Place.entries.find { it.name == name && it != Place.SESSIONS }
        }

    fun mode(choice: ReaderMode) {
        mode = choice
        save { putString(MODE, choice.label) }
    }

    fun foldReports(value: Boolean) {
        foldReports = value
        save { putBoolean(FOLD_REPORTS, value) }
    }

    fun messages(size: TextSize) {
        messages = size
        save { putString(MESSAGES, size.name) }
    }

    fun code(size: TextSize) {
        code = size
        save { putString(CODE, size.name) }
    }

    fun font(font: CodeFont) {
        this.font = font
        save { putString(FONT, font.name) }
    }

    fun show(place: Place, shown: Boolean) {
        val setting = sharedPlaces[place]
        if (setting != null) shared[setting] = shown
        else if (place in ownPlaces) {
            setHidden(place, !shown)
            val names = ownPlaces.filter { it in hidden }.joinToString(",") { it.name }
            save { putString(HIDDEN, names) }
        }
    }

    /** Moves [place] one step towards the start for a negative [by], towards the end otherwise. */
    fun move(place: Place, by: Int) {
        val from = order.indexOf(place)
        val to = from + by
        if (from < 0 || to !in order.indices) return
        val moved = order.toMutableList().apply { add(to, removeAt(from)) }.map { it.word }
        shared[Settings.sidebarOrder] = moved + (shared[Settings.sidebarOrder] - moved.toSet())
    }

    private fun save(change: android.content.SharedPreferences.Editor.() -> Unit) {
        changed = true
        store.save(change)
    }

    private companion object {
        const val FOLD_REPORTS = "reader.foldReports"
        const val MODE = "reader.mode"
        const val MESSAGES = "messages"
        const val CODE = "code"
        const val FONT = "font"
        const val ORDER = "order"
        const val HIDDEN = "hidden"
    }
}

internal val LocalReading = staticCompositionLocalOf { ReadingSettings() }

/** Text inside grows or shrinks by the chosen message size, on top of the phone's own. */
@Composable
internal fun MessageText(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val scale = LocalReading.current.messages.scale
    val scaled = remember(density, scale) { Density(density.density, density.fontScale * scale) }
    CompositionLocalProvider(LocalDensity provides scaled, content = content)
}

/** [base] in the chosen code font, at the chosen code size. */
@Composable
internal fun codeStyle(base: TextStyle = MaterialTheme.typography.bodySmall): TextStyle {
    val reading = LocalReading.current
    return base.copy(
        fontFamily = reading.font.family,
        fontSize = base.fontSize * reading.code.scale,
        lineHeight = base.lineHeight * reading.code.scale,
    )
}

@Composable
internal fun ReadingSection() {
    val reading = LocalReading.current
    Group("What to show", reading.mode.explanation)
    Segments(
        ReaderMode.entries.map { Segment(it.label, "reader-mode-$it") },
        ReaderMode.entries.indexOf(reading.mode),
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        fit = true,
        stacks = true,
    ) {
        reading.mode(ReaderMode.entries[it])
    }
    SwitchRow(
        "Fold earlier reports",
        "reader-fold-reports",
        reading.foldReports,
        "In Balanced and Minimal, open earlier short updates from subagents and watched pull requests whenever you need them.",
    ) {
        reading.foldReports(it)
    }
    Group("Message size", "In conversations, on top of the text size of this phone")
    Segments(
        TextSize.entries.map { Segment(it.label, "message-size-$it") },
        TextSize.entries.indexOf(reading.messages),
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        stacks = true,
    ) {
        reading.messages(TextSize.entries[it])
    }
    MessageText { ConversationSample() }
    Group("Code size")
    Segments(
        TextSize.entries.map { Segment(it.label, "code-size-$it") },
        TextSize.entries.indexOf(reading.code),
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        stacks = true,
    ) {
        reading.code(TextSize.entries[it])
    }
    Group("Code font")
    Segments(
        CodeFont.entries.map { Segment(it.label, "code-font-$it") },
        CodeFont.entries.indexOf(reading.font),
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
    ) {
        reading.font(CodeFont.entries[it])
    }
    Text(
        "const answer = 42 // looks like this",
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("code-sample"),
        style = codeStyle(),
    )
    Group("Places", "The tabs at the bottom, or at the side. Sessions always stays.")
    PlaceRow(Place.SESSIONS, true, enabled = false, up = null, down = null)
    for ((index, place) in reading.order.withIndex()) PlaceRow(
        place,
        place !in reading.hidden,
        enabled = true,
        up = { reading.move(place, -1) }.takeIf { index > 0 },
        down = { reading.move(place, 1) }.takeIf { index < reading.order.lastIndex },
    ) {
        reading.show(place, it)
    }
}

@Composable
private fun ConversationSample() {
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = messagePadding)
            .testTag("message-sample"),
        Arrangement.spacedBy(messagePadding * 2),
    ) {
        AtMessageEnd {
            Text(
                "When is the next ferry?",
                Modifier.messageBubble(MaterialTheme.colorScheme.primaryContainer)
                    .testTag("message-sample-user"),
                color = MaterialTheme.colorScheme.onSurface,
                style = conversationText,
            )
        }
        Column(verticalArrangement = replySpacing) {
            ReplyProse(
                AnnotatedString("Next sailing"),
                title = true,
                modifier = Modifier.testTag("message-sample-heading"),
            )
            ReplyProse(
                AnnotatedString("The ferry leaves at ten. You can board from the end of the pier."),
                title = false,
                modifier = Modifier.testTag("message-sample-reply"),
            )
        }
    }
}

@Composable
private fun PlaceRow(
    place: Place,
    shown: Boolean,
    enabled: Boolean,
    up: (() -> Unit)?,
    down: (() -> Unit)?,
    change: (Boolean) -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 20.dp, end = 8.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f)
                .toggleable(shown, enabled = enabled, role = Role.Switch, onValueChange = change)
                .testTag("place-$place")
                .heightIn(min = 48.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            androidx.compose.material3.Icon(place.icon, null, Modifier.size(24.dp))
            Text(place.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            Switch(shown, null, enabled = enabled)
        }
        if (enabled) {
            IconAction(
                LineIcons.arrowUp,
                "Move ${place.label} up",
                "place-up-$place",
                enabled = up != null,
            ) {
                up?.invoke()
            }
            IconAction(
                LineIcons.arrowDown,
                "Move ${place.label} down",
                "place-down-$place",
                enabled = down != null,
            ) {
                down?.invoke()
            }
        } else Spacer(Modifier.width(96.dp))
    }
}
