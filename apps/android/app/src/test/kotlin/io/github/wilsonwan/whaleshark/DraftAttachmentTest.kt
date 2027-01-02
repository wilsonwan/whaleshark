package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w480dp-h480dp-mdpi")
class DraftAttachmentTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun picturesOfAnyShapeAreShownAtOneSizeAndLeaveTheirAttachmentsEquallyTall() {
        val pictures = listOf(ImageBitmap(160, 20), ImageBitmap(20, 160), null)
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        pictures.forEachIndexed { index, picture ->
                            val file = PickedFile("$index.png", 12, true) { error("not opened") }
                            DraftAttachment(
                                UploadChip(file),
                                index,
                                false,
                                {},
                                null,
                                null,
                                picture,
                            ) {}
                        }
                    }
                }
            }
        }
        for (index in 0..1) {
            compose
                .onNodeWithTag("attachment-picture-$index")
                .assertWidthIsEqualTo(40.dp)
                .assertHeightIsEqualTo(40.dp)
        }
        // The button is in the middle of its attachment, so a taller one would have it lower.
        val tops =
            pictures.indices.map {
                compose.onNodeWithTag("remove-attachment-$it").getUnclippedBoundsInRoot().top
            }
        assertEquals(1, tops.toSet().size)
    }
}
