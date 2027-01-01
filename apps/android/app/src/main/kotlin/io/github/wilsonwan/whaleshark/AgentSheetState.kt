package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

internal enum class SheetPage {
    MODEL,
    ALL,
    OPTIONS,
    PERMISSIONS,
    SWITCH,
}

/** Whether the model sheet is open, and what it shows. */
internal class AgentSheetState {
    var open by mutableStateOf(false)
        private set

    var page by mutableStateOf(SheetPage.MODEL)
    /** The model of another agent that the question is about, and the page it was picked on. */
    var asked by mutableStateOf<ModelRef?>(null)
    var askedOn by mutableStateOf(SheetPage.MODEL)
    /** The agent, or the starred models, whose list "All models" shows. */
    var listed by mutableStateOf<String?>(null)
    var browsed by mutableStateOf(false)
    var basis by mutableStateOf<ShortListBasis?>(null)
    val search = TextFieldState()

    fun show() {
        page = SheetPage.MODEL
        asked = null
        listed = null
        browsed = false
        basis = null
        search.clearText()
        open = true
    }

    fun close() {
        open = false
    }
}
