package org.deeptutor.lite

import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "zh-rCN-sw800dp-w1200dp-h800dp-land-xhdpi")
class CourseBooksTabletTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    @Test fun booksAreSavedInTapOrderAndCanBeClearedOrCancelled() {
        val books = listOf(Book("a", "教材甲", 10), Book("b", "教材乙", 20))
        val selected = mutableStateOf<List<String>>(emptyList())
        val activity = ui.activity
        ui.runOnUiThread {
            activity.setContent {
                MaterialTheme { CourseBookPicker(books, selected.value, true) { selected.value = it } }
            }
        }
        ui.onNodeWithText("选择教材（可多选）").performClick()
        ui.onNodeWithText("教材乙").performClick()
        ui.onNodeWithText("教材甲").performClick()
        ui.onNodeWithText("确定").performClick()
        ui.runOnIdle { assertEquals(listOf("b", "a"), selected.value) }
        ui.onNodeWithText("已选 2 本 · 教材乙、教材甲").performClick()
        ui.onNodeWithText("清空选择").performClick()
        ui.onNodeWithText("取消").performClick()
        ui.onNodeWithText("已选 2 本 · 教材乙、教材甲").performClick()
        ui.onNodeWithText("清空选择").performClick()
        ui.onNodeWithText("确定").performClick()
        ui.onNodeWithText("选择教材（可多选）").assertIsDisplayed()
        ui.runOnIdle { assertEquals(emptyList<String>(), selected.value) }
    }
}
