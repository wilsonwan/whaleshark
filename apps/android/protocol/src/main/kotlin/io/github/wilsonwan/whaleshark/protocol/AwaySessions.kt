package io.github.wilsonwan.whaleshark.protocol

private const val STARTER = "away-from:"
private const val WORKER = "away-for:"
private const val SERVER_ID_LENGTH = 36
internal const val MAX_AWAY_SESSION_LENGTH = 128

/** A session of another computer, by the server id of that computer and its id there. */
data class AwaySession(val computer: String, val session: String) {
    fun awaySessionId() = "$WORKER$computer:$session"

    companion object {
        /** Reads what `startedBy` holds. Null for a session of the server itself. */
        fun ofStarter(id: String): AwaySession? = read(id, STARTER)

        /** Reads the sender of a message, on whichever side the work was started. */
        fun ofSender(id: String): AwaySession? = read(id, STARTER) ?: read(id, WORKER)

        private fun read(id: String, role: String): AwaySession? {
            if (!id.startsWith(role)) return null
            val rest = id.removePrefix(role)
            val computer = rest.take(SERVER_ID_LENGTH)
            val session = rest.drop(SERVER_ID_LENGTH + 1)
            return AwaySession(computer, session).takeIf {
                serverId.matches(computer) &&
                    rest.getOrNull(SERVER_ID_LENGTH) == ':' &&
                    session.length in 1..MAX_AWAY_SESSION_LENGTH
            }
        }
    }
}
