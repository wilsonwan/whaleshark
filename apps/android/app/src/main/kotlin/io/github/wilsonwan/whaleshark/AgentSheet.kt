package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.ModeEnforcer
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.ThinkingLevel
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** What the rail shows for the starred models. */
private const val STARRED = "*"

@Composable
internal fun AgentSheet(
    choices: AgentChoices,
    running: Running,
    automatic: Automatic? = null,
    close: () -> Unit,
) {
    val agent = choices.agent
    val search = rememberTextFieldState()
    val query = search.text.toString().take(ProtocolLimits.MAX_MODEL_NAME_LENGTH)
    var picked by rememberSaveable { mutableStateOf(agent?.id) }
    var modes by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(agent?.id) { if (picked != STARRED) picked = agent?.id }
    val stars = choices.stars
    val shown = picked.takeIf { it != STARRED || stars != null } ?: agent?.id
    val title = "Agent and model"
    Sheet(title, close, tall = true, heading = false) {
        if (modes) {
            PermissionPage(choices) { modes = false }
            return@Sheet
        }
        if (automatic != null) {
            Option(
                "Automatic",
                "preset-automatic",
                automatic.selected,
                detail = automatic.detail,
                choose = automatic.choose,
            )
            HorizontalDivider()
        }
        SheetSearch(search, "Search models", "model-search")
        HorizontalDivider()
        Row(Modifier.weight(1f)) {
            AgentRail(choices, shown, stars != null) { id ->
                picked = id
                val ready = choices.agents.find { it.id == id }?.state == AgentState.READY
                if (choices.starting && ready) choices.chooseAgent(id)
            }
            VerticalDivider()
            Column(Modifier.weight(1f)) {
                if (choices.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                stars?.failure?.let {
                    Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { MessageLine(it) }
                }
                val other = choices.agents.find { it.id == shown && it.id != agent?.id }
                when {
                    shown == STARRED && stars != null ->
                        StarShelf(choices, stars, query) { picked = it }
                    other != null && other.state != AgentState.READY ->
                        Quiet(LineIcons.circleAlert, "${other.displayName}: ${other.reason}")
                    other != null && choices.switching != null ->
                        SwitchPanel(choices, choices.switching, other)
                    else -> AgentModels(choices, query)
                }
            }
        }
        if (choices.chosen && query.isBlank() && (shown == agent?.id || shown == STARRED))
            SheetEnd(choices, running) { modes = true }
    }
}

/** A choice above the agents that leaves the agent and the model to someone else. */
internal class Automatic(val selected: Boolean, val detail: String, val choose: () -> Unit)

private val Agent.reason
    get() = message?.oneLine()?.takeIf { it.isNotBlank() } ?: state.name

@Composable
private fun AgentRail(
    choices: AgentChoices,
    shown: String?,
    starred: Boolean,
    pick: (String) -> Unit,
) {
    Column(
        Modifier.width(64.dp)
            .verticalScroll(rememberScrollState())
            .selectableGroup()
            .testTag("agents")
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterHorizontally,
    ) {
        if (starred)
            RailButton(
                "Starred models",
                "agent-starred",
                shown == STARRED,
                null,
                { pick(STARRED) },
            ) {
                StarMark(filled = false, Modifier.size(24.dp))
            }
        for (agent in choices.offered) {
            val ready = agent.state == AgentState.READY
            RailButton(
                agent.displayName,
                "agent-${agent.id}",
                agent.id == shown,
                agent.reason.takeUnless { ready },
                { pick(agent.id) },
            ) {
                Box(Modifier.alpha(if (ready) 1f else BLOCKED_ALPHA)) {
                    AgentIcon(agent.id, size = 24.dp)
                }
            }
        }
    }
}

@Composable
private fun RailButton(
    name: String,
    tag: String,
    selected: Boolean,
    state: String?,
    pick: () -> Unit,
    mark: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(touchTarget)
            .clip(MaterialTheme.shapes.medium)
            .background(if (selected) colors.secondaryContainer else Color.Transparent)
            .selectable(selected, role = Role.RadioButton, onClick = pick)
            .testTag(tag)
            .semantics {
                contentDescription = name
                if (state != null) stateDescription = state
            },
        contentAlignment = Alignment.Center,
    ) {
        mark()
    }
}

private const val BLOCKED_ALPHA = 0.4f

@Composable
private fun ColumnScope.AgentModels(choices: AgentChoices, query: String) {
    val agent = choices.agent
    val connection = choices.connection
    when {
        agent == null -> Quiet(LineIcons.bot, "No agent can run")
        !agent.models -> Quiet(LineIcons.bot, "${agent.displayName} uses its own default model.")
        connection == null -> Quiet(LineIcons.circleAlert, "Not connected.")
        else ->
            when (val read = choices.read) {
                null -> Quiet(LineIcons.clock, "Loading models…")
                is SessionResult.Failure -> {
                    Quiet(LineIcons.circleAlert, read.displayMessage())
                    Action(
                        "Try again",
                        "reload-models",
                        icon = LineIcons.refreshCw,
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    ) {
                        choices.lists.retry(connection, agent.id)
                    }
                }
                is SessionResult.Success ->
                    key(agent.id) {
                        ModelOptions(
                            agent.displayName,
                            choices.models,
                            choices.choice,
                            query,
                            marked = choices.chosen,
                            stars =
                                choices.stars?.let { stars ->
                                    ModelStars(stars) {
                                        FavoriteModel(agent.id, it.id, it.name, it.provider)
                                    }
                                },
                        ) {
                            choices.chooseModel(choices.pick(it))
                        }
                    }
            }
    }
}

private fun AgentChoices.pick(model: AgentModel?) =
    when {
        model == null -> ModelChoice()
        starting -> ModelChoice(model.id, ultracode = choice.ultracode)
        else -> choice.switchTo(model)
    }

/** The stars of a list of one agent's models. */
internal class ModelStars(val stars: Stars, val favorite: (AgentModel) -> FavoriteModel)

@Composable
private fun ColumnScope.StarShelf(
    choices: AgentChoices,
    stars: Stars,
    query: String,
    browse: (String) -> Unit,
) {
    val connection = choices.connection
    val listed = choices.offered.map { it.id }.toSet()
    val agents = stars.models.map { it.agent }.filter { it in listed }.toSet()
    DisposableEffect(choices.lists, agents) {
        choices.lists.readAlso(agents)
        onDispose { choices.lists.readAlso(emptySet()) }
    }
    fun offered(agent: String) = connection?.let {
        (choices.lists.current(it, agent) as? SessionResult.Success)?.value
    }
    val words = query.trim().lowercase()
    val shown =
        stars.models.filter { star ->
            star.agent in listed &&
                offered(star.agent)?.any { it.id == star.model } != false &&
                listOfNotNull(star.name, star.provider, star.model).any {
                    words.isEmpty() || words in it.lowercase()
                }
        }
    val running = choices.choice.running(choices.models)
    LazyColumn(
        Modifier.weight(1f).selectableGroup().testTag("starred-models"),
        contentPadding = PaddingValues(vertical = 8.dp),
    ) {
        if (shown.isEmpty())
            item {
                Text(
                    if (stars.models.isEmpty())
                        "No starred models yet. Tap the star by a model to keep it here."
                    else "No matching models",
                    Modifier.padding(16.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        items(shown, { "${it.agent}/${it.model}" }) { star ->
            val model = offered(star.agent)?.find { it.id == star.model }
            val mine = star.agent == choices.agent?.id
            Option(
                (model?.name ?: star.name).oneLine(),
                "starred-${star.agent}-${star.model}",
                selected = choices.chosen && mine && running?.id == star.model,
                detail = (model?.provider ?: star.provider)?.oneLine(),
                icon = { AgentIcon(star.agent, size = 20.dp) },
                trailing = { StarToggle(true, star.name) { stars.toggle(star) } },
            ) {
                when {
                    mine && model != null -> choices.chooseModel(choices.pick(model))
                    choices.starting -> choices.chooseFavorite(star)
                    else -> browse(star.agent)
                }
            }
        }
    }
}

@Composable
private fun SwitchPanel(choices: AgentChoices, switching: AgentSwitching, target: Agent) {
    val next = target.displayName.oneLine()
    val now = choices.agent?.displayName?.oneLine() ?: choices.agentId.orEmpty()
    val mode = switching.mode(target)
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(16.dp).testTag("switch-panel"),
        Arrangement.spacedBy(12.dp),
    ) {
        Text(
            "Switch to $next?",
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            "The next message will carry a written record of the conversation to $next. The old conversation with $now will not resume. The model and thinking level reset to $next's defaults."
        )
        Text(
            "Switching alone sends no message. The server checks permissions and may lower the mode or refuse the switch.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        when (mode) {
            Switched.Refused ->
                MessageLine(
                    "$next offers no mode with this session's permissions or fewer. Change the session's mode first."
                )
            is Switched.To ->
                if (mode.mode.wire != choices.mode)
                    Text("The expected mode is ${mode.mode.wire.modeName()}.")
            Switched.Unknown -> Unit
        }
        switching.reason?.let { MessageLine(it) }
        choices.failure?.let { MessageLine(it) }
        Action(
            "Switch",
            "switch-agent",
            icon = LineIcons.refreshCw,
            enabled = switching.reason == null && mode != Switched.Refused && !switching.busy,
        ) {
            switching.switch(target)
        }
    }
}

@Composable
private fun SheetEnd(choices: AgentChoices, running: Running, permissions: () -> Unit) {
    val model = running.model
    val speed = model?.fast == true && (choices.starting || choices.agent?.id == SWITCHES_SPEED)
    val ultracode = choices.ultracode && choices.agent?.id == ULTRACODE_AGENT
    val modes = choices.mode != null && choices.offers.isNotEmpty()
    val levels = running.levels.takeIf { model != null }.orEmpty()
    if (levels.isEmpty() && !speed && !ultracode && !modes && choices.failure == null) return
    HorizontalDivider()
    Column(Modifier.padding(start = 16.dp, top = 8.dp, end = 8.dp, bottom = 8.dp)) {
        if (choices.switching == null || choices.agent?.id == choices.agentId)
            choices.failure?.let { MessageLine(it) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            val colors = MaterialTheme.colorScheme
            Text(
                if (levels.isEmpty() && running.level == null) AnnotatedString("")
                else
                    buildAnnotatedString {
                        withStyle(SpanStyle(color = colors.onSurfaceVariant)) { append("Thinking") }
                        append(" ")
                        val level = running.levelName
                        if (level == null)
                            withStyle(SpanStyle(color = colors.onSurfaceVariant)) {
                                append(SET_BY_AGENT)
                            }
                        else
                            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                                append(revealHidden(level))
                            }
                    },
                Modifier.weight(1f)
                    .then(
                        if (running.level != null && running.listed == null)
                            Modifier.testTag("thinking-gone")
                        else Modifier
                    ),
                inlineContent = marks,
            )
            if (ultracode)
                ToggleChip(
                    "Ultracode",
                    "ultracode",
                    null,
                    choices.choice.ultracode,
                    enabled = !choices.busy,
                ) {
                    choices.chooseModel(choices.choice.copy(ultracode = it))
                }
            if (model != null && speed)
                IconToggle(LineIcons.zap, "Fast mode", "fast", choices.choice.fast, !choices.busy) {
                    choices.chooseModel(choices.choice.copy(model = model.id, fast = it))
                }
            if (modes) {
                val mode = checkNotNull(choices.mode)
                IconAction(
                    mode.modeIcon(),
                    "Permission mode: ${mode.modeName()}",
                    "sheet-mode",
                    enabled = !choices.modeBusy && choices.connection != null,
                    onClick = permissions,
                )
            }
        }
        fun choose(level: String) =
            choices.chooseModel(
                ModelChoice(model?.id, level, choices.choice.fast, choices.choice.ultracode)
            )
        val only = levels.singleOrNull()
        when {
            levels.size > 1 ->
                LevelSlider(
                    levels,
                    running.level,
                    model?.defaultThinkingLevel,
                    !choices.busy,
                    ::choose,
                )
            only != null && running.level != null && running.listed == null ->
                ToggleChip(
                    revealHidden(only.name).text,
                    "thinking-only",
                    null,
                    false,
                    enabled = !choices.busy,
                ) {
                    choose(only.id)
                }
        }
    }
}

/** One stop for each level, from the least thinking to the most. */
@Composable
private fun LevelSlider(
    levels: List<ThinkingLevel>,
    current: String?,
    default: String?,
    enabled: Boolean,
    choose: (String) -> Unit,
) {
    val index = levels.indexOfFirst { it.id == current }
    val last = levels.lastIndex
    val state =
        remember(levels, index) {
            SliderState(index.coerceAtLeast(0).toFloat(), last - 1, 0f..last.toFloat())
        }
    var moved by remember(levels, index) { mutableStateOf(false) }
    LaunchedEffect(enabled) {
        if (enabled) {
            state.value = index.coerceAtLeast(0).toFloat()
            moved = false
        }
    }
    val at = state.value.roundToInt().coerceIn(0, last)
    Slider(
        state = state,
        onValueChange = {
            moved = true
            state.value = it
        },
        modifier =
            Modifier.fillMaxWidth().testTag("thinking").semantics {
                contentDescription = "Thinking"
                stateDescription =
                    when {
                        index >= 0 || moved -> revealHidden(levels[at].name).text
                        current == null -> SET_BY_AGENT
                        else -> "Not offered"
                    }
            },
        enabled = enabled,
        onValueChangeFinished = {
            val stop = state.value.roundToInt().coerceIn(0, last)
            if (stop != index) choose(levels[stop].id)
        },
    )
    val mark = levels.indexOfFirst { it.id == default }
    if (mark >= 0)
        Layout(
            {
                Text(
                    DEFAULT_MARK,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.labelSmall,
                )
            },
            Modifier.fillMaxWidth().semantics { contentDescription = "" },
        ) { measurables, constraints ->
            val text = measurables.single().measure(constraints.copy(minWidth = 0))
            val inset = thumbInset.roundToPx()
            val center = inset + (constraints.maxWidth - 2 * inset) * mark / last
            layout(constraints.maxWidth, text.height) {
                text.place(
                    (center - text.width / 2).coerceIn(0, constraints.maxWidth - text.width),
                    0,
                )
            }
        }
}

/** Where Material's slider puts its first and last stop, from its edges. */
private val thumbInset = 10.dp

@Composable
private fun ColumnScope.PermissionPage(choices: AgentChoices, back: () -> Unit) {
    BackHandler(onBack = back)
    Row(
        Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        IconAction(LineIcons.arrowLeft, "Back", "permissions-back", onClick = back)
        Text(
            "Permissions",
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.titleLarge,
        )
    }
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .selectableGroup()
            .padding(bottom = 16.dp)
    ) {
        for (offer in choices.offers) {
            val wire = offer.mode.wire
            Option(
                wire.modeName(),
                "sheet-mode-$wire",
                selected = wire == choices.mode,
                enabled = !choices.modeBusy,
                detail =
                    listOfNotNull(
                            wire.modeAction(),
                            "The agent enforces this mode."
                                .takeIf { offer.enforcedBy == ModeEnforcer.AGENT },
                        )
                        .joinToString(". "),
                icon = { Icon(wire.modeIcon(), contentDescription = null, Modifier.size(24.dp)) },
            ) {
                back()
                choices.chooseMode(offer.mode)
            }
        }
    }
}

internal fun String.modeIcon() =
    when (this) {
        "ask" -> LineIcons.shieldQuestion
        "accept-edits" -> LineIcons.shieldCheck
        "full-access" -> LineIcons.shieldOff
        else -> LineIcons.shield
    }

private fun String.modeAction() =
    when (this) {
        "ask" -> "Asks before every change and command"
        "accept-edits" -> "Edits files, asks before commands"
        "auto" -> "Asks when something looks risky"
        "full-access" -> "Never asks first"
        else -> null
    }

@Composable
private fun IconToggle(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tag: String,
    checked: Boolean,
    enabled: Boolean,
    toggle: (Boolean) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .toggleable(checked, enabled, Role.Switch, onValueChange = toggle)
            .testTag(tag)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(36.dp)
                .background(
                    if (checked) colors.primaryContainer else Color.Transparent,
                    CircleShape,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = if (checked) colors.primary else colors.onSurfaceVariant,
            )
        }
    }
}

/** A star that keeps a model among the starred ones, or takes it out. */
@Composable
internal fun StarToggle(starred: Boolean, name: String, toggle: () -> Unit) {
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .toggleable(starred, role = Role.Checkbox) { toggle() }
            .semantics { contentDescription = "Star ${revealHidden(name).text}" },
        contentAlignment = Alignment.Center,
    ) {
        StarMark(starred, Modifier.size(20.dp))
    }
}

@Composable
private fun StarMark(filled: Boolean, modifier: Modifier) {
    val gold = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    val line = if (filled) gold else LocalContentColor.current
    Spacer(
        modifier.drawWithCache {
            val path = starPath(size.minDimension)
            val stroke = Stroke(1.6.dp.toPx(), join = StrokeJoin.Round)
            onDrawBehind {
                if (filled) drawPath(path, gold)
                drawPath(path, line, style = stroke)
            }
        }
    )
}

private fun starPath(side: Float): Path {
    val outer = side * 0.47f
    val inner = outer * 0.45f
    val center = Offset(side / 2, side * 0.53f)
    return Path().apply {
        for (point in 0 until 10) {
            val radius = if (point % 2 == 0) outer else inner
            val angle = -PI / 2 + point * PI / 5
            val x = center.x + radius * cos(angle).toFloat()
            val y = center.y + radius * sin(angle).toFloat()
            if (point == 0) moveTo(x, y) else lineTo(x, y)
        }
        close()
    }
}
