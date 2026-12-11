package io.github.wilsonwan.whaleshark.protocol

/**
 * The limits of the protocol package that this module enforces, each named as in the package, so
 * that a test compares every one with the exported value. Frame lengths are in bytes; every other
 * length is in Unicode code points.
 */
object ProtocolLimits {
    const val MAX_FRAME_LENGTH = 16 * 1024 * 1024
    const val MAX_FRAME_LENGTH_BEFORE_HELLO = 64 * 1024
    const val MAX_FEATURES = 256
    const val MAX_FEATURE_NAME_LENGTH = 64
    const val MAX_APP_TEXT_LENGTH = 100
    const val MAX_ENTITY_ID_LENGTH = 200
    const val MAX_EPOCH_LENGTH = 100
    const val MAX_MACHINE_NAME_LENGTH = 255
    const val MAX_PROJECT_NAME_LENGTH = 100
    const val MAX_PATH_LENGTH = 4096
    const val MAX_PROJECT_TRUST_LENGTH = 64
    const val MAX_MODE_ID_LENGTH = 64
    const val MAX_AGENT_ID_LENGTH = 64
    const val MAX_REQUEST_KIND_LENGTH = 64
    const val MAX_REQUEST_ID_LENGTH = 64
}
