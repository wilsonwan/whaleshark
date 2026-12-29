package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.launch

/** Android opens this when a widget is placed and when the person changes it later. */
class WidgetSettingsActivity : ComponentActivity() {
    override fun onResume() {
        super.onResume()
        (application as WhalesharkApp).phone.refreshWallpaper()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val app = application as WhalesharkApp
        val id =
            intent.getIntExtra(
                AppWidgetManager.EXTRA_APPWIDGET_ID,
                AppWidgetManager.INVALID_APPWIDGET_ID,
            )
        val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(id)?.provider
        if (provider == null) return finish()
        setResult(
            Activity.RESULT_OK,
            Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id),
        )
        app.widgets.draw()
        app.widgets.wanted()
        setContent {
            if (!app.coloursReady) return@setContent
            WhalesharkTheme(colours = app.phone.colours) {
                CompositionLocalProvider(LocalPhoneSettings provides app.phone) {
                    Surface(color = MaterialTheme.colorScheme.background) {
                        Box(
                            Modifier.fillMaxSize()
                                .windowInsetsPadding(
                                    WindowInsets.safeDrawing.only(
                                        WindowInsetsSides.Top + WindowInsetsSides.Horizontal
                                    )
                                )
                        ) {
                            WidgetSettings(
                                app,
                                id,
                                usage = provider.className == LimitsWidget::class.java.name,
                                back = ::finish,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WidgetSettings(app: WhalesharkApp, id: Int, usage: Boolean, back: () -> Unit) {
    var stored by remember(id) { mutableStateOf<WidgetChoice?>(null) }
    LaunchedEffect(id) { stored = app.widgets.choice(id) }
    val choice = stored ?: return
    fun choose(next: WidgetChoice) {
        stored = next
        app.scope.launch {
            if (!app.widgets.choose(id, next)) {
                val saved = app.widgets.choice(id)
                if (stored === next) stored = saved
                Toast.makeText(app, "Could not save widget settings.", Toast.LENGTH_SHORT).show()
            }
        }
    }
    if (usage) {
        val state by app.widgets.state.collectAsState()
        UsageWidgetPage(state?.limits?.items.orEmpty().map { it.agent }, choice, back, ::choose)
    } else {
        val machines by app.shell.machines.collectAsState()
        SessionsWidgetPage(
            machines.orEmpty().map { it.entry.id to it.name },
            choice,
            back,
            ::choose,
        )
    }
}

/** [computers] are the ids and names of the connections. */
@Composable
internal fun SessionsWidgetPage(
    computers: List<Pair<String, String>>,
    choice: WidgetChoice,
    back: () -> Unit,
    choose: (WidgetChoice) -> Unit,
) =
    Page("Sessions widget", back) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Group("Show")
            for (rows in WidgetRows.entries) SwitchRow(
                rows.title,
                "widget-rows-${rows.name}",
                rows in choice.rows,
                rows.detail,
            ) {
                choose(choice.copy(rows = choice.rows.with(rows, it)))
            }
            if (computers.size > 1 || computers.any { it.first in choice.withoutComputers }) {
                Group("Computers")
                for ((id, name) in computers) SwitchRow(
                    name.oneLine(),
                    "widget-computer-$id",
                    id !in choice.withoutComputers,
                ) {
                    choose(choice.copy(withoutComputers = choice.withoutComputers.with(id, !it)))
                }
            }
        }
    }

@Composable
internal fun UsageWidgetPage(
    agents: List<String>,
    choice: WidgetChoice,
    back: () -> Unit,
    choose: (WidgetChoice) -> Unit,
) =
    Page("Usage limits widget", back) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Group("Agents", "In its smallest size, the widget shows the limit with the least left")
            val known = (agents + choice.withoutAgents).distinct()
            if (known.isEmpty()) Caption("Open Whaleshark once, and the agents are here")
            for (agent in known) SwitchRow(
                usageAgentName(agent),
                "widget-agent-$agent",
                agent !in choice.withoutAgents,
            ) {
                choose(choice.copy(withoutAgents = choice.withoutAgents.with(agent, !it)))
            }
        }
    }
