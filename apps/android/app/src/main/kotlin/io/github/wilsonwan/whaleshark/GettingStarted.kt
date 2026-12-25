package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight.Companion.Medium
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

/** Whether Getting started was finished or set aside on this phone. */
@Stable
internal class StartSetting(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("start", scope, context, io)

    /** Null until loaded. */
    var finished by mutableStateOf<Boolean?>(null)
        private set

    /** [hadConnections]: a phone that already had connections before this setting existed. */
    suspend fun load(hadConnections: () -> Boolean) {
        val stored = store.read {
            if (it.contains(FINISHED)) it.getBoolean(FINISHED, false) else null
        }
        if (finished != null) return
        finished = stored ?: hadConnections().also(::save)
    }

    fun finish() {
        if (finished == true) return
        finished = true
        save(true)
    }

    /** Whether the way to add a computer shows although there is one. */
    var connects by mutableStateOf(false)

    /** True once the page showed in this process, so that a first project does not end it. */
    var showing by mutableStateOf(false)

    /**
     * True from [reopen] or [goOn] until the shell has gone back to Sessions; never restored with
     * the page.
     */
    var backToSessions by mutableStateOf(false)
        private set

    fun wentBackToSessions() {
        backToSessions = false
    }

    fun goOn() {
        backToSessions = true
    }

    fun reopen() {
        backToSessions = true
        showing = true
        connects = true
        finished = false
        save(false)
    }

    private fun save(value: Boolean) {
        store.save { putBoolean(FINISHED, value) }
    }

    private companion object {
        const val FINISHED = "finished"
    }
}

internal val LocalStart = staticCompositionLocalOf { StartSetting() }

@Composable
internal fun Machine.projectNames(): List<String> =
    directory().entities.values.mapNotNull { (it.data as? EntityData.Project)?.name }

/**
 * True while Getting started stands in for the session list: until it is finished or set aside,
 * unless a connection already has projects when it would first show.
 */
@Composable
internal fun showsGettingStarted(machines: List<Machine>): Boolean {
    val setting = LocalStart.current
    if (setting.finished != false) return false
    val projects = machines.any { key(it.entry.id) { it.projectNames() }.isNotEmpty() }
    val shows = setting.showing || !projects
    LaunchedEffect(shows) { if (shows) setting.showing = true else setting.finish() }
    return shows
}

/** What the choice about notifications needs to know, and what it does. */
internal class StartNotices(
    val allowed: Boolean,
    /** False once Android no longer shows its question. */
    val askable: Boolean,
    val background: Boolean,
    /** Samsung phones have lists of sleeping apps that Android does not tell about. */
    val samsung: Boolean,
    val ask: () -> Unit,
    val allowBackground: () -> Unit,
    val openSettings: () -> Unit,
)

/** The way to add the first computer, and then its page. */
@Composable
internal fun GettingStarted(
    machines: List<Machine>,
    notices: StartNotices?,
    whole: Boolean,
    open: (page: String, connection: String?) -> Unit,
) {
    val setting = LocalStart.current
    val machine = machines.firstOrNull()
    LaunchedEffect(machine == null) { if (machine == null) setting.connects = false }
    if (machine != null && !setting.connects) {
        BackHandler(whole) { setting.connects = true }
        return ComputerReady(
            machine,
            machines,
            notices,
            { open(it, machine.entry.id) },
            setting::finish,
        )
    }
    StepPage(
        "Connect your computer",
        machine?.let { AnnotatedString("${it.name} is added.") }
            ?: buildAnnotatedString {
                append("On your computer, open Whaleshark, go to Settings, Connections and choose ")
                withStyle(SpanStyle(MaterialTheme.colorScheme.onSurface, fontWeight = Medium)) {
                    append("Add a phone")
                }
                append(". Then scan the code it shows.\n\n")
                append("No Whaleshark on it yet, or no screen? Sign in once with its address and ")
                append("password, and set it up from this phone.")
            },
        {
            if (machine == null)
                MainAction("Scan a code", "start-scan", LineIcons.scanLine) { open("scan", null) }
            else MainAction("Continue", "start-next") { setting.connects = false }
        },
        {
            if (machine == null)
                QuietAction("Use address and password", "start-add") { open("add", null) }
            else QuietAction("Add another", "start-add") { open("add", null) }
        },
        later = setting::finish,
    ) {
        PhoneGuideLink()
    }
}

@Composable
internal fun MainAction(
    text: String,
    tag: String,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    onClick: () -> Unit,
) =
    Action(
        text,
        tag,
        Modifier.fillMaxWidth().heightIn(min = 52.dp),
        enabled = enabled,
        look = Look.FILLED,
        icon = icon,
        onClick = onClick,
    )

@Composable
internal fun QuietAction(text: String, tag: String, onClick: () -> Unit) =
    TextButton(
        onClick,
        Modifier.heightIn(min = touchTarget).testTag(tag),
        colors =
            ButtonDefaults.textButtonColors(
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant
            ),
    ) {
        Text(text)
    }

@Composable
internal fun StepPage(
    title: String,
    text: AnnotatedString,
    main: @Composable () -> Unit,
    quiet: @Composable () -> Unit = {},
    later: () -> Unit,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val colors = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().bottomInset().testTag("getting-started")) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val art = (maxHeight * ART_SHARE).coerceIn(72.dp, 176.dp)
            Column(
                Modifier.fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp, vertical = 32.dp),
                Arrangement.spacedBy(12.dp),
            ) {
                AppArt(art, Modifier.align(Alignment.CenterHorizontally))
                Text(
                    title,
                    Modifier.semantics { heading() }.testTag("start-title"),
                    style = pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp),
                )
                Text(
                    text,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyLarge,
                )
                content()
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp)) {
            main()
            FlowRow(
                Modifier.fillMaxWidth().heightIn(min = touchTarget),
                Arrangement.SpaceEvenly,
            ) {
                quiet()
                QuietAction("Set up later", "start-later", later)
            }
        }
    }
}

internal const val GITHUB_TOOL_PAGE = "https://github.com/cli/cli/blob/trunk/docs/install_linux.md"

/** The picture of the launcher icon, as much of it as a launcher shows. */
@Composable
internal fun AppArt(edge: Dp, modifier: Modifier = Modifier) =
    Image(
        painterResource(R.drawable.ic_launcher_picture),
        contentDescription = null,
        modifier.size(edge).clip(RoundedCornerShape(edge / 4)).scale(ICON_LAYER / ICON_MASK),
    )

/** An adaptive icon has layers of 108 dp, of which a launcher shows the middle 72 dp. */
private const val ICON_LAYER = 108f
private const val ICON_MASK = 72f

private const val ART_SHARE = 0.32f

/** Brings Getting started back on Sessions, from its first step. */
@Composable
internal fun StartAgainRow() {
    val setting = LocalStart.current
    NavRow(
        "Getting started",
        "about-start",
        if (setting.finished == false) "Shown on Sessions" else null,
    ) {
        setting.reopen()
    }
}
