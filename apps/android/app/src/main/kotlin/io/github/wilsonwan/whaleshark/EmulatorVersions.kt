package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MoreVersion
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The [version] of a new emulator, and the way to all others. */
@Composable
internal fun VersionRow(version: String, enabled: Boolean, choose: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Muted("Android")
        SheetGroup {
            SheetRow(
                version,
                "choose-version",
                opens(enabled, choose),
                Modifier.semantics { contentDescription = "Android ${version.marked()}" },
                height = touchTarget,
                trailing = { RowEnd() },
            )
        }
    }
}

/** All versions of Android for a new emulator. Those to download are asked for once it opens. */
@Composable
internal fun VersionSheet(machine: MachineSessions, form: EmulatorForm, connection: Connected?) {
    val leave = { form.isChoosingVersion = false }
    LaunchedEffect(form, connection) {
        if (connection == null || form.more is Success) return@LaunchedEffect
        form.more = null
        form.more = machine.actions.devices.moreVersions(connection)
    }
    val more = form.more
    val others = (more as? Success)?.value.orEmpty().filter { it.version !in form.offered }
    val versions = form.offered.map { MoreVersion(it, 0) } + others
    Sheet("Android", leave, heading = false) {
        BackHandler(onBack = leave)
        SheetHeader("Android", LineIcons.arrowLeft, "Back", "leave-versions", leave)
        Column(
            Modifier.weight(1f, fill = false)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(vertical = 12.dp)
                .testTag("versions"),
            Arrangement.spacedBy(2.dp),
        ) {
            Column(Modifier.selectableGroup()) {
                for ((version, download) in versions) SheetRow(
                    version,
                    "version-$version",
                    chooses(version == form.settings.version) {
                        form.settings = form.settings.copy(version = version)
                        leave()
                    },
                    selected = version == form.settings.version,
                    plain = true,
                    detail = "${inSize(download)} to download".takeIf { download > 0 },
                    height = touchTarget,
                )
            }
            val notice =
                when (more) {
                    null -> "Looking for others"
                    is Failure -> more.message.marked()
                    is Success -> null
                }
            if (notice != null)
                Muted(
                    notice,
                    Modifier.rowRoom().padding(vertical = 8.dp).semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                )
        }
    }
}
