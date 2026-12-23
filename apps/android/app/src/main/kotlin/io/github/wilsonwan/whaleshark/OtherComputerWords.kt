package io.github.wilsonwan.whaleshark

import android.icu.text.ListFormatter
import io.github.wilsonwan.whaleshark.computers.Ending
import io.github.wilsonwan.whaleshark.computers.Problem
import io.github.wilsonwan.whaleshark.computers.ProblemAt
import java.util.Locale

private const val NUMBER_GROUP = 3

/** The number as a person reads it, in two halves that stay on one line. */
internal fun grouped(number: String) = number.chunked(NUMBER_GROUP).joinToString("\u00A0")

/** The names in one phrase, as "Kiln, Lathe, and Press". */
internal fun namesText(names: List<String>): String =
    ListFormatter.getInstance(Locale.ENGLISH).format(names)

internal fun problemText(at: ProblemAt): String {
    val name = at.computer
    return when (val problem = at.problem) {
        is Problem.Unreachable ->
            "$name could not be reached. " +
                (problem.message
                    ?: "Check that it is on and that this phone is in a network that reaches it.")
        Problem.OtherKey ->
            "Another computer than $name answered, or $name was set up anew. Whaleshark does not connect to it."
        is Problem.NotSaved -> "$name was not added. ${problem.message}"
        Problem.NotConnected ->
            "The device that answered is not connected to $name. Ask again for it."
        Problem.NotLetIn -> "$name did not let this phone in."
    }
}

/** What to say about an attempt that ended, when its problems do not say it. */
internal fun endingText(end: Ending, waiting: List<String>): String? =
    when (end) {
        Ending.CONNECTED,
        Ending.PROBLEMS -> null
        Ending.REFUSED -> "The other device did not let this phone in."
        Ending.NOT_SAME ->
            "Nothing was connected. Do not press “Let in” on the other device. If you did already, open Connections in the desktop app and remove this phone from ${namesText(waiting)}, under Phones."
        Ending.EXPIRED -> "Nobody answered. A request ends after five minutes."
        Ending.LOST -> "The request could not be passed on. Ask again in a moment."
        Ending.NOT_CONNECTED ->
            "This phone is not connected to a computer that can pass the request on. Connect to one of your computers first."
        Ending.OLD_SERVERS ->
            "The computers this phone is connected to have an older Whaleshark, which cannot ask for you. Update one of them first."
        Ending.NO_KEY ->
            "This phone's key cannot be read. Make a new one in Settings, under Phone key."
    }
