package org.deeptutor.lite

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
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
