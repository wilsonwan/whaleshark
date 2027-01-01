package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal sealed interface PaletteTarget {
    val key: String

    data class Session(val at: SessionAt) : PaletteTarget {
        override val key = "session/${at.connection}/${at.session}"
    }

    class Folder(val folder: JoinedProject) : PaletteTarget {
        override val key = "folder/${folder.id}"
    }

    data class Setting(val id: String) : PaletteTarget {
        override val key = "setting/$id"
    }

    data class Tab(val place: Place) : PaletteTarget {
        override val key = "tab/$place"
    }

    enum class Command : PaletteTarget {
        START,
        ADD_FOLDER,
        ADD_CONNECTION,
        SETTINGS;

        override val key
            get() = "command/$name"
    }
}

internal class PaletteItem(
    val target: PaletteTarget,
    val name: String,
    val icon: ImageVector,
    val detail: String? = null,
    val unavailable: String? = null,
    keywords: String = "",
) {
    private val title = name.folded()
    private val text = if (keywords.isEmpty()) title else "$title ${keywords.folded()}"

    fun matches(words: List<String>) = words.all { it in text }

    fun rank(query: String, words: List<String>) =
        when {
            title == query -> 0
            title.startsWith(query) -> 1
            words.all { it in title } -> 2
            else -> 3
        }
}

internal val HomeSource.paletteProblem
    get() =
        when {
            connected == null -> "$name is offline"
            directory.cursor == null -> "Waiting for the list from $name"
            else -> null
        }

private val managed =
    mapOf(
        "connections" to "manage computers",
        "projects" to "manage directories",
        "agents" to "manage",
        "archived" to "view history",
    )

private fun Place.paletteWords() =
    when (this) {
        Place.MISSIONS -> "missions plans"
        Place.AUTOMATIONS -> "schedule recurring tasks"
        Place.USAGE -> "limits costs tokens"
        Place.FORGE -> "pull requests issues reviews"
        Place.BOTS -> "webhooks"
        Place.SESSIONS -> ""
    }

private fun HomeSource.sessionItems() =
    directory.entities.values.mapNotNull { entity ->
        val session = entity.data as? EntityData.Session ?: return@mapNotNull null
        val of = session.mission?.takeIf { session.parent == null }
        val part = of?.part
        val named =
            when {
                of == null -> null
                part == null -> directory.mission(of.id)?.takeIf { it.session == entity.id }?.title
                else -> directory.threadOf(of.id, part)?.takeIf { it.session == entity.id }?.title
            }
        val title = named.orEmpty().ifBlank { session.title }.oneLine().ifBlank { "New session" }
        val folder = directory.project(session.project)
        val where =
            if (session.project == NO_FOLDER || folder?.withoutFolder == true) "Without a folder"
            else folder?.name?.oneLine() ?: "Unknown folder"
        val item =
            PaletteItem(
                PaletteTarget.Session(SessionAt(id, entity.id)),
                title,
                LineIcons.messagesSquare,
                "$where · $name",
                paletteProblem,
                session.title.takeUnless { it == title }.orEmpty(),
            )
        session to item
    }

internal class CommandPalette(
    sources: List<HomeSource>,
    places: List<Place>,
    starting: String?,
    private val settings: SettingsKeywords,
) {
    private val byId = sources.associateBy { it.id }
    private val sessions =
        sources.flatMap { it.sessionItems() }.sortedByDescending { it.first.lastActivity }
    private val recent = sessions.filter { it.first.archivedAt == null }.take(9).map { it.second }
    private val folders =
        joinProjects(sources.map { it.id to it.directory }).mapNotNull { folder ->
            if (folder.places.any { it.project.id == NO_FOLDER }) return@mapNotNull null
            val copies = folder.places.map { byId.getValue(it.machine) }
            val first = folder.places.first().project
            val path = first.data.path.marked().ifEmpty { "Folder ID ${first.id}" }
            PaletteItem(
                PaletteTarget.Folder(folder),
                folder.name,
                LineIcons.folder,
                "${folder.computers(sources)} · $path",
                if (copies.all { it.paletteProblem != null }) "No copy connected" else null,
                folder.places.joinToString(" ") {
                    "${it.project.data.name} ${it.project.data.path}"
                },
            )
        }

    private fun setting(entry: SettingsEntry) =
        PaletteItem(
            PaletteTarget.Setting(entry.id),
            entry.title,
            entry.icon,
            when {
                entry.place -> null
                entry.parent != null -> settingsEntries.find { it.id == entry.parent }?.title
                else -> "Settings"
            },
            if (entry.id == "archived" && byId.values.none { it.sessions != null })
                "Connect a computer first"
            else null,
        )

    private val commands = buildList {
        val problem =
            when {
                sources.any { it.paletteProblem == null } -> null
                sources.any { it.connected != null } -> "Waiting for the folder list"
                else -> "Connect a computer first"
            }
        add(
            PaletteItem(
                PaletteTarget.Command.START,
                "New session",
                LineIcons.squarePen,
                unavailable =
                    when {
                        problem != null -> problem
                        starting == null || starting !in byId -> "Add a folder first"
                        else -> byId.getValue(starting).paletteProblem
                    },
                keywords = "start a session create chat conversation",
            )
        )
        add(
            PaletteItem(
                PaletteTarget.Command.ADD_FOLDER,
                "Add a folder",
                LineIcons.folderPlus,
                unavailable = problem,
                keywords = "new directory open repository",
            )
        )
        add(
            PaletteItem(
                PaletteTarget.Command.ADD_CONNECTION,
                "Add a connection",
                LineIcons.plus,
                keywords = "new computer server pair connect",
            )
        )
        add(
            PaletteItem(
                PaletteTarget.Command.SETTINGS,
                "Settings",
                LineIcons.settings,
                keywords = "open preferences options",
            )
        )
        for (place in places) {
            if (place == Place.SESSIONS) continue
            add(
                PaletteItem(
                    PaletteTarget.Tab(place),
                    place.label,
                    place.icon,
                    keywords = "open ${place.paletteWords()}",
                )
            )
        }
    }

    fun find(typed: String): List<PaletteItem> {
        val query = typed.folded().trim().replace(spaces, " ")
        if (query.isEmpty())
            return commands + settingsEntries.filter { it.id in managed }.map(::setting) + recent
        val words = query.split(' ')
        return buildList {
            addAll(commands.filter { it.matches(words) })
            addAll(settings.matches(query, managed).map(::setting))
            addAll(folders.filter { it.matches(words) })
            for ((_, item) in sessions) if (item.matches(words)) add(item)
        }
            .sortedBy { it.rank(query, words) }
    }

    private companion object {
        val spaces = Regex("\\s+")
    }
}
