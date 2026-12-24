package io.github.wilsonwan.whaleshark.setup

/** An update that a computer has taken over. */
data class RunningUpdate(
    val id: String,
    /** False when no person pressed Update. */
    val byPerson: Boolean,
    val state: State,
    val version: ServerVersion,
) {
    enum class State {
        DOWNLOAD,
        WAIT,
        INSTALL,
        CHECK,
        UNDO,
    }

    companion object {
        private val ids = Regex("[a-f0-9]{12}")

        /**
         * Reads the value of a probe's `update` line: null for `none` and what this app does not
         * know.
         */
        fun parse(value: String): RunningUpdate? {
            val fields = value.split(" ")
            if (fields.size != 4 || !ids.matches(fields[0])) return null
            val byPerson =
                when (fields[1]) {
                    "person" -> true
                    "itself" -> false
                    else -> return null
                }
            val state = State.entries.find { it.name.lowercase() == fields[2] } ?: return null
            return RunningUpdate(
                fields[0],
                byPerson,
                state,
                ServerVersion.parse(fields[3]) ?: return null,
            )
        }
    }
}

/** How the last update that a computer took over ended. */
data class UpdateResult(
    val outcome: Outcome,
    val version: ServerVersion,
    /** What went wrong, for a person. Empty when nothing did. */
    val problem: String,
) {
    enum class Outcome {
        DONE,
        FAILED,
        CANCELLED,
        /** A person went back from this version. */
        UNDONE,
    }

    companion object {
        /**
         * Reads the value of a probe's `result` line: null for `none` and what this app does not
         * know.
         */
        fun parse(value: String): UpdateResult? {
            val fields = value.split(" ", limit = 3)
            val outcome = Outcome.entries.find { it.name.lowercase() == fields[0] } ?: return null
            val version = ServerVersion.parse(fields.getOrElse(1) { "" }) ?: return null
            return UpdateResult(outcome, version, fields.getOrElse(2) { "" }.trim())
        }
    }
}
