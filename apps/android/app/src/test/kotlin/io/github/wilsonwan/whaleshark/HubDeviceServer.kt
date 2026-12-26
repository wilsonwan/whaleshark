package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal suspend fun Shell.testDeviceKey() =
    withContext(Dispatchers.IO) { Access.key(keys.getOrMake().publicKey) }

internal class HubDeviceServer(val hub: String, val member: String, val key: String) {
    var approved = false
    var removed = false
    var applied = 0
    var problem: String? = null
    var on: Boolean? = true
    var elsewhere = false
    var descriptions = emptyList<ListedComputer>()

    fun install(fake: FakeMachine) {
        fake.answers("hub.subscribe") {
            buildJsonObject {
                put("hub", hub)
                putJsonArray("members") {
                    addJsonObject {
                        put("computer", member)
                        put("name", "barge")
                        put("key", key)
                        put("lastAt", JsonNull)
                    }
                }
                putJsonArray("removed") {}
            }
        }
        fake.answers("hub.devices") { status() }
        fake.answers("hub.deviceComputers") {
            buildJsonObject { put("computers", JsonArray(descriptions.map { it.json() })) }
        }
        fake.answers("hub.approveDevice") {
            approved = true
            buildJsonObject { put("seq", 1) }
        }
        fake.answers("hub.removeDevice") {
            approved = false
            removed = true
            buildJsonObject {
                put("seq", 2)
                put("keyElsewhere", false)
            }
        }
        fake.answers("phones.subscribe") {
            buildJsonObject {
                putJsonArray("phones") {
                    addJsonObject {
                        put("name", "Pixel")
                        put("key", key)
                        put("device", "phone")
                        put("connected", true)
                    }
                }
            }
        }
    }

    fun status() = buildJsonObject {
        put("enabledFor", JsonNull)
        putJsonArray("affected") {}
        putJsonObject("list") {
            put("hub", hub)
            put("seq", if (removed) 2 else if (approved) 1 else 0)
            putJsonArray("devices") {
                if (approved)
                    addJsonObject {
                        put("key", key)
                        put("name", "Pixel")
                        put("device", "phone")
                        put("by", "00000000000a")
                        put("at", 1)
                    }
            }
            putJsonArray("removed") {
                if (removed)
                    addJsonObject {
                        put("key", key)
                        put("seq", 2)
                    }
            }
        }
        putJsonArray("computers") {
            addJsonObject {
                put("computer", member)
                put("on", on)
                put("applied", applied)
                problem?.let { put("problem", it) }
                putJsonArray("elsewhere") { if (elsewhere) add(key) }
            }
        }
    }
}
