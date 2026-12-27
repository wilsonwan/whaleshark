package io.github.wilsonwan.whaleshark.connection

const val MAX_HOST_BYTES = 253
const val MAX_ADDRESSES = 4
const val MAX_ID_LENGTH = 128

data class Address(val host: String, val port: Int) {
    init {
        require(host.toByteArray(Charsets.UTF_8).size in 1..MAX_HOST_BYTES) {
            "A host is 1 to $MAX_HOST_BYTES bytes"
        }
        require(host.none { it.isWhitespace() || it.isISOControl() }) {
            "A host holds no whitespace or control characters"
        }
        require(!host.startsWith('-')) { "A host does not start with -" }
        require(port in 1..65535) { "A port is 1 to 65535" }
    }

    override fun toString() = if (':' in host) "[$host]:$port" else "$host:$port"
}

data class MachineEntry(
    val id: String,
    val name: String,
    val user: String,
    val addresses: List<Address>,
    /** When set, the saved addresses supply host keys only. Only these learned routes may run. */
    val onlyLearned: Set<Address>? = null,
) {
    init {
        require(id.length in 1..MAX_ID_LENGTH) { "An id is 1 to $MAX_ID_LENGTH characters" }
        require(name.isNotEmpty()) { "A connection has a name" }
        require(user.isNotEmpty()) { "A connection has a user" }
        require(user.none { it.isISOControl() }) { "A user holds no control characters" }
        require(!user.startsWith('-')) { "A user does not start with -" }
        require(addresses.size in 1..MAX_ADDRESSES) {
            "A connection has 1 to $MAX_ADDRESSES addresses"
        }
    }
}
