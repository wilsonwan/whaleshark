package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedContentTransitionScope.SlideDirection
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** How long a sheet takes to change its height or its page, in milliseconds. */
internal const val SHEET_CHANGE = 220
private const val SLIDE_PART = 10
private const val ALL_MODELS_PART = 0.84f

private fun AnimatedContentTransitionScope<SheetPage>.turn(): ContentTransform {
    val direction =
        if (targetState == SheetPage.MODEL || initialState == SheetPage.SWITCH) SlideDirection.End
        else SlideDirection.Start
    return ContentTransform(
        slideIntoContainer(direction, tween(SHEET_CHANGE)) { it / SLIDE_PART } +
            fadeIn(tween(SHEET_CHANGE)),
        slideOutOfContainer(direction, tween(SHEET_CHANGE)) { it / SLIDE_PART } +
            fadeOut(tween(SHEET_CHANGE)),
        sizeTransform = SizeTransform { _, _ -> tween(SHEET_CHANGE) },
    )
}

/** Chooses the model, its settings and the permission mode. [options] come above the models. */
@Composable
internal fun AgentSheet(
    choices: AgentChoices,
    running: Running,
    state: AgentSheetState,
    title: String = "Model",
    automatic: Automatic? = null,
    options: (@Composable () -> Unit)? = null,
) {
    val close = { state.close() }
    val lists = choices.lists
    val current = choices.current(running)
    val page = state.page
    val busy = choices.busy || choices.switching?.busy == true
    val basis =
        state.basis?.takeUnless { choices.outdated(it, current, busy) }
            ?: choices.shortListBasis(current, lists.recent)
    LaunchedEffect(basis) { state.basis = basis }

    val read =
        if (state.browsed) choices.offered.map { it.id }
        else (basis.starred + basis.recent).map { it.agent }
    val wanted = (read + listOfNotNull(choices.agentId)).filter(choices::usable).toSet()
    LaunchedEffect(lists, wanted) { lists.readAlso(wanted) }
    DisposableEffect(lists) { onDispose { lists.readAlso(emptySet()) } }
    val looked = if (page == SheetPage.ALL) state.listed ?: choices.agentId else choices.agentId
    val stuck = choices.offered.any { it.id == looked && it.state != AgentState.READY }
    LaunchedEffect(lists, looked) { if (stuck) lists.checkAgents() }

    fun pick(ref: ModelRef) {
        if (busy) return
        val comparison = choices.comparison
        if (comparison?.rows != null) {
            if (ref.model != null) comparison.toggle(ref, choices.nameOf(ref))
            return
        }
        if (choices.offered.none { it.id == ref.agent }) return
        val models = choices.modelsOf(ref.agent, ref.model).orEmpty()
        val model = models.find { it.id == ref.model }
        val listed = model != null || ref.model == null
        when {
            ref.agent == choices.agent?.id && listed ->
                choices.chooseModel(
                    if (ref == current && choices.choice.offeredBy(models)) choices.choice
                    else choices.pick(model)
                )
            !choices.usable(ref.agent) -> {
                state.listed = ref.agent
                return
            }
            choices.starting -> choices.chooseOther(ref)
            choices.switching != null && ref.agent != choices.agentId -> {
                state.asked = ref
                state.askedOn = page
                state.page = SheetPage.SWITCH
                return
            }
            else -> return
        }
        if (choices.acp == null) close()
    }
    fun back() {
        state.page = if (page == SheetPage.SWITCH) state.askedOn else SheetPage.MODEL
    }
    val target =
        state.asked?.let { ref ->
            choices.offered.find { it.id == ref.agent && it.state == AgentState.READY }
        }
    LaunchedEffect(page, choices.agentId, target == null) {
        if (page != SheetPage.SWITCH) return@LaunchedEffect
        val ref = state.asked
        if (ref != null && ref.agent == choices.agentId) close() else if (target == null) back()
    }

    Sheet(title, close, heading = false, middle = true) {
        BackHandler(page != SheetPage.MODEL) { back() }
        choices.comparison
            ?.takeIf { page == SheetPage.MODEL || page == SheetPage.ALL }
            ?.let { comparison ->
                val rows = comparison.rows
                if (rows == null)
                    QuietAction("Compare models", "compare-models") {
                        comparison.begin(current, running.name)
                    }
                else
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "${rows.size} selected" +
                                (if (rows.size == 4) " · Four is the limit. Uncheck one first."
                                else ""),
                            Modifier.weight(1f),
                        )
                        Action("Done", "compare-done", enabled = rows.size >= 2, onClick = close)
                    }
            }
        AnimatedContent(
            page,
            Modifier.weight(1f, fill = false).fillMaxWidth(),
            transitionSpec = { turn() },
        ) { shown ->
            Column(if (shown == SheetPage.ALL) Modifier.windowPart(ALL_MODELS_PART) else Modifier) {
                when (shown) {
                    SheetPage.MODEL -> {
                        SheetHeader(title, LineIcons.x, "Close", "close-sheet", close)
                        BusyLine(busy)
                        if (choices.acp != null)
                            Action("Agent options", "acp-options") {
                                state.page = SheetPage.OPTIONS
                            }
                        ModelPage(
                            choices,
                            running,
                            choices.shortList(basis),
                            automatic?.then(close),
                            options,
                            { pick(it) },
                            all = {
                                state.search.clearText()
                                state.listed = choices.agent?.id
                                state.browsed = true
                                state.page = SheetPage.ALL
                            },
                            permissions = { state.page = SheetPage.PERMISSIONS },
                        )
                    }
                    SheetPage.ALL -> {
                        SheetHeader(
                            "All models",
                            LineIcons.arrowLeft,
                            "Back",
                            "all-models-back",
                            { back() },
                        )
                        BusyLine(busy)
                        AllModelsPage(
                            choices,
                            state.search,
                            state.listed,
                            basis.starred + basis.recent,
                            { state.listed = it },
                            { pick(it) },
                            close,
                        )
                    }
                    SheetPage.OPTIONS -> {
                        SheetHeader(
                            "Agent options",
                            LineIcons.arrowLeft,
                            "Back",
                            "acp-options-back",
                            { back() },
                        )
                        choices.acp?.let { AcpOptionPage(it, choices) }
                    }
                    SheetPage.PERMISSIONS -> {
                        SheetHeader(
                            "Permissions",
                            LineIcons.arrowLeft,
                            "Back",
                            "permissions-back",
                            { back() },
                        )
                        PermissionOptions(choices) { back() }
                    }
                    SheetPage.SWITCH -> {
                        BusyLine(busy)
                        val switching = choices.switching
                        val ref = state.asked
                        if (target != null && switching != null && ref != null)
                            SwitchPage(choices, switching, target, ref) { back() }
                    }
                }
            }
        }
    }
}

/**
 * The order holds while the sheet is open, but not when it stands for models that were not known or
 * leaves out the one that runs.
 */
private fun AgentChoices.outdated(
    basis: ShortListBasis,
    current: ModelRef?,
    busy: Boolean,
): Boolean {
    val first = basis.current
    if (first != null && offered.none { it.id == first.agent }) return true
    if (busy || current == null) return false
    val resolved =
        first != null &&
            first != current &&
            first.model == null &&
            modelsOf(first.agent)?.any { it.default } == true
    return resolved || current !in shortList(basis)
}

@Composable
private fun BusyLine(busy: Boolean) {
    Box(Modifier.fillMaxWidth().height(4.dp)) {
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}
