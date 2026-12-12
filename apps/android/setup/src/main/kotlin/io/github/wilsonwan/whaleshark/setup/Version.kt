package io.github.wilsonwan.whaleshark.setup

private val versionPattern =
    Regex(
        """(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?"""
    )

class ServerVersion
private constructor(
    val text: String,
    private val core: List<String>,
    private val pre: List<String>,
) : Comparable<ServerVersion> {
    companion object {
        fun parse(text: String): ServerVersion? {
            if (text.length > 64) return null
            val match = versionPattern.matchEntire(text) ?: return null
            val pre = match.groups[4]?.value?.split('.') ?: emptyList()
            if (pre.any { it.isEmpty() || (it.length > 1 && it.startsWith('0') && it.numeric()) })
                return null
            return ServerVersion(text, match.groupValues.subList(1, 4), pre)
        }
    }

    override fun compareTo(other: ServerVersion): Int {
        for (i in core.indices) {
            val order = compareNumbers(core[i], other.core[i])
            if (order != 0) return order
        }
        if (pre.isEmpty() || other.pre.isEmpty()) return other.pre.size - pre.size
        for (i in 0 until minOf(pre.size, other.pre.size)) {
            val a = pre[i]
            val b = other.pre[i]
            if (a == b) continue
            return when {
                a.numeric() && b.numeric() -> compareNumbers(a, b)
                a.numeric() -> -1
                b.numeric() -> 1
                else -> a.compareTo(b)
            }
        }
        return pre.size - other.pre.size
    }
}

private fun String.numeric() = all { it in '0'..'9' }

private fun compareNumbers(a: String, b: String) =
    if (a.length == b.length) a.compareTo(b) else a.length - b.length
