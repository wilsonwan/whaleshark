package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.staticCompositionLocalOf

/** What leads to the page of a project and from it to its sessions, by the id of a connection. */
internal class ProjectDoors(
    val project: (connection: String, project: String) -> Unit,
    val session: (connection: String, session: String) -> Unit,
    val place: (connection: String, session: SessionRow, place: SessionView) -> Unit,
    val addFolder: (connection: String) -> Unit = {},
    /** Opens a mission, or null for one that this app does not have. */
    val mission: (connection: String, mission: String) -> (() -> Unit)? = { _, _ -> null },
)

internal val LocalProjectDoors = staticCompositionLocalOf<ProjectDoors?> { null }
