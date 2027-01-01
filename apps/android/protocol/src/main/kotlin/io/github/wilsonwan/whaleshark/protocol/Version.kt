package io.github.wilsonwan.whaleshark.protocol

/** Two peers can talk when theirs are equal; nothing else is compared. */
const val PROTOCOL_MAJOR = 1

const val ANDROID_APP_NAME = "whaleshark-android"

/** Tells the server that this app sends back the fields of `agentPreferences` it does not know. */
const val AGENT_FIELDS = "agent-fields"

/** A server that announces it takes the names of the entries that a change of a list changes. */
const val CHANGED_SETTINGS = "changed-settings"

const val CHANGED_QUICK_REPLIES = "changed-quick-replies"

/** A server that announces it asks which agents it may read for the usage outside Whaleshark. */
const val USAGE_CHOICE = "usage-choice"
const val CUSTOM_LIMITS = "custom-limits"
const val USAGE_PRICING = "usage-pricing"

/** A server that announces it takes [ScheduleDelivery] in the target of an automation. */
const val SCHEDULE_DELIVERY = "schedule-delivery"

fun compatible(server: Hello): Boolean = server.protocol == PROTOCOL_MAJOR.toLong()

/** The features both sides announced, in the order of [ours]. */
fun featuresInUse(ours: List<String>, theirs: List<String>): List<String> {
    val announced = theirs.toSet()
    return ours.distinct().filter { it in announced }
}
