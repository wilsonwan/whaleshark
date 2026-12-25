package io.github.wilsonwan.whaleshark.protocol

private const val STARTER = "away-from:"
private const val SERVER_ID_LENGTH = 36
internal const val MAX_AWAY_SESSION_LENGTH = 128

/** A session of another computer, by the server id of that computer and its id there. */
data class AwaySession(val computer: String, val session: String) {
    companion object {
        /** Reads what `startedBy` holds. Null for a session of the server itself. */
        fun ofStarter(id: String): AwaySession? {
            if (!id.startsWith(STARTER)) return null
            val rest = id.removePrefix(STARTER)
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
