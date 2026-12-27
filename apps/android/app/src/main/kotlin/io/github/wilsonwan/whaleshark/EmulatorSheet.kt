package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EMULATOR_MEMORIES
import io.github.wilsonwan.whaleshark.protocol.EmulatorSize
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private val side = 16.dp

private val EmulatorSize.label
    get() =
        when (this) {
            EmulatorSize.SMALL -> "Small"
            EmulatorSize.PHONE -> "Phone"
            EmulatorSize.FOLDABLE -> "Foldable"
            EmulatorSize.TABLET -> "Tablet"
        }

private val memories = listOf(null) + EMULATOR_MEMORIES

/** The settings of an emulator that the server made, or of a new one. [tester] tests on it now. */
@Composable
internal fun EmulatorSheet(
    desk: EmulatorDesk,
    form: EmulatorForm,
    connection: Connected?,
    computer: String,
    tester: String?,
) {
    if (form.isChoosingVersion) {
        VersionSheet(desk.machine, form, connection)
        return
    }
    val name = form.device?.name?.marked()
    val lacking = form.lacking
    val offered = lacking?.let { rememberOffer(desk.machine, connection, it) }
    val enabled = connection != null && !form.isBusy && offered?.isBusy != true
    val canInstall = enabled && offered?.offer != null
    Sheet(name ?: "New emulator", desk::close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = side)
                .padding(top = 12.dp, bottom = 8.dp)
                .testTag("emulator-sheet"),
            Arrangement.spacedBy(14.dp),
        ) {
            if (!form.isDeleting && !form.saved) Choices(form, enabled)
            Notes(form, name, tester, offered, computer)
            offered?.offer?.let { offer ->
                ReadTerms(offer.terms, canInstall) { desk.install(form, offered) }
            }
        }
        if (form.isDeleting)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = side).padding(bottom = 16.dp),
                Arrangement.spacedBy(8.dp, Alignment.End),
            ) {
                Action("Keep", "emulator-keep", enabled = !form.isBusy) { form.isDeleting = false }
                Action("Delete", "emulator-delete-now", enabled = enabled, look = Look.DANGER) {
                    desk.delete(form)
                }
            }
        else
            FlowRow(
                Modifier.fillMaxWidth()
                    .padding(horizontal = side)
                    .padding(top = 4.dp, bottom = 16.dp),
                if (form.device == null || form.saved) Arrangement.End
                else Arrangement.SpaceBetween,
            ) {
                if (form.device != null && !form.saved)
                    Action("Delete", "emulator-delete", enabled = enabled, look = Look.DANGER) {
                        form.isDeleting = true
                    }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Action("Cancel", "emulator-cancel", onClick = desk::close)
                    if (offered?.hasFailed == true)
                        Action("Try again", "retry-offer", enabled = enabled) {
                            offered.readAgain()
                        }
                    else if (lacking != null)
                        Action(
                            "Accept and install",
                            "accept-tools",
                            enabled = canInstall,
                            look = Look.FILLED,
                        ) {
                            offered?.let { desk.install(form, it) }
                        }
                    else
                        Action(
                            when {
                                form.saved -> "Start again"
                                form.device == null -> "Create and start"
                                else -> "Save"
                            },
                            "emulator-save",
                            enabled = enabled && !form.isSame,
                            look = Look.FILLED,
                        ) {
                            desk.save(form)
                        }
                }
            }
    }
}

@Composable
private fun Choices(form: EmulatorForm, enabled: Boolean) {
    val now = form.settings
    Choice(
        "Size",
        EmulatorSize.entries.map { Segment(it.label, "size-${it.label}") },
        now.size.ordinal,
        enabled,
    ) {
        form.settings = now.copy(size = EmulatorSize.entries[it])
    }
    if (form.canInstall) VersionRow(now.version, enabled) { form.isChoosingVersion = true }
    else
        Choice(
            "Android",
            form.versions.map { Segment(it.marked(), "version-$it") },
            form.versions.indexOf(now.version),
            enabled,
        ) {
            form.settings = now.copy(version = form.versions[it])
        }
    Choice(
        "Memory",
        memories.map {
            Segment(it?.let { "$it GB" } ?: "Automatic", "memory-${it ?: "automatic"}")
        },
        memories.indexOf(now.memory),
        enabled,
    ) {
        form.settings = now.copy(memory = memories[it])
    }
}

@Composable
private fun Choice(
    label: String,
    segments: List<Segment>,
    selected: Int,
    enabled: Boolean,
    choose: (Int) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Muted(label)
        Segments(
            segments,
            selected,
            Modifier.semantics { contentDescription = label },
            enabled,
            fit = true,
            stacks = true,
            choose = choose,
        )
    }
}

/** What the choices lead to, and why the last try did not work. */
@Composable
private fun Notes(
    form: EmulatorForm,
    name: String?,
    tester: String?,
    offered: OfferedTools?,
    computer: String,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val warns = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    val lines =
        listOfNotNull<Pair<String, Color>>(
            tester?.let { "$it is testing on it." to warns },
            ("Settings saved." to muted).takeIf { form.saved },
            ("Delete $name with the apps and data on it?" to muted).takeIf { form.isDeleting },
            ("With another Android it starts empty. The apps and data on it are deleted." to warns)
                .takeIf {
                    !form.isDeleting &&
                        !form.saved &&
                        form.old != null &&
                        form.old.version != form.settings.version
                },
            ("$name starts again with the new settings." to muted).takeIf {
                !form.isDeleting && form.runs && !form.isSame
            },
            form.lacking?.let { version ->
                val missing = "Android ${version.marked()} is not on $computer yet."
                listOfNotNull(missing, offered?.offer?.sizes()).joinToString(" ") to muted
            },
            (form.problem ?: offered?.problem)?.let {
                it.marked() to MaterialTheme.colorScheme.error
            },
        )
    if (lines.isEmpty()) return
    Column(
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(4.dp),
    ) {
        for ((text, color) in lines) Text(
            text,
            color = color,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
