package io.github.wilsonwan.whaleshark.connection

class VerifiedTarget
internal constructor(
    private val owner: Any,
    entry: MachineEntry,
    val address: Address,
    val key: HostKey,
    /** The address of the connection for which [key] is known. */
    val pinnedAt: Address = address,
) {
    val id = entry.id
    val user = entry.user

    fun sameTarget(other: VerifiedTarget) =
        owner === other.owner &&
            id == other.id &&
            user == other.user &&
            address == other.address &&
            key == other.key

    internal fun belongsTo(identity: Any, entry: MachineEntry) =
        owner === identity && id == entry.id && user == entry.user && pinnedAt in entry.addresses
}

class VerifiedAttach internal constructor(val state: MachineState, val target: VerifiedTarget)
