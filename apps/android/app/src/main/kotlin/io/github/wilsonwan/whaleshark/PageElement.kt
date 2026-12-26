package io.github.wilsonwan.whaleshark

import java.util.Locale
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

private const val LONGEST_WORDS = 60
private const val MOST_ANSWER = 2_000

private const val ASK =
    """(function (x, y) {
  try {
    const seen = window.visualViewport;
    const at = document.elementFromPoint(
      seen.offsetLeft + x * seen.width,
      seen.offsetTop + y * seen.height
    );
    if (!at) return null;
    const known = "a,button,input,select,textarea,summary,img,h1,h2,h3,h4,h5,h6," +
      "[role=button],[role=link],[role=tab],[role=switch],[role=checkbox]";
    const near = at.closest(known);
    const own = Array.from(at.childNodes).filter((node) => node.nodeType === 3);
    const words = near
      ? near.getAttribute("aria-label") || near.getAttribute("alt") ||
        near.getAttribute("placeholder") || near.innerText
      : own.map((node) => node.data).join(" ");
    return [
      near ? near.tagName : "",
      near ? near.getAttribute("role") : "",
      near ? near.getAttribute("type") : "",
      words
    ].map((part) => String(part || "").slice(0, 300));
  } catch (_) {
    return null;
  }
})"""

private fun kind(tag: String, role: String, type: String) =
    when (role) {
        "button",
        "link",
        "tab",
        "switch",
        "checkbox" -> role
        else ->
            when (tag) {
                "a" -> "link"
                "button",
                "summary" -> "button"
                "input" ->
                    when (type) {
                        "button",
                        "submit",
                        "reset" -> "button"
                        "checkbox" -> "checkbox"
                        "radio" -> "choice"
                        "range" -> "slider"
                        else -> "field"
                    }
                "textarea" -> "field"
                "select" -> "list"
                "img" -> "picture"
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6" -> "heading"
                else -> "text"
            }
    }

/**
 * Names an element by what the page said about it, such as `the button “Connect”`. The page is not
 * trusted, so its [answer] counts as nothing but plain words. Null when they name nothing.
 */
internal fun elementName(answer: String): String? {
    if (answer.length > MOST_ANSWER) return null
    val parts =
        try {
            (Json.parseToJsonElement(answer) as? JsonArray)?.map {
                (it as? JsonPrimitive)?.contentOrNull.orEmpty()
            }
        } catch (_: SerializationException) {
            null
        }
    if (parts?.size != 4) return null
    val words =
        parts[3]
            .map { if (it.isISOControl() || it in "\u2028\u2029") ' ' else it }
            .filter { it !in hiddenCharacters && it !in "“”" && !it.isSurrogate() }
            .joinToString("")
            .trim()
            .replace(Regex(" +"), " ")
    val short =
        if (words.length <= LONGEST_WORDS) words else words.take(LONGEST_WORDS - 1).trimEnd() + "…"
    val kind = kind(parts[0].lowercase(), parts[1].lowercase(), parts[2].lowercase())
    return when {
        short.isNotEmpty() -> "the $kind “$short”"
        kind == "text" -> null
        else -> "the $kind"
    }
}

/** What stands at a place of the page, from 0 to 1 along each side of what shows of it. */
internal suspend fun PageFrame.elementAt(x: Double, y: Double): String? {
    val place = String.format(Locale.ROOT, "(%.4f, %.4f)", x, y)
    val answer = suspendCancellableCoroutine { waiting ->
        ask(ASK + place) { if (waiting.isActive) waiting.resume(it) }
    }
    return elementName(answer)
}

internal fun pageWords(answer: String): String? {
    if (answer.length > 16384 * 6 + 2) return null
    val value =
        try {
            Json.parseToJsonElement(answer) as? JsonPrimitive
        } catch (_: SerializationException) {
            null
        }
    return value?.takeIf { it.isString }?.content?.trim()?.takeIf { it.length in 1..16384 }
}
