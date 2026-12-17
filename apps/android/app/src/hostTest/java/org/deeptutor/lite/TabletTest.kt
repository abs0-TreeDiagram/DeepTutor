package org.deeptutor.lite

import android.graphics.Bitmap
import android.graphics.Canvas
import java.io.File
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk=[36], qualifiers="zh-rCN-sw800dp-w1200dp-h800dp-land-xhdpi")
class TabletTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun waitFor(label: String) {
        ui.waitUntil(10000) { ui.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun preview(name: String) {
        ui.waitForIdle()
        ui.runOnIdle {
            val view = ui.activity.window.decorView
            val target = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(target))
            val output = File("build/reports/previews", "$name.png")
            output.parentFile!!.mkdirs()
            val w = minOf(view.width, 1240)
            val bitmap = Bitmap.createScaledBitmap(target, w, view.height*w/view.width, true)
            output.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun confirmMasteryWithoutCallingModel() {
        ui.onNodeWithText("对话").performClick()
        ui.onNodeWithText("设置模型").assertIsDisplayed()
        preview("chat")
        ui.onNodeWithText("精通之路").performClick()
        ui.onNodeWithText("新建课程").performClick()
        ui.onAllNodes(hasSetTextAction()).onFirst().performTextInput("微分几何")
        ui.onNodeWithText("自己编写大纲").performClick()
        waitFor("确认大纲")
        ui.onNodeWithText("直接做题").assertDoesNotExist()
        ui.onNodeWithText("确认大纲").performClick()
        waitFor("已通过 0 / 1")
        ui.onAllNodesWithText("微分几何").onLast().performClick()
        waitFor("先做讲解")
        ui.onNodeWithText("直接做题").assertIsDisplayed()
        preview("mastery")
        ui.onNodeWithText(" 草稿").performClick()
        ui.onNodeWithContentDescription("手写区域").performTouchInput {
            swipe(centerLeft, centerRight, 300)
        }
        ui.onNodeWithText("附到追问").assertIsEnabled()
        ui.onNodeWithText("先做讲解").assertIsDisplayed()
        preview("split")
        ui.onNodeWithText("附到追问").performClick()
        waitFor("草稿将随追问发送，不计作答。")
        ui.onNodeWithText("移除").performClick()
        ui.onNodeWithText("提问").assertIsNotEnabled()
        ui.onNodeWithText("我已掌握").performClick()
        ui.onNodeWithText("确认掌握").performClick()
        waitFor("撤销确认")
        ui.onNodeWithText("撤销确认").assertIsDisplayed()
    }

    @Test fun tabletNavigationAndDraft() {
        ui.onNodeWithText("对话").performClick()
        ui.onNodeWithText("设置模型").assertIsDisplayed()
        ui.onNodeWithText("教材").performClick()
        ui.onNodeWithText("导入教材包").assertIsDisplayed()
        ui.onNodeWithText("精通之路").performClick()
        ui.onNodeWithText("我的课程").assertIsDisplayed()
        ui.onNodeWithText("新建课程").performClick()
        ui.onNodeWithText("创建精通之路").assertIsDisplayed()
        ui.onNodeWithText("记忆").performClick()
        ui.onNodeWithText("长期记忆").assertIsDisplayed()
        ui.onNodeWithText("设置").performClick()
        ui.onNodeWithText("模型与服务").assertIsDisplayed()
        ui.onNodeWithText("对话").performClick()
        ui.onNodeWithText(" 草稿").performClick()
        ui.onNodeWithText("演算板").assertIsDisplayed()
        ui.onNodeWithContentDescription("收起草稿").performClick()
        ui.onNodeWithText("演算板").assertDoesNotExist()
    }

    @Test @Config(qualifiers="zh-rCN-sw420dp-w420dp-h780dp-port-xhdpi")
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun narrowWindowInkStaysPrivateUntilAttached() {
        ui.onNodeWithText("对话").performClick()
        ui.onNodeWithText(" 草稿").performClick()
        val canvas=ui.onNodeWithContentDescription("手写区域")
        canvas.performTouchInput { swipe(centerLeft,centerRight,300) }
        ui.onNodeWithText("撤销").assertIsEnabled().performClick()
        ui.onNodeWithText("附到对话").assertIsNotEnabled()
        canvas.performTouchInput { swipe(topCenter,bottomCenter,300) }
        ui.onNodeWithText("附到对话").performClick()
        ui.waitUntil(10000) {
            ui.onAllNodesWithContentDescription("移除附件").fetchSemanticsNodes().isNotEmpty()
        }
        preview("portrait")
        ui.onNodeWithContentDescription("移除附件").performClick()
        ui.onNodeWithContentDescription("发送").assertIsNotEnabled()
        ui.onNodeWithText("记忆").performClick()
        ui.onNodeWithText("新增记忆").assertIsDisplayed()
    }

    @Test fun databaseRecoversInterruptedTurnAndReplacesRetry() {
        val db = ChatDatabase(ui.activity)
        val (chat,id) = db.start(0,"","如何理解极限？","")
        db.update(Turn(id,"assistant","已收到一部分",state="streaming"))
        db.close()
        val next = ChatDatabase(ui.activity)
        next.interrupted()
        assertEquals("interrupted",next.transcript(chat).last().state)
        val (_,again)=next.start(chat,"",null,"")
        assertEquals("已收到一部分",next.transcript(chat).last().text)
        next.update(Turn(again,"assistant","完整答复"))
        assertEquals(listOf("如何理解极限？","完整答复"),next.transcript(chat).map { it.text })
        val (_,second) = next.start(chat,"bookA","正交是什么意思？","")
        next.update(Turn(second,"assistant","第 8 页",bookId="bookA"))
        next.start(chat,"bookB","比较两种方法","")
        assertEquals("bookA",next.transcript(chat).first { it.id == second }.bookId)
        next.erase(chat)
        assertTrue(next.history().isEmpty())
        assertTrue(next.transcript(chat).isEmpty())
        next.close()
    }

    @Test fun memorySurvivesRestartAndCanBeDisabled() {
        val memory = MemoryStore(ui.activity)
        assertTrue(memory.rememberPreference("希望先从几何直觉入手。"))
        assertFalse(memory.rememberPreference("希望先从几何直觉入手。"))
        val after = MemoryStore(ui.activity)
        assertTrue(after.contextText().contains("几何直觉"))
        after.setEnabled(false)
        assertEquals("", after.contextText())
    }
}
