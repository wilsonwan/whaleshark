package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class MachineIcon(val wire: String) {
    SERVER("server"),
    CLOUD("cloud"),
    DESKTOP("desktop"),
    LAPTOP("laptop"),
    MINI_PC("mini-pc"),
    WORKSTATION("workstation"),
    LINUX("linux"),
    BOARD("board"),
    CONTAINER("container");

    companion object {
        fun known(wire: String?) = entries.find { it.wire == wire }
    }
}

/** The chosen icon, or else the detected one. Null when this version knows neither. */
val EntityData.Machine.knownIcon
    get() = MachineIcon.known(icon) ?: MachineIcon.known(detectedIcon)

/** The trimmed name, or null when the server would refuse it. Empty restores the host name. */
fun displayName(input: String): String? =
    input.trimmed().takeIf {
        it.codePointCount(0, it.length) <= Limits.MAX_DISPLAY_NAME_LENGTH &&
            it.none(Char::isISOControl)
    }

/**
 * An empty [name] restores the host name, and an empty [icon] the detected icon. A null one is not
 * changed.
 */
fun updateIdentity(name: String?, icon: String?) =
    SessionCall(
        SessionMethods.updateSettings,
        buildJsonObject {
            require(name != null || icon != null)
            if (name != null) put("displayName", requireNotNull(displayName(name)))
            if (icon != null) {
                require(icon.isEmpty() || MachineIcon.known(icon) != null)
                put("displayIcon", icon)
            }
        },
    )
