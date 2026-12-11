package io.github.wilsonwan.whaleshark.protocol

/**
 * The protocol major version. Two peers can talk when theirs are equal; nothing else is compared.
 */
const val PROTOCOL_MAJOR = 1

const val ANDROID_APP_NAME = "whaleshark-android"

fun compatible(server: Hello): Boolean = server.protocol == PROTOCOL_MAJOR.toLong()

/** The features both sides announced, in the order of [ours]. */
fun featuresInUse(ours: List<String>, theirs: List<String>): List<String> {
    val announced = theirs.toSet()
    return ours.distinct().filter { it in announced }
}
