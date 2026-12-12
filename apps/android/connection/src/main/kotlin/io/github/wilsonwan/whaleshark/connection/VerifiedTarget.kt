package io.github.wilsonwan.whaleshark.connection

class VerifiedTarget
internal constructor(
    private val owner: Any,
    entry: MachineEntry,
    val address: Address,
    val key: HostKey,
) {
    val id = entry.id
    val user = entry.user

    internal fun belongsTo(identity: Any, entry: MachineEntry) =
        owner === identity && id == entry.id && user == entry.user && address in entry.addresses
}

class VerifiedAttach internal constructor(val state: MachineState, val target: VerifiedTarget)
