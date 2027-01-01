package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DeviceConditionChange
import io.github.wilsonwan.whaleshark.protocol.DeviceConditions
import io.github.wilsonwan.whaleshark.protocol.deviceFontScales
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private fun scalePercent(value: Double) =
    value.toBigDecimal().movePointRight(2).stripTrailingZeros().toPlainString() + "%"

internal class ConditionTarget(
    val name: String,
    val emulator: Boolean,
    val request: suspend (DeviceConditionChange?) -> SessionResult<DeviceConditions>,
)

@Composable
internal fun ConditionButton(target: ConditionTarget) {
    val request = target.request
    var open by remember(request) { mutableStateOf(false) }
    RoundAction(LineIcons.slidersHorizontal, "Test conditions", "device-conditions") { open = true }
    if (open)
        Sheet("Test conditions", { open = false }) {
            ConditionsForm(target.name, target.emulator, request)
        }
}

@Composable
private fun ConditionsForm(
    name: String,
    emulator: Boolean,
    request: suspend (DeviceConditionChange?) -> SessionResult<DeviceConditions>,
) {
    val scope = rememberCoroutineScope()
    var values by remember { mutableStateOf<DeviceConditions?>(null) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<Pair<String, String>?>(null) }
    var latitude by remember { mutableStateOf("") }
    var longitude by remember { mutableStateOf("") }
    fun send(kind: String = "", change: DeviceConditionChange? = null) {
        if (busy) return
        busy = true
        scope.launch {
            when (val result = request(change)) {
                is SessionResult.Success -> {
                    values = result.value
                    failed = null
                }
                is SessionResult.Failure -> failed = kind to result.message
            }
            busy = false
        }
    }
    LaunchedEffect(Unit) { send() }
    val current = values
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(name + " · " + (current?.app?.marked() ?: "App unknown"))
        if (busy) Text("Checking settings…")
        if (current == null) {
            failed?.let {
                Text(it.second.marked())
                Action("Try again", "conditions-retry", enabled = !busy) { send() }
            }
            return@Column
        }
        @Composable
        fun group(kind: String, title: String, content: @Composable () -> Unit) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            if (kind !in current.available) Text("Unavailable on this device")
            else FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { content() }
            failed
                ?.takeIf { it.first == kind }
                ?.let { Text(it.second.marked(), color = MaterialTheme.colorScheme.error) }
        }
        @Composable
        fun choice(title: String, kind: String, selected: Boolean, change: DeviceConditionChange) {
            Action(
                title,
                "condition-" + title,
                enabled = !busy,
                look = if (selected) Look.FILLED else Look.OUTLINED,
            ) {
                send(kind, change)
            }
        }
        group("appearance", "Appearance") {
            for ((value, title) in
                listOf("light" to "Light", "dark" to "Dark", "auto" to "Automatic")) choice(
                title,
                "appearance",
                current.appearance == value,
                DeviceConditionChange.Appearance(value),
            )
        }
        group(
            "fontScale",
            "Text size" + (current.fontScale?.let { " · " + scalePercent(it) } ?: ""),
        ) {
            for (value in deviceFontScales) choice(
                scalePercent(value),
                "fontScale",
                current.fontScale == value,
                DeviceConditionChange.FontScale(value),
            )
        }
        if (emulator) {
            group("location", "Location") {
                current.location?.let {
                    Text(
                        "Last location sent · " + it.latitude + ", " + it.longitude,
                        Modifier.fillMaxWidth(),
                    )
                }
                OutlinedTextField(
                    latitude,
                    { latitude = it },
                    Modifier.fillMaxWidth().testTag("device-latitude"),
                    enabled = !busy,
                    label = { Text("Latitude") },
                    singleLine = true,
                )
                OutlinedTextField(
                    longitude,
                    { longitude = it },
                    Modifier.fillMaxWidth().testTag("device-longitude"),
                    enabled = !busy,
                    label = { Text("Longitude") },
                    singleLine = true,
                )
                Action("Apply", "apply-location", enabled = !busy) {
                    val lat = latitude.trim().toDoubleOrNull()
                    val lon = longitude.trim().toDoubleOrNull()
                    if (lat == null || lon == null || lat !in -90.0..90.0 || lon !in -180.0..180.0)
                        failed =
                            "location" to
                                "Enter latitude from −90 to 90 and longitude from −180 to 180."
                    else send("location", DeviceConditionChange.Location(lat, lon))
                }
            }
            group(
                "network",
                if (current.network == null && "network" in current.available)
                    "Network · Custom or unknown"
                else "Network",
            ) {
                for ((value, title) in
                    listOf(
                        "normal" to "Normal",
                        "slow" to "Slow mobile",
                        "fast" to "Fast mobile",
                    )) choice(
                    title,
                    "network",
                    current.network == value,
                    DeviceConditionChange.Network(value),
                )
            }
            if ("folded" in current.available)
                current.folded?.let { folded ->
                    group("folded", "Posture") {
                        choice(
                            if (folded) "Unfold" else "Fold",
                            "folded",
                            false,
                            DeviceConditionChange.Folded(!folded),
                        )
                    }
                }
        }
    }
}
