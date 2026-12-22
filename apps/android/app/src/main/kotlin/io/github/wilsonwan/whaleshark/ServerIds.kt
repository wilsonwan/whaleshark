package io.github.wilsonwan.whaleshark

/** What the server at a connection says now: its id, and the epoch of its running process. */
internal data class ToldServer(val id: String, val epoch: String)

/** [kept] is the id remembered with the connection. [told] is null while no server tells one. */
internal data class ServerAt(val connection: String, val kept: String?, val told: ToldServer?) {
    val remembers
        get() = kept != null && (told == null || told.id == kept)
}

/**
 * The id each connection holds. Two hold the same one only once both were connected at the same
 * time and told the same epoch, which is random and new at each start: that is one server reached
 * in two ways. Any other server that tells an id another connection holds, such as a copy of its
 * data folder, is left without one. Connections that remember their id go first, in the order
 * given.
 */
internal fun settleServers(servers: List<ServerAt>): Map<String, String> {
    val held = mutableMapOf<String, String>()
    val accepted = mutableListOf<ServerAt>()
    for (server in servers.sortedByDescending { it.remembers }) {
        val id = server.told?.id ?: server.kept ?: continue
        val holders = accepted.filter { held[it.connection] == id }
        if (server.told != null && holders.isNotEmpty()) {
            val running = holders.mapNotNull { it.told }
            val same = running.any { it.epoch == server.told.epoch }
            if (!same && (running.isNotEmpty() || !server.remembers)) continue
        }
        held[server.connection] = id
        accepted += server
    }
    return held
}
