package io.github.wilsonwan.whaleshark

import android.graphics.drawable.AdaptiveIconDrawable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.math.roundToInt

private val appIconSize = 72.dp

@Composable
internal fun AboutPage(
    machines: List<Machine>,
    back: (() -> Unit)?,
    open: (page: String) -> Unit,
) {
    val context = LocalContext.current
    val details = reportFacts(machines).text()
    var copied by remember(details) { mutableStateOf(false) }
    Page("About", back, Modifier.testTag("about")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            AppHeader()
            Group("Updates")
            UpdateSection()
            NavRow("What's new", "about-notes") { open(NOTES) }
            if (machines.isNotEmpty()) Group("Connections")
            for (machine in machines) {
                val state = key(machine.entry.id) { machine.state() }
                val version = serverVersion(state)
                InfoRow(
                    machine.name,
                    when {
                        version != null -> "Server $version"
                        loads(state) -> CONNECTING
                        else -> "Not connected"
                    },
                    "about-${machine.entry.id}",
                )
            }
            Group("This phone")
            NavRow("Storage", "about-storage") { open("storage") }
            Group("Help")
            StartAgainRow()
            NavRow(
                "Documentation",
                "about-guide",
                trailing = { RowEnd(LineIcons.arrowUpRight, "Opens in your browser") },
            ) {
                context.openPage(GuidePage.START.url)
            }
            NavRow("Diagnostics", "about-diagnostics") { open("diagnostics") }
            NavRow("Report a problem", "about-report") { open(REPORT) }
            NavRow(
                "Copy details for a bug report",
                "about-details",
                "Versions and system, without the names of your computers",
                trailing = {
                    Text(
                        if (copied) "Copied" else "Copy",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.labelLarge,
                    )
                },
            ) {
                copied = context.copyText(details)
            }
            Group("Project")
            NavRow(
                "Source code",
                "about-source",
                REPOSITORY.removePrefix("https://"),
                trailing = { RowEnd(LineIcons.arrowUpRight, "Opens in your browser") },
            ) {
                context.openPage(REPOSITORY)
            }
            NavRow("Licence", "about-licence", value = "MIT") { open(LICENCE + "Whaleshark") }
            NavRow("Open source licences", "about-licences") { open(LICENCES) }
        }
    }
}

@Composable
private fun AppHeader() {
    val context = LocalContext.current
    val version = "Version $shownAppVersion"
    var copied by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 16.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterHorizontally,
    ) {
        AppIcon()
        Text(
            "Whaleshark",
            Modifier.padding(top = 8.dp).semantics { heading() },
            style = MaterialTheme.typography.headlineSmall,
        )
        Text(
            "Run coding agents on your own computers.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium,
        )
        Action("$version · ${if (copied) "Copied" else "Copy"}", "about-version") {
            copied = context.copyText("Whaleshark $shownAppVersion")
        }
    }
}

/** The app's launcher icon in one shape on every phone, with an edge that shows on white. */
@Composable
private fun AppIcon() {
    val context = LocalContext.current
    val icon = remember { context.packageManager.getApplicationIcon(context.applicationInfo) }
    val shape = MaterialTheme.shapes.large
    Box(
        Modifier.size(appIconSize)
            .clip(shape)
            .drawBehind {
                val side = size.width.roundToInt()
                val layers =
                    if (icon is AdaptiveIconDrawable)
                        listOfNotNull(icon.background, icon.foreground)
                    else listOf(icon)
                val outside =
                    if (icon is AdaptiveIconDrawable)
                        (side * AdaptiveIconDrawable.getExtraInsetFraction()).roundToInt()
                    else 0
                drawIntoCanvas { canvas ->
                    for (layer in layers) {
                        layer.setBounds(-outside, -outside, side + outside, side + outside)
                        layer.draw(canvas.nativeCanvas)
                    }
                }
            }
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
    )
}
