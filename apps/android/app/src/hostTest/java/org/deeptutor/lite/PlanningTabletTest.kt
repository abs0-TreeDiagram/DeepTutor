package org.deeptutor.lite

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import kotlinx.coroutines.cancel
import org.junit.After
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "zh-rCN-sw800dp-w1200dp-h800dp-land-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlanningTabletTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private lateinit var services: TutorServices

    @After fun close() {
        if (::services.isInitialized) services.scope.cancel()
    }

    private val course = MasteryCourse(
        title = "微分几何 · 曲面的曲率",
        goal = "我想弄清楚，同一个曲面在不同方向上为什么弯曲程度不同。",
        bookId = "",
        points = listOf(
            StudyPoint("曲面的切平面与单位法向量", "曲面的局部几何", StudyType.PROCEDURE, 2),
            StudyPoint("第一基本形式与曲面上的长度", "曲面的局部几何", StudyType.PROCEDURE, 2),
            StudyPoint("法曲率为什么只与切向有关", "沿不同方向的弯曲", StudyType.MEMORY, 2),
            StudyPoint("用第二基本形式计算法曲率", "沿不同方向的弯曲", StudyType.PROCEDURE, 3),
            StudyPoint("从主曲率判断曲面的局部形状", "沿不同方向的弯曲", StudyType.PROCEDURE, 2)
        ),
        brief = "以马鞍面为例，从切向量出发，逐步比较不同方向的法曲率。",
        planning = listOf(
            PlanMessage("你已经学过哪些微积分和线性代数的内容？这次希望能独立解决什么问题？"),
            PlanMessage("我会算方向导数，也熟悉二次型。希望能自己找出马鞍面上弯曲最强的方向。", learner = true),
            PlanMessage("先用第一基本形式选出单位切向量，这样比较弯曲时就能排除速度大小的影响。再用第二基本形式算出各个方向的法曲率，最后找出它的最大值和最小值。"),
            PlanMessage("如果方向导数已经很熟悉，我们就直接从切平面开始。这个起点合适吗？")
        )
    )

    // Bind the ViewModel to this test's disposable application directory.
    private fun open(seed: MasteryCourse): MasteryStore {
        services = TutorServices(ui.activity.application)
        val store = MasteryStore(File(services.context.filesDir, "mastery"))
        store.save(seed)
        services.navigate(Section.Mastery)
        val activity = ui.activity
        ui.runOnUiThread {
            activity.setContent { MaterialTheme(colorScheme = day) { Workspace(services) } }
        }
        waitFor(seed.title)
        ui.onNodeWithText(seed.title).performClick()
        return store
    }

    private fun waitFor(label: String) {
        ui.waitUntil(10000) { ui.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun preview(name: String = "planning") {
        ui.waitForIdle()
        ui.runOnIdle {
            val view = ui.activity.window.decorView
            val target = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(target))
            val output = File("build/reports/previews/$name.png")
            output.parentFile!!.mkdirs()
            val w = minOf(view.width, 1240)
            val image = Bitmap.createScaledBitmap(target, w, view.height * w / view.width, true)
            output.outputStream().use { assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        }
    }

    @Test fun sideDiscussionDoesNotChangeALiveQuestionOrTheMainDraft() {
        val line = StudyLine("两个参数方向给出了切平面内的向量。对它们做叉乘，就能得到同时垂直于两个方向的法向量。")
        val card = StudyQuestion("要得到单位法向量，还需要做什么？", listOf("除以向量的长度", "交换两个方向"), "A", "原解析")
        val point = course.points.first().copy(lines = listOf(line)).present(card)
        val seed = course.copy(confirmed = true, current = point.id, points = listOf(point) + course.points.drop(1))
        val store = open(seed)
        val key = SideTarget(seed.id, point.id)
        val pair = SideExchange("交换叉乘顺序会怎样？", "法向量的方向会反过来，长度保持不变。它们确定的是同一个切平面。")
        store.side.write(key, listOf(pair)) { true }
        ui.onNodeWithText("继续答题 · " + point.name).performClick()
        waitFor(card.prompt)
        ui.runOnIdle { services.mastery.ask = "保留在主对话" }
        ui.onNodeWithText("侧边对话").performClick()
        waitFor(pair.reply)
        ui.onNodeWithText(card.prompt).assertIsDisplayed()
        ui.onNodeWithText(pair.reply).assertIsDisplayed()
        preview("side-chat")
        ui.onAllNodes(hasSetTextAction()).onLast().performTextInput("那么怎么确定方向？")
        ui.onNodeWithContentDescription("发送侧边提问").performClick()
        waitFor("请先到设置中填写对话模型。")
        ui.onNodeWithText("重试").assertIsEnabled()
        assertEquals("", services.side.opened!!.draft)
        ui.onNodeWithContentDescription("收起侧边对话").performClick()
        assertEquals("保留在主对话", services.mastery.ask)
        assertEquals(card, services.mastery.point!!.pending)
        ui.onNodeWithText("侧边对话").performClick()
        ui.onNodeWithText("清空").performClick()
        ui.onNodeWithText("确认清空").performClick()
        ui.waitUntil(10000) { ui.runOnIdle { !services.side.opened!!.busy } }
        assertTrue(store.side.read(key).isEmpty())
        assertEquals(seed, store.load { fail(it) }.single())
        ui.runOnIdle { services.mastery.study(seed.points[1]) }
        waitFor("先做讲解")
        assertNull(services.side.opened)
    }

    @Test fun ordinaryChatReloadsOnlyItsOwnSideHistoryAndDeletesItWithParent() {
        services = TutorServices(ui.activity.application)
        val s = services
        val activity = ui.activity
        ui.runOnUiThread { activity.setContent { MaterialTheme(colorScheme = day) { Workspace(s) } } }
        ui.waitUntil(10000) { ui.runOnIdle { !s.chat.busy } }
        val db = s.chat.db
        val (id, turn) = db.start(0L, "", "怎样理解曲率？", "")
        db.update(Turn(turn,"assistant","可以先看圆周的曲率。"))
        val key = SideTarget.chat(id)
        s.side.files.write(key, listOf(SideExchange("半径增大呢？", "曲率会减小。"))) { true }
        ui.runOnIdle { s.chat.select(id) }
        waitFor("侧边对话")
        ui.onNodeWithText("侧边对话").performClick()
        waitFor("曲率会减小。")
        ui.onAllNodes(hasSetTextAction()).onLast().performTextInput("侧边草稿")
        ui.onNodeWithContentDescription("收起侧边对话").performClick()
        ui.onNodeWithText("侧边对话").performClick()
        ui.onNodeWithText("侧边草稿").assertIsDisplayed()
        assertTrue(s.chat.draft.isBlank())
        assertFalse(db.recent().contains("曲率会减小"))
        assertEquals(2, db.transcript(id).size)
        ui.runOnIdle { s.chat.erase(id) }
        ui.waitUntil(10000) { ui.runOnIdle { !s.chat.busy } }
        assertNull(s.side.opened)
        assertTrue(s.side.files.read(key).isEmpty())
    }

    @Test fun longRepliesCanBeScrolledBackAcrossMessages() {
        val lines = (1..5).flatMap { i -> listOf(StudyLine("问题$i", learner = true),
            StudyLine("## 讲解$i\n" + "这里有一段较长的说明。\n\n".repeat(28))) }
        val point = course.points.first().copy(lines = lines)
        open(course.copy(confirmed = true, current = point.id, points = listOf(point)))
        ui.onNodeWithText("继续学习 · " + point.name).performClick()
        waitFor("提问")
        val list = ui.onAllNodes(hasScrollToIndexAction()).onLast()
        // This accessibility value is a scroll distance, not an item index.
        fun position() = list.fetchSemanticsNode().config[
            androidx.compose.ui.semantics.SemanticsProperties.VerticalScrollAxisRange].value()
        val latest = position()
        ui.onNodeWithText("## 讲解5", substring = true).assertIsDisplayed()
        repeat(3) { list.performTouchInput { swipeDown(durationMillis = 460) } }
        ui.waitForIdle()
        val first = position()
        assertTrue("回看前后的位置为 $latest 和 $first", first < latest)
        ui.onNodeWithText("## 讲解5", substring = true).assertIsNotDisplayed()
        ui.mainClock.advanceTimeBy(1500)
        ui.waitForIdle()
        assertEquals(first, position(), 0.01f)
        list.performTouchInput { swipeUp(durationMillis = 420) }
        ui.waitForIdle()
        assertTrue(position() > first)
    }

    @Test fun returningToARichReplyReservesItsMeasuredHeightForTheSameWidthOnly() {
        val visible = mutableStateOf(true)
        val width = mutableStateOf(340)
        var rowHeight = 0
        val activity = ui.activity
        val reply = "## 高度回归测试\n包含一段公式。"
        ui.runOnUiThread {
            activity.setContent {
                MaterialTheme(colorScheme = day) {
                    androidx.compose.foundation.layout.Box {
                        if (visible.value) RichText(reply, Modifier.width(width.value.dp).onSizeChanged { rowHeight = it.height })
                    }
                }
            }
        }
        fun reader() = (activity.window.decorView as android.view.ViewGroup)
            .descendants.filterIsInstance<ReaderView>().single()
        // Robolectric does not execute Chromium. Supply the same height signal
        // as render.js and check the first layout after the row is recreated.
        val initial = ui.runOnIdle {
            val view = reader()
            view.webChromeClient!!.onReceivedTitle(view, "dt-325")
            view
        }
        ui.mainClock.advanceTimeBy(100)
        val measured = ui.runOnIdle { rowHeight }
        assertTrue("row=$measured view=${initial.height} measured=${initial.measuredHeight} cache=$ReaderHeights", measured > 325)
        ui.runOnIdle { visible.value = false }
        ui.runOnIdle { visible.value = true }
        val second = ui.runOnIdle {
            assertNotSame(initial, reader())
            assertEquals(measured, rowHeight)
            width.value = 260
            reader()
        }
        ui.runOnIdle {
            assertSame(second, reader())
            second.webChromeClient!!.onReceivedTitle(second, "dt-455")
        }
        val narrow = ui.runOnIdle { rowHeight }
        assertTrue("narrow=$narrow wide=$measured", narrow > measured)
        ui.runOnIdle { visible.value = false }
        ui.runOnIdle { width.value = 340; visible.value = true }
        ui.runOnIdle { assertEquals(measured, rowHeight) }
    }

    @Test fun verticalGesturesBelongToTheListAndLongPressesStayWithTheReader() {
        ui.runOnIdle {
            var interceptBlocked = false
            val parent = object : android.widget.FrameLayout(ui.activity) {
                override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
                    interceptBlocked = disallowIntercept
                }
            }
            val view = ReaderView(ui.activity)
            parent.addView(view)
            view.setOnTouchListener { _, _ -> parent.requestDisallowInterceptTouchEvent(true); true }
            fun touch(time: Long, action: Int, x: Float, y: Float) {
                val event = android.view.MotionEvent.obtain(0L, time, action, x, y, 0)
                view.dispatchTouchEvent(event)
                event.recycle()
            }
            touch(0, android.view.MotionEvent.ACTION_DOWN, 0f, 0f)
            touch(60, android.view.MotionEvent.ACTION_MOVE, 3f, 100f)
            assertFalse(interceptBlocked)
            touch(0, android.view.MotionEvent.ACTION_DOWN, 0f, 0f)
            touch(60, android.view.MotionEvent.ACTION_MOVE, 100f, 3f)
            assertTrue(interceptBlocked)
            touch(0, android.view.MotionEvent.ACTION_DOWN, 0f, 0f)
            touch(1500, android.view.MotionEvent.ACTION_MOVE, 3f, 100f)
            assertTrue(interceptBlocked)
            parent.removeView(view)
            view.destroy()
        }
    }

    @Test fun planExcerptAndIndependentNotesSurviveDeletion() {
        val store = open(course)
        val s = services.mastery
        val b = s.notebook
        ui.runOnIdle {
            val phrase = "选出单位切向量"
            b.selected(course, null, "plan-2", org.json.JSONObject().put("quote", phrase)
                .put("start", course.planning[2].text.indexOf(phrase)))
        }
        ui.onNodeWithText("标注与摘录").assertIsDisplayed()
        ui.onNodeWithText("下划线").performClick()
        ui.onNodeWithText("保存").performClick()
        ui.waitUntil(10000) { ui.runOnIdle { !b.busy } }
        assertEquals("", b.error)
        assertEquals("underline", b.entries.first().style)
        ui.onNodeWithText("笔记").performClick()
        ui.onNodeWithText("新建笔记").performClick()
        ui.onNodeWithText("标题（选填）").performTextInput("单位切向量")
        ui.onNodeWithText("正文").performTextInput("固定向量长度，比较不同方向的曲率。")
        ui.onNodeWithText("保存笔记").performClick()
        waitFor("单位切向量")
        ui.onNodeWithText("单位切向量").assertIsDisplayed()
        preview("notes")
        ui.onNodeWithText("返回原文").performClick()
        ui.onNodeWithText(course.planning.last().text).assertIsDisplayed()
        ui.onNodeWithContentDescription("返回").performClick()
        ui.onNodeWithContentDescription("删除课程 ${course.title}").performClick()
        ui.onNodeWithText("取消").performClick()
        ui.onNodeWithContentDescription("删除课程 ${course.title}").performClick()
        ui.onNodeWithText("永久删除").performClick()
        ui.waitUntil(10000) { ui.runOnIdle { !s.busy } }
        assertEquals("", s.error)
        assertTrue(s.courses.none { it.id == course.id })
        ui.onNodeWithText("全部笔记").performClick()
        ui.onNodeWithText("单位切向量").assertIsDisplayed()
        ui.onNodeWithText("返回原文").assertDoesNotExist()
        val kept = store.notes.load(emptyList()) { fail(it) }
        assertEquals(2, kept.size)
        assertTrue(kept.all { it.course.isEmpty() && it.message.isEmpty() })
    }

    @Test fun compareDraftWithDiscussionThenStartWhenReady() {
        val store = open(course)
        ui.onNodeWithText("大纲草稿").assertIsDisplayed()
        ui.onNodeWithText(course.points.first().name).assertIsDisplayed()
        ui.onNodeWithText(course.planning.last().text).assertIsDisplayed()
        ui.onNodeWithText("确认大纲").assertIsEnabled()
        ui.onNodeWithText("发送").assertIsNotEnabled()
        ui.onNodeWithText("先做讲解").assertDoesNotExist()
        preview()
        ui.onNodeWithText("确认大纲").performClick()
        waitFor("已通过 0 / 5")
        val saved = store.load { fail(it) }.single { it.id == course.id }
        assertTrue(saved.confirmed)
        assertEquals(course.planning, saved.planning)
        ui.onNodeWithText("直接做题").assertDoesNotExist()
        ui.onNodeWithText("复习").performClick()
        ui.onNodeWithText("通过知识点后，可在这里复习。").assertIsDisplayed()
        ui.onNodeWithText("学习").performClick()
        ui.onNodeWithText("开始学习 · " + course.points.first().name).performClick()
        waitFor("先做讲解")
        ui.onNodeWithText("直接做题").assertIsDisplayed()
    }

    @Test @Config(qualifiers = "zh-rCN-sw420dp-w420dp-h780dp-port-xhdpi")
    fun narrowWindowKeepsUnsentFeedbackWhenReadingDraft() {
        open(course)
        val comment = "第一基本形式可以少安排一道题。"
        ui.onNode(hasSetTextAction()).performTextInput(comment)
        ui.onNodeWithText("发送").assertIsEnabled()
        ui.onNodeWithText("侧边对话").performClick()
        waitFor("在侧边追问…")
        assertEquals(SideTarget(course.id), services.side.opened!!.key)
        ui.onNodeWithContentDescription("收起侧边对话").performClick()
        ui.onNode(hasSetTextAction()).assertTextContains(comment)
        ui.onNodeWithText("查看大纲").performClick()
        ui.onNodeWithText("大纲草稿").assertIsDisplayed()
        ui.onNodeWithText("确认大纲").assertIsDisplayed()
        ui.onNodeWithText("与导师商议").performClick()
        ui.onNode(hasSetTextAction()).assertTextContains(comment)
        ui.onNodeWithText("确认大纲").assertDoesNotExist()
    }

    @Test fun previewAndApplyChangesPreserveMasteredPoint() {
        val passed = course.points.first().confirm(System.currentTimeMillis())
        val original = listOf(passed) + course.points.drop(1)
        val items = original.map(::PlanItem).toMutableList()
        items[1] = items[1].copy(capacity = 1)
        val seed = course.copy(confirmed = true, points = original, revision = PlanRevision(items, course.brief))
        val store = open(seed)
        ui.onNodeWithText("查看修订").performClick()
        ui.onNodeWithText("以下调整尚未生效").assertIsDisplayed()
        ui.onNodeWithText("保留原大纲").assertIsEnabled()
        assertEquals(original, store.load { fail(it) }.single { it.id == seed.id }.points)
        ui.onNodeWithText("应用修订").performClick()
        waitFor("商议大纲")
        val saved = store.load { fail(it) }.single { it.id == seed.id }
        assertNull(saved.revision)
        assertEquals(1, saved.points[1].capacity)
        assertEquals(passed, saved.points.first())
        ui.onNodeWithText("复习").performClick()
        ui.onNodeWithText("开始复习 · " + passed.name).assertIsDisplayed()
    }
}
