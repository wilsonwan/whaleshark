package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.projectsIcon
import io.github.wilsonwan.whaleshark.theme.rowCorner

private const val PROJECTS_ARE_FOR =
    "A project is one conversation. Its coordinator gives the work to sessions that run side by side, and comes to you when it needs you."

/** What the rows of the list do, which is the same object for as long as the list is there. */
@Stable
internal class MissionRowActs(
    val swipes: Swipes,
    val open: (MissionRow) -> Unit,
    val select: (MissionRow) -> Unit,
    val choose: (MissionRow, MissionChoice) -> Unit,
)

private val noSides = SwipeSides<MissionChoice>(null, emptyList(), null)

internal fun MissionRow.swipeSides(): SwipeSides<MissionChoice> {
    val choices = listOf(this).choices().filter { it.able(listOf(this)) }
    return SwipeSides(
        listOf(MissionChoice.PIN, MissionChoice.UNPIN).find { it in choices },
        listOf(MissionChoice.RENAME, MissionChoice.ARCHIVE, MissionChoice.BRING_BACK).filter {
            it in choices
        },
        far = null,
    )
}

/** The picture that the person gave the project, or the one of all projects. */
@Composable
internal fun MissionIcon(icon: String, color: MissionColor?, room: Dp) =
    if (icon.isEmpty())
        Icon(
            projectsIcon,
            contentDescription = null,
            Modifier.size(iconSize),
            tint = color?.strong ?: MaterialTheme.colorScheme.onSurfaceVariant,
        )
    else
        Box(
            if (color == null) Modifier
            else Modifier.size(room).background(color.soft, MaterialTheme.shapes.small),
            Alignment.Center,
        ) {
            Text(
                icon,
                Modifier.clearAndSetSemantics {},
                maxLines = 1,
                softWrap = false,
                style = MaterialTheme.typography.titleLarge,
            )
        }

/** [chosen] is null while no project is selected. */
@Composable
internal fun MissionLine(
    row: MissionRow,
    age: String,
    label: String,
    open: Boolean,
    chosen: Boolean?,
    acts: MissionRowActs,
    modifier: Modifier = Modifier,
) {
    val sides = remember(row, chosen == null) { if (chosen == null) row.swipeSides() else noSides }
    Box(modifier) {
        SwipeRow(
            acts.swipes,
            row.key,
            sides,
            { choice, done ->
                acts.choose(row, choice)
                done(false)
            },
        ) { openedOr ->
            LineContent(row, age, label, open, chosen, sides, acts, openedOr)
        }
    }
}

@Composable
private fun LineContent(
    row: MissionRow,
    age: String,
    label: String,
    open: Boolean,
    chosen: Boolean?,
    sides: SwipeSides<MissionChoice>,
    acts: MissionRowActs,
    openedOr: (() -> Unit) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val press = { if (chosen == null) acts.open(row) else acts.select(row) }
    Surface(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .alpha(if (row.stale) STALE_ALPHA else 1f)
            .clip(RoundedCornerShape(rowCorner))
            .combinedClickable(
                enabled = chosen == null || row.reachable,
                onLongClickLabel = "Select".takeIf { chosen == null && row.reachable },
                // Without an action, a hold would open the project like a press.
                onLongClick = { if (row.reachable) acts.select(row) },
                hapticFeedbackEnabled = row.reachable,
                onClick = { openedOr(press) },
            )
            .testTag("project-${row.id}")
            .semantics { selected = chosen ?: open }
            .clearAndSetSemantics {
                contentDescription = label
                if (chosen != null) stateDescription = if (chosen) "Selected" else "Not selected"
                else if (row.reachable)
                    customActions =
                        (listOfNotNull(sides.start) + sides.end).map { choice ->
                            CustomAccessibilityAction(choice.label) {
                                acts.choose(row, choice)
                                true
                            }
                        } +
                            CustomAccessibilityAction("Select") {
                                acts.select(row)
                                true
                            }
            },
        color = if (chosen ?: open) colors.surfaceBright else Color.Transparent,
        contentColor = colors.onSurface,
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            val iconWidth =
                with(LocalDensity.current) {
                    maxOf(36.dp, MaterialTheme.typography.titleLarge.fontSize.toDp() * 1.4f)
                }
            if (chosen != null) SelectionBox(chosen, row.reachable)
            Box(Modifier.width(iconWidth), Alignment.Center) {
                MissionIcon(row.icon, row.color, iconWidth)
            }
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        row.name,
                        Modifier.weight(1f),
                        fontWeight = if (row.calls) FontWeight.Medium else FontWeight.Normal,
                        maxLines = rowLines(),
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    val end = Modifier.padding(start = 12.dp)
                    if (row.unread)
                        Dot(
                            LocalWhalesharkColors.current[ColorTokens.statusWorking],
                            end.testTag("project-unread"),
                        )
                    else
                        Text(
                            age,
                            end,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                            style = MaterialTheme.typography.bodySmall,
                        )
                }
                SecondLine(row)
            }
        }
    }
}

@Composable
private fun SelectionBox(chosen: Boolean, enabled: Boolean) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(7.dp)
    val edge = if (enabled) colors.onSurfaceVariant else colors.outlineVariant
    Box(
        Modifier.size(iconSize)
            .then(
                if (chosen) Modifier.background(colors.primary, shape)
                else Modifier.border(1.5.dp, edge, shape)
            )
            .testTag("project-box"),
        Alignment.Center,
    ) {
        if (chosen)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(16.dp),
                tint = colors.onPrimary,
            )
    }
}

@Composable
private fun SecondLine(row: MissionRow) {
    val waits = row.waits.takeIf { it > 0 }?.let { "$it for you" }
    val line = row.line
    if (waits == null && line.isEmpty()) return
    val amber = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    Text(
        buildAnnotatedString {
            if (waits != null) withStyle(SpanStyle(amber)) { append(waits) }
            if (waits != null && line.isNotEmpty()) append(" · ")
            append(line.joinToString(" · "))
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = rowLines(),
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** Stands below the heading of the pinned projects while there are none. */
@Composable
internal fun NonePinned() =
    Text(
        "Pinned projects stay up here.",
        Modifier.fillMaxWidth()
            .padding(horizontal = 16.dp)
            .background(fillColor(), RoundedCornerShape(rowCorner))
            .padding(horizontal = 16.dp, vertical = 14.dp)
            .testTag("projects-none-pinned"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

/** The page without a project to show, with what stands [below] it. */
@Composable
internal fun ColumnScope.NoMissions(
    able: Boolean,
    create: () -> Unit,
    /** Shows the archived ones, when there are any. */
    archived: (() -> Unit)?,
    /** Whether nothing stands below it, so that it can take the middle of the page. */
    alone: Boolean,
    modifier: Modifier = Modifier,
    below: LazyListScope.() -> Unit,
) =
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val height = maxHeight
        LazyColumn(modifier.fillMaxSize().testTag("projects")) {
            item("about") {
                Column(
                    Modifier.fillMaxWidth()
                        .heightIn(min = if (alone) height else 0.dp)
                        .padding(horizontal = 32.dp, vertical = 24.dp),
                    Arrangement.Center,
                    Alignment.CenterHorizontally,
                ) {
                    Tiles()
                    Text(
                        "Give away a stream of work",
                        Modifier.padding(top = 24.dp).semantics { heading() },
                        textAlign = TextAlign.Center,
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        PROJECTS_ARE_FOR,
                        Modifier.widthIn(max = 420.dp).padding(top = 8.dp, bottom = 16.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    Action(
                        "New project",
                        "project-new",
                        enabled = able,
                        look = Look.FILLED,
                        icon = LineIcons.plus,
                        onClick = create,
                    )
                    if (archived != null)
                        Action("Show archived projects", "projects-archived", onClick = archived)
                }
            }
            below()
        }
    }

private val tiles =
    listOf(
        LineIcons.gitBranch to 0.35f,
        LineIcons.messagesSquare to 0.7f,
        projectsIcon to 1f,
        LineIcons.circleCheck to 0.7f,
        LineIcons.bell to 0.35f,
    )

@Composable
private fun Tiles() =
    Row(Modifier.clearAndSetSemantics {}, Arrangement.spacedBy(8.dp)) {
        val colors = MaterialTheme.colorScheme
        for ((icon, strength) in tiles) {
            val middle = strength == 1f
            Box(
                Modifier.size(44.dp)
                    .alpha(strength)
                    .background(
                        if (middle) colors.primary else fillColor(),
                        RoundedCornerShape(14.dp),
                    ),
                Alignment.Center,
            ) {
                Icon(
                    icon,
                    contentDescription = null,
                    Modifier.size(iconSize),
                    tint = if (middle) colors.onPrimary else colors.onSurfaceVariant,
                )
            }
        }
    }
