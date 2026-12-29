package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.projectsIcon

@Composable
internal fun missionSearch(view: MissionListState, text: String): HeaderSearch {
    val returns = !view.startsSearch
    SideEffect { view.searchOpened() }
    return HeaderSearch(
        text,
        "Search projects",
        "projects-search",
        view::seek,
        returns = returns,
        close = view::closeSearch,
    )
}

private val MissionFilter.icon
    get() =
        when (this) {
            MissionFilter.ALL -> projectsIcon
            MissionFilter.PINNED -> LineIcons.pin
            MissionFilter.ARCHIVED -> LineIcons.archive
        }

@Composable
internal fun FilterButton(view: MissionListState, shape: Shape) {
    var open by rememberSaveable { mutableStateOf(false) }
    val chosen = view.filter
    Box {
        RoundAction(
            LineIcons.funnel,
            "Filter: ${chosen.label}",
            "projects-filter",
            active = chosen != MissionFilter.ALL,
            shape = shape,
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            for (filter in MissionFilter.entries) {
                if (filter == MissionFilter.ARCHIVED)
                    HorizontalDivider(Modifier.padding(vertical = 4.dp))
                MenuItem(
                    filter.label,
                    filter.icon,
                    "projects-filter-$filter",
                    chosen = filter == chosen,
                ) {
                    open = false
                    view.filter = filter
                }
            }
        }
    }
}

/** Says that the [filter] and the [search] leave no project. */
@Composable
internal fun NothingHere(filter: MissionFilter, search: String, all: () -> Unit) =
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            if (search.isEmpty()) filter.none else filter.noMatch(revealHidden(search).text),
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        if (filter != MissionFilter.ALL)
            Action(
                "Show all projects",
                "projects-all",
                Modifier.padding(top = 8.dp),
                onClick = all,
            )
    }

@Composable
internal fun ArchivedMatches(count: Int, show: () -> Unit) =
    Action(
        if (count == 1) "1 archived project matches" else "$count archived projects match",
        "projects-archived-matches",
        Modifier.padding(horizontal = 12.dp),
        onClick = show,
    )
