package io.github.wilsonwan.whaleshark.connection

import java.security.MessageDigest

private const val ID_DOMAIN = "whaleshark-phone-id 1\n"
private const val ID_BYTES = 16

/** The id is made from the key, so a phone that adds its key again writes the same line. */
fun phoneLineId(publicKey: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(ID_DOMAIN.toByteArray(Charsets.US_ASCII))
    return digest.digest(publicKey).take(ID_BYTES).joinToString("") { "%02x".format(it) }
}

/**
 * The line that lets a phone in, as the server writes it too. Both only touch lines that are
 * exactly this, so a change here leaves the lines in people's files unrecognised.
 */
fun phoneLine(id: String, publicKey: ByteArray): String {
    val key = PhoneKey(publicKey).openSshLine.split(' ')[1]
    val command =
        $$"""sh -c 'WHALESHARK_PHONE=$$id; export WHALESHARK_PHONE; """ +
            $$"""grep -qs \"^restrict,.* whaleshark-phone-$WHALESHARK_PHONE$\" \"$HOME/.ssh/authorized_keys\" || """ +
            $$"""{ echo \"This phone is no longer let in.\" >&2; exit 77; }; """ +
            $$"""exec \"$SHELL\" -c \"$SSH_ORIGINAL_COMMAND\"'"""
    return "restrict,command=\"$command\" $SSH_KEY_TYPE $key whaleshark-phone-$id"
}

/** What a person runs on a computer to let the phone in. It leaves what is in the file. */
fun letInCommand(publicKey: ByteArray): String {
    val line = phoneLine(phoneLineId(publicKey), publicKey).replace("'", "'\\''")
    return "mkdir -p -m 700 ~/.ssh && printf '\\n%s\\n' '$line' >> ~/.ssh/authorized_keys && " +
        "chmod 600 ~/.ssh/authorized_keys"
}
