package org.deeptutor.lite

import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "zh-rCN-sw800dp-w1200dp-h800dp-land-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReaderLifecycleTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private val reply = "## 切平面\n\n**法向量**垂直于切平面。"
    private val revision = mutableIntStateOf(0)
    private val content = mutableStateOf(reply)
    private var rowHeight = 0

    private fun reader() = (ui.activity.window.decorView as ViewGroup)
        .descendants.filterIsInstance<WebView>().single()

    private fun openReply(): WebView {
        val activity = ui.activity
        ui.runOnUiThread {
            activity.setContent {
                LazyColumn {
                    item(key = "reply") {
                        val n = revision.intValue
                        // Recompose twice at each width. At xhdpi, 0.5 dp is one pixel.
                        val width = if (n % 4 < 2) 340.dp else 340.5.dp
                        RichText(content.value, Modifier.width(width).testTag("reply-$n")
                            .onSizeChanged { rowHeight = it.height })
                    }
                }
            }
        }
        return ui.runOnIdle { reader() }
    }

    // Robolectric records evaluateJavascript but does not execute Chromium.
    // Deliver its result on a later frame, as on a real WebView.
    private fun measureLater(web: WebView) = ui.runOnIdle {
        val shadow = shadowOf(web)
        web.webViewClient.onPageFinished(web, shadow.lastLoadDataWithBaseURL.baseUrl)
        requireNotNull(shadow.lastEvaluatedJavascriptCallback)
    }

    private fun finishPage(web: WebView, result: String) {
        val measured = measureLater(web)
        ui.mainClock.advanceTimeByFrame()
        ui.runOnIdle { measured.onReceiveValue(result) }
    }

    @Test fun displayingAndRemeasuringOneReplyNeverRestartsItsPage() {
        val web = openReply()
        val load = ui.runOnIdle { shadowOf(web).lastLoadDataWithBaseURL }
        finishPage(web, "150")
        ui.mainClock.advanceTimeBy(128)
        ui.runOnIdle {
            assertSame("WebView changed immediately after a successful measurement at fixed width", web, reader())
            assertSame("WebView reloaded after a successful measurement", load, shadowOf(web).lastLoadDataWithBaseURL)
        }
        ui.onNodeWithText(reply).assertDoesNotExist()
        val initial = ui.runOnIdle { rowHeight }
        for (n in 1..5) {
            ui.runOnIdle {
                revision.intValue = n
                web.webChromeClient!!.onReceivedTitle(web, "dt-${200 + n}")
            }
            ui.mainClock.advanceTimeBy(64)
            ui.runOnIdle {
                assertSame(web, reader())
                assertSame(load, shadowOf(web).lastLoadDataWithBaseURL)
                assertTrue(rowHeight > initial)
            }
            ui.onNodeWithText(reply).assertDoesNotExist()
        }
    }

    @Test fun aLateHeightFromTheRendererCanFinishAnInitiallyUnmeasurableReply() {
        val web = openReply()
        finishPage(web, "null")
        ui.runOnIdle { web.webChromeClient!!.onReceivedTitle(web, "dt-0") }
        ui.onNodeWithText(reply).assertExists()
        ui.runOnIdle { web.webChromeClient!!.onReceivedTitle(web, "dt-215") }
        ui.onNodeWithText(reply).assertDoesNotExist()
    }

    @Test fun latePageMeasurementCannotOverrideNewerLayout() {
        val web = openReply()
        val old = measureLater(web)
        ui.runOnIdle { web.webChromeClient!!.onReceivedTitle(web, "dt-260") }
        val current = ui.runOnIdle { rowHeight }
        ui.runOnIdle { old.onReceiveValue("75") }
        ui.runOnIdle {
            assertSame(web, reader())
            assertEquals(current, rowHeight)
        }
        ui.onNodeWithText(reply).assertDoesNotExist()
    }

    @Test fun replacingContentDropsCallbacksFromThePreviousReply() {
        val web = openReply()
        val old = measureLater(web)
        val replacement = "## 新的回复\n\n接下来讨论**曲率**。"
        ui.runOnIdle { content.value = replacement }
        val next = ui.runOnIdle { reader() }
        assertNotSame(web, next)
        ui.runOnIdle { old.onReceiveValue("4000") }
        ui.onNodeWithText(replacement).assertExists()
        finishPage(next, "186")
        ui.onNodeWithText(replacement).assertDoesNotExist()
        ui.runOnIdle { assertSame(next, reader()) }
    }
}
