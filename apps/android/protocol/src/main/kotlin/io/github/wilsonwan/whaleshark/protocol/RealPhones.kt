package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that list real phones too. */
const val DEVICE_PHONES = "device-phones"

/** Feature of servers that pair with a phone by the code that the phone shows. */
const val DEVICE_PAIR = "device-pair"

/** The digits of the code that a phone shows. */
const val PHONE_CODE_LENGTH = 6

/** The most characters of the address of a phone. */
const val MAX_PHONE_ADDRESS_LENGTH = 260

private val phoneAddress = Regex("""(?:[\w.-]+|\[[\da-f:.]+]):\d{1,5}""", RegexOption.IGNORE_CASE)

/** Whether [text] is a host and a port, as a phone shows them. */
fun isPhoneAddress(text: String) =
    text.length <= MAX_PHONE_ADDRESS_LENGTH && phoneAddress.matches(text)

enum class PhonePairing {
    CONNECTED,
    /** The computer needs the address of the phone for [connectPhone]. */
    PAIRED,
    /** No phone shows a code in the network. Its address is needed. */
    NOT_FOUND,
}

/**
 * Pairs with the phone that shows [code]. Without the [address] beside the code the server looks
 * for the phone, which takes some seconds.
 */
fun pairPhone(code: String, address: String?) =
    SessionCall(
        DeviceMethods.pair,
        buildJsonObject {
            put("code", code)
            if (address != null) put("address", address)
        },
    )

/** Connects a phone that is paired. Its [address] is not the one that it showed beside the code. */
fun connectPhone(address: String) =
    SessionCall(DeviceMethods.connect, buildJsonObject { put("address", address) })
