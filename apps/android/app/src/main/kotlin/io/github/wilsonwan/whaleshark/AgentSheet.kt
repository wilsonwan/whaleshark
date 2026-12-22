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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** How long a sheet takes to change its height or its page, in milliseconds. */
internal const val SHEET_CHANGE = 220
private const val SLIDE_PART = 10
private const val ALL_MODELS_PART = 0.84f

private enum class SheetPage {
    MODEL,
    ALL,
    PERMISSIONS,
    SWITCH,
}

private fun saved(ref: ModelRef?) = listOf(ref?.agent, ref?.model)

private fun restored(texts: List<String?>) = texts[0]?.let { ModelRef(it, texts[1]) }

private val refSaver = listSaver<ModelRef?, String?>({ saved(it) }, { restored(it) })

private val basisSaver =
    listSaver<ShortListBasis, List<String?>>(
        { basis ->
            listOf(saved(basis.current), listOf("${basis.starred.size}")) +
                (basis.starred + basis.recent).map { saved(it) }
        },
        { lists ->
            val refs = lists.drop(2).mapNotNull { restored(it) }
            val starred = checkNotNull(lists[1][0]).toInt()
            ShortListBasis(restored(lists[0]), refs.take(starred), refs.drop(starred))
        },
    )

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
    title: String = "Model",
    automatic: Automatic? = null,
    options: (@Composable () -> Unit)? = null,
    close: () -> Unit,
) {
    val lists = choices.lists
    val current = choices.current(running)
    var page by rememberSaveable { mutableStateOf(SheetPage.MODEL) }
    var askedOn by rememberSaveable { mutableStateOf(SheetPage.MODEL) }
    var asked by rememberSaveable(stateSaver = refSaver) { mutableStateOf(null) }
    var chip by rememberSaveable { mutableStateOf<String?>(null) }
    var browsed by rememberSaveable { mutableStateOf(false) }
    val search = rememberTextFieldState()
    var kept by
        rememberSaveable(stateSaver = basisSaver) {
            mutableStateOf(choices.shortListBasis(current, lists.recent))
        }
    val busy = choices.busy || choices.switching?.busy == true
    val basis =
        if (choices.outdated(kept, current, busy)) choices.shortListBasis(current, lists.recent)
        else kept
    LaunchedEffect(basis) { kept = basis }

    val read =
        if (browsed) choices.offered.map { it.id }
        else (basis.starred + basis.recent).map { it.agent }
    val wanted = read.filter(choices::usable).toSet()
    LaunchedEffect(lists, wanted) { lists.readAlso(wanted) }
    DisposableEffect(lists) { onDispose { lists.readAlso(emptySet()) } }

    fun startWith(ref: ModelRef, before: ModelRef?) {
        val next = choices.shortListBasis(ref, lists.recent)
        kept = next.copy(recent = listOfNotNull(before) + next.recent)
    }
    fun pick(ref: ModelRef) {
        if (busy) return
        val models = choices.models
        val model = models.find { it.id == ref.model }
        val listed = model != null || ref.model == null
        when {
            ref.agent == choices.agent?.id && listed ->
                choices.chooseModel(
                    if (ref == current && choices.choice.offeredBy(models)) choices.choice
                    else choices.pick(model)
                )
            !choices.usable(ref.agent) -> {
                chip = ref.agent
                return
            }
            choices.starting -> choices.chooseOther(ref)
            choices.switching != null && ref.agent != choices.agentId -> {
                asked = ref
                askedOn = page
                page = SheetPage.SWITCH
                return
            }
            else -> return
        }
        if (page == SheetPage.ALL) {
            startWith(ref, current)
            page = SheetPage.MODEL
        }
    }
    fun back() {
        page = if (page == SheetPage.SWITCH) askedOn else SheetPage.MODEL
    }
    val target =
        asked?.let { ref ->
            choices.agents.find { it.id == ref.agent && it.state == AgentState.READY }
        }
    LaunchedEffect(page, choices.agentId, target == null) {
        if (page != SheetPage.SWITCH) return@LaunchedEffect
        val ref = asked
        if (ref != null && ref.agent == choices.agentId) {
            startWith(ref, kept.current)
            page = SheetPage.MODEL
        } else if (target == null) back()
    }

    Sheet(title, close, heading = false, middle = true) {
        BackHandler(page != SheetPage.MODEL) { back() }
        AnimatedContent(
            page,
            Modifier.weight(1f, fill = false).fillMaxWidth(),
            transitionSpec = { turn() },
        ) { shown ->
            Column(
                if (shown == SheetPage.ALL) Modifier.windowPart(ALL_MODELS_PART) else Modifier
            ) {
                when (shown) {
                    SheetPage.MODEL -> {
                        SheetHeader(title, LineIcons.x, "Close", "close-sheet", close)
                        BusyLine(busy)
                        ModelPage(
                            choices,
                            running,
                            choices.shortList(basis),
                            automatic,
                            options,
                            { pick(it) },
                            all = {
                                search.clearText()
                                chip = choices.agent?.id
                                browsed = true
                                page = SheetPage.ALL
                            },
                            permissions = { page = SheetPage.PERMISSIONS },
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
                            search,
                            chip,
                            basis.starred + basis.recent,
                            { chip = it },
                            { pick(it) },
                            close,
                        )
                    }
                    SheetPage.PERMISSIONS -> PermissionsPage(choices) { back() }
                    SheetPage.SWITCH -> {
                        BusyLine(busy)
                        val switching = choices.switching
                        val ref = asked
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
    if (busy || current == null) return false
    val first = basis.current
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
