package io.github.wilsonwan.whaleshark

internal interface MathInk {
    fun glyph(text: String, x: Float, y: Float, size: Float)

    fun line(x: Float, y: Float, endX: Float, endY: Float, size: Float)
}

internal class MathBox(
    val width: Float,
    val above: Float,
    val below: Float,
    val draw: MathInk.(Float, Float) -> Unit,
)

private val symbols =
    mapOf(
        "alpha" to "α",
        "beta" to "β",
        "gamma" to "γ",
        "delta" to "δ",
        "Delta" to "Δ",
        "theta" to "θ",
        "lambda" to "λ",
        "mu" to "μ",
        "pi" to "π",
        "sigma" to "σ",
        "phi" to "φ",
        "omega" to "ω",
        "infty" to "∞",
        "pm" to "±",
        "cdot" to "·",
        "times" to "×",
        "div" to "÷",
        "le" to "≤",
        "leq" to "≤",
        "ge" to "≥",
        "geq" to "≥",
        "approx" to "≈",
        "to" to "→",
        "partial" to "∂",
        "neq" to "≠",
        "sum" to "∑",
        "int" to "∫",
        "sin" to "sin",
        "cos" to "cos",
        "tan" to "tan",
        "log" to "log",
        "ln" to "ln",
    )

internal fun formulaLayout(source: String, measure: (String, Float) -> Float): MathBox? {
    if (source.length !in 3..2048) return null
    val edge = if (source.startsWith('$') && !source.displayMath()) 1 else 2
    if (source.length <= edge * 2) return null
    return Expression(source.drop(edge).dropLast(edge), measure).read()
}

private class Expression(val body: String, val measure: (String, Float) -> Float) {
    private var at = 0

    fun read() = row(1f, 0)?.takeIf { at == body.length }

    private fun spaces() {
        while (body.getOrNull(at)?.isWhitespace() == true) at++
    }

    private fun row(size: Float, depth: Int): MathBox? {
        val parts = mutableListOf<MathBox>()
        spaces()
        while (at < body.length && body[at] != '}' && !body.startsWith("\\right", at)) {
            val base = atom(size, depth) ?: return null
            spaces()
            var up: MathBox? = null
            var down: MathBox? = null
            while (at < body.length && body[at] in "^_") {
                val power = body[at++] == '^'
                val script = atom(size * .72f, depth + 1) ?: return null
                when {
                    power && up == null -> up = script
                    !power && down == null -> down = script
                    else -> return null
                }
                spaces()
            }
            parts += scripts(base, up, down, size)
        }
        return if (parts.isEmpty()) null else join(parts)
    }

    private fun join(parts: List<MathBox>): MathBox =
        MathBox(
            parts.fold(0f) { total, part -> total + part.width },
            parts.maxOf { it.above },
            parts.maxOf { it.below },
        ) { x, y ->
            var left = x
            for (part in parts) {
                part.draw(this, left, y)
                left += part.width
            }
        }

    private fun delimited(size: Float, depth: Int): MathBox? {
        spaces()
        val open = body.getOrNull(at++) ?: return null
        val close =
            when (open) {
                '(' -> ')'
                '[' -> ']'
                '|' -> '|'
                else -> return null
            }
        val left = symbol(open.toString(), size)
        val inside = row(size, depth + 1) ?: return null
        if (!body.startsWith("\\right", at)) return null
        at += "\\right".length
        spaces()
        if (body.getOrNull(at++) != close) return null
        return join(listOf(left, inside, symbol(close.toString(), size)))
    }

    private fun atom(size: Float, depth: Int): MathBox? {
        if (depth > 12 || size < .25f) return null
        spaces()
        val c = body.getOrNull(at++) ?: return null
        val text =
            when (c) {
                '{' -> {
                    val inside = row(size, depth + 1) ?: return null
                    if (body.getOrNull(at++) != '}') return null
                    return inside
                }
                '\\' -> {
                    val start = at
                    while (body.getOrNull(at)?.isLetter() == true) at++
                    when (val name = body.substring(start, at)) {
                        "left" -> return delimited(size, depth)
                        "text" -> {
                            spaces()
                            if (body.getOrNull(at++) != '{') return null
                            val end = body.indexOf('}', at)
                            if (end <= at) return null
                            val value = body.substring(at, end)
                            if (value.any { it in "{\\\r\n" }) return null
                            at = end + 1
                            value
                        }
                        "frac" -> {
                            val top = atom(size * .85f, depth + 1) ?: return null
                            val bottom = atom(size * .85f, depth + 1) ?: return null
                            return fraction(top, bottom, size)
                        }
                        "sqrt" -> {
                            spaces()
                            if (body.getOrNull(at) == '[') return null
                            return root(atom(size, depth + 1) ?: return null, size)
                        }
                        "" -> body.getOrNull(at++)?.takeIf { it in "{}$%_ " }?.toString()
                        else -> symbols[name]
                    } ?: return null
                }
                '-',
                '+',
                '=',
                '*' -> " $c "
                else -> if (c.isLetterOrDigit() || c in "().,[]/|!<>:′'×±π") c.toString() else null
            } ?: return null
        return symbol(text, size)
    }

    private fun symbol(text: String, size: Float) =
        MathBox(measure(text, size), .9f * size, .28f * size) { x, y ->
            glyph(text, x, y, size)
        }
}

private fun scripts(base: MathBox, up: MathBox?, down: MathBox?, size: Float): MathBox {
    if (up == null && down == null) return base
    val rise = maxOf(base.above * .56f, (up?.below ?: 0f) + .32f * size)
    val drop = maxOf(base.below, (down?.above ?: 0f) - .12f * size)
    return MathBox(
        base.width + maxOf(up?.width ?: 0f, down?.width ?: 0f),
        if (up == null) base.above else maxOf(base.above, rise + up.above),
        if (down == null) base.below else maxOf(base.below, drop + down.below),
    ) { x, y ->
        base.draw(this, x, y)
        up?.draw?.invoke(this, x + base.width, y - rise)
        down?.draw?.invoke(this, x + base.width, y + drop)
    }
}

private fun fraction(top: MathBox, bottom: MathBox, size: Float): MathBox {
    val width = maxOf(top.width, bottom.width) + .3f * size
    val rise = top.below + .4f * size
    val drop = bottom.above - .1f * size
    return MathBox(width, rise + top.above, drop + bottom.below) { x, y ->
        top.draw(this, x + (width - top.width) / 2, y - rise)
        val bar = y - .25f * size
        line(x, bar, x + width, bar, size)
        bottom.draw(this, x + (width - bottom.width) / 2, y + drop)
    }
}

private fun root(inside: MathBox, size: Float): MathBox {
    val width = inside.width + .88f * size
    val above = inside.above + .2f * size
    return MathBox(width, above, inside.below) { x, y ->
        val top = y - above + .06f * size
        val low = y + inside.below - .06f * size
        line(x, y, x + .18f * size, y - .1f * size, size)
        line(x + .18f * size, y - .1f * size, x + .36f * size, low, size)
        line(x + .36f * size, low, x + .66f * size, top, size)
        line(x + .66f * size, top, x + width, top, size)
        inside.draw(this, x + .76f * size, y)
    }
}
