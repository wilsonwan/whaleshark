package io.github.wilsonwan.whaleshark.connection

/** Encrypts under a key that never leaves the platform's key store. */
interface KeySealer {
    /** The output holds its nonce. Makes the key when there is none. */
    fun seal(plain: ByteArray): ByteArray

    /** Never makes a key. Throws when the key is gone or [sealed] was changed. */
    fun open(sealed: ByteArray): ByteArray

    /** Deletes the key. The next [seal] makes a new one. */
    fun discard()
}
