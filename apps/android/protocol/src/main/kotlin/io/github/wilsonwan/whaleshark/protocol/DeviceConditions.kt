package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

const val DEVICE_TEST_CONTROLS = "device-test-controls"
const val DEVICE_HELPER_SETTINGS = "device-helper-settings"

data class DeviceLocation(val latitude: Double, val longitude: Double)

data class DeviceConditions(
    val available: List<String>,
    val app: String?,
    val appearance: String?,
    val fontScale: Double?,
    val location: DeviceLocation?,
    val network: String?,
    val folded: Boolean?,
)

data class DeviceHelper(
    val name: String,
    val running: Boolean,
    val state: String,
    val installed: String?,
    val required: String?,
)

data class DeviceHelperStatus(val enabled: Boolean, val tools: List<DeviceHelper>)

val deviceFontScales = listOf(0.85, 1.0, 1.15, 1.3, 1.5, 2.0)
private val modes = setOf("light", "dark", "auto")
private val networks = setOf("normal", "slow", "fast")

sealed interface DeviceConditionChange {
    data class Appearance(val value: String) : DeviceConditionChange {
        init {
            require(value in modes)
        }
    }

    data class FontScale(val value: Double) : DeviceConditionChange {
        init {
            require(value in deviceFontScales)
        }
    }

    data class Location(val latitude: Double, val longitude: Double) : DeviceConditionChange {
        init {
            require(latitude in -90.0..90.0 && longitude in -180.0..180.0)
        }
    }

    data class Network(val value: String) : DeviceConditionChange {
        init {
            require(value in networks)
        }
    }

    data class Folded(val value: Boolean) : DeviceConditionChange
}

private fun decimal(value: JsonElement, path: String): Double =
    (value as? JsonPrimitive)
        ?.takeUnless { it.isString }
        ?.content
        ?.toDoubleOrNull()
        ?.takeIf { it.isFinite() } ?: invalid(path, "expected a finite number")

private fun Fields.choice(key: String, choices: Set<String>) =
    string(key).takeIf { it in choices } ?: invalid(at(key), "unexpected choice")

internal fun readDeviceConditions(f: Fields) =
    DeviceConditions(
        f.texts("available", 5, 20).onEach {
            if (it !in setOf("appearance", "fontScale", "location", "network", "folded"))
                invalid(f.at("available"), "unknown control")
        },
        f.optional("app") { v, path -> readText(v, path, 512) },
        f.optional("appearance") { _, _ -> f.choice("appearance", modes) },
        f.optional("fontScale") { v, path ->
            decimal(v, path).takeIf { it > 0 } ?: invalid(path, "expected positive scale")
        },
        f.optional("location") { _, path ->
            val loc = f.fields("location")
            val lat = decimal(loc.required("latitude"), loc.at("latitude"))
            val lon = decimal(loc.required("longitude"), loc.at("longitude"))
            if (lat !in -90.0..90.0 || lon !in -180.0..180.0) invalid(path, "invalid location")
            DeviceLocation(lat, lon)
        },
        f.optional("network") { _, _ -> f.choice("network", networks) },
        f.optional("folded") { _, _ -> f.boolean("folded") },
    )

internal fun readDeviceHelpers(f: Fields) =
    DeviceHelperStatus(
        f.boolean("enabled"),
        f.list("tools", max = 3) {
            DeviceHelper(
                it.choice("name", setOf("adb", "emulator", "video")),
                it.boolean("running"),
                it.choice("state", setOf("ready", "missing", "unknown", "incompatible")),
                it.optional("installed") { v, path -> readText(v, path, 100) },
                it.optional("required") { v, path -> readText(v, path, 100) },
            )
        },
    )

fun deviceConditions(transfer: Long) =
    SessionCall(DeviceMethods.conditions, buildJsonObject { transfer(transfer) })

fun setDeviceCondition(transfer: Long, change: DeviceConditionChange) =
    SessionCall(
        DeviceMethods.setCondition,
        buildJsonObject {
            transfer(transfer)
            putJsonObject("change") {
                when (change) {
                    is DeviceConditionChange.Appearance -> {
                        put("kind", "appearance")
                        put("value", change.value)
                    }
                    is DeviceConditionChange.FontScale -> {
                        put("kind", "fontScale")
                        put("value", change.value)
                    }
                    is DeviceConditionChange.Network -> {
                        put("kind", "network")
                        put("value", change.value)
                    }
                    is DeviceConditionChange.Folded -> {
                        put("kind", "folded")
                        put("value", change.value)
                    }
                    is DeviceConditionChange.Location -> {
                        put("kind", "location")
                        put("latitude", change.latitude)
                        put("longitude", change.longitude)
                    }
                }
            }
        },
    )

fun deviceHelperStatus() = SessionCall(DeviceMethods.helperStatus, buildJsonObject {})

fun setDeviceHelpers(enabled: Boolean) =
    SessionCall(DeviceMethods.setHelpers, buildJsonObject { put("enabled", enabled) })
