package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.lengthBin
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.*

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE

/** Reports with made-up numbers, as a server sends them. */
internal class SampleDiagnostics(
    private val now: Long,
    private val zone: ZoneId = ZoneId.systemDefault(),
) {
    private val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()

    private fun starts(range: String) =
        if (range == "day") List(24) { now - now % HOUR - (23 - it) * HOUR }
        else
            List(7) {
                today.minusDays(6L - it).atStartOfDay(zone).toInstant().toEpochMilli()
            }

    fun parts(agent: Int, tests: Int, tools: Int, first: Int, person: Int) = buildJsonObject {
        val all =
            mapOf(
                "agent" to agent,
                "tests" to tests,
                "tools" to tools,
                "first" to first,
                "person" to person,
            )
        for ((part, minutes) in all) if (minutes > 0) put(part, minutes * MINUTE)
    }

    private val week =
        listOf(
            parts(97, 41, 20, 8, 40),
            parts(142, 66, 32, 12, 72),
            parts(30, 6, 4, 3, 14),
            parts(0, 0, 0, 0, 0),
            parts(122, 58, 27, 11, 45),
            parts(168, 83, 36, 20, 97),
            parts(74, 30, 17, 7, 22),
        )
    private val hour = parts(14, 7, 3, 1, 6)

    fun failed(title: String = "Git push failed 6 times", why: String = "new", count: Int = 6) =
        buildJsonObject {
            put("kind", "failed")
            put("title", title)
            put("why", why)
            put("count", count)
            put("before", 0)
            put("first", now - 24 * HOUR)
            put("last", now - 20 * MINUTE)
            put("cause", "It took too long")
            put("ask", "$title. This shows more:\nwhaleshark record check")
        }

    val slower = buildJsonObject {
        put("kind", "slower")
        put("title", "Starting a session takes 2.6 times as long")
        put("part", "usual")
        put("now", 3400)
        put("before", 1300)
        put("since", now - 48 * HOUR)
        put("ask", "Starting a session takes 2.6 times as long. This shows more:")
    }

    private fun bins(ms: Double, count: Int) = buildJsonArray {
        addJsonArray {
            add(lengthBin(ms))
            add(count)
        }
    }

    fun thing(
        key: String,
        name: String,
        usual: Double,
        before: Double?,
        shape: List<Double> = listOf(1.0, 0.95, 1.05, 1.0, 1.1, 1.0),
        columns: Int = 7,
    ) = buildJsonObject {
        put("key", key)
        put("name", name)
        put("count", 40)
        put("usual", usual)
        put("slow", usual * 2)
        put("bins", bins(usual, 40))
        putJsonArray("line") {
            for (index in 0 until columns) addJsonObject {
                put("ms", usual * shape[index * shape.size / columns])
                put("count", 6)
            }
        }
        if (before != null)
            putJsonObject("before") {
                put("usual", before)
                put("bins", bins(before, 60))
            }
        if (key == "start_session")
            putJsonObject("slower") {
                put("name", "Starting a session")
                put("times", 2.6)
            }
    }

    fun turn(session: String, hoursAgo: Int, minutes: Map<String, Int>) = buildJsonObject {
        val steps = mutableMapOf<String, MutableList<Pair<Long, Long>>>()
        var at = 0L
        fun go(part: String, length: Long) {
            if (length == 0L) return
            steps.getOrPut(part, ::mutableListOf) += at to at + length
            at += length
        }
        val names =
            mapOf(
                "first" to "Until the first word",
                "tools" to "Reading files",
                "agent" to "The agent itself",
                "tests" to "Tests",
                "person" to "Waited for you",
            )
        for ((part, share) in
            listOf(
                "first" to 1,
                "tools" to 1,
                "agent" to 2,
                "tests" to 2,
                "person" to 1,
                "tests" to 2,
                "agent" to 2,
            )) go(part, (minutes[part] ?: 0) * MINUTE / share)
        put("session", session)
        put("start", now - hoursAgo * HOUR)
        put("ms", at)
        put("running", false)
        putJsonObject("parts") {
            for ((part, bars) in steps) put(part, bars.sumOf { it.second - it.first })
        }
        putJsonArray("steps") {
            for ((part, bars) in steps) addJsonObject {
                put("part", part)
                put("name", names.getValue(part))
                put("ms", bars.sumOf { it.second - it.first })
                putJsonArray("bars") {
                    for ((from, to) in bars) addJsonArray {
                        add(from)
                        add(to)
                    }
                }
            }
        }
    }

    fun report(
        range: String = "week",
        findings: List<JsonObject> = emptyList(),
        things: List<JsonObject> =
            listOf(
                thing("first_word:claudecode", "First word of Claude Code", 3000.0, 3100.0),
                thing("first_word:codex", "First word of Codex", 4100.0, 4000.0),
                thing(
                    "start_session",
                    "Start a session",
                    3400.0,
                    1300.0,
                    listOf(0.38, 0.38, 0.4, 0.38, 1.0, 1.0),
                ),
                thing("open_session", "Open a session", 120.0, 118.0),
                thing("send", "Send a message", 45.0, 44.0),
                thing("git", "Git", 20.0, 21.0, listOf(1.0, 1.0, 1.6, 1.2, 1.0, 1.0)),
            ),
        turns: List<JsonObject> = emptyList(),
        compared: Boolean = true,
    ) = buildJsonObject {
        val starts = starts(range)
        put("from", starts.first())
        put("to", now)
        put("compared", compared)
        put("findings", JsonArray(findings))
        putJsonArray("columns") {
            starts.forEachIndexed { index, start ->
                addJsonObject {
                    put("start", start)
                    put("parts", if (range == "day") hour else week[index])
                }
            }
        }
        put("things", JsonArray(things))
        put("turns", JsonArray(turns))
    }

    fun nothing(compared: Boolean = true) = buildJsonObject {
        val starts = starts("week")
        put("from", starts.first())
        put("to", now)
        put("compared", compared)
        put("findings", JsonArray(emptyList()))
        putJsonArray("columns") {
            for (start in starts) addJsonObject {
                put("start", start)
                putJsonObject("parts") {}
            }
        }
        put("things", JsonArray(emptyList()))
        put("turns", JsonArray(emptyList()))
    }
}
