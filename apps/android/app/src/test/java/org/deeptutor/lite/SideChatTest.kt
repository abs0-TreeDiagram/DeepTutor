package org.deeptutor.lite

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SideChatTest {
    @get:Rule val folder = TemporaryFolder()
    private val files get() = SideFiles(folder.root)
    private val a = StudyPoint("向量", "线性代数", StudyType.MEMORY, 2)
    private val b = StudyPoint("长度", "线性代数", StudyType.PROCEDURE, 3)
    private val course = MasteryCourse("几何", "目标", "", listOf(a,b), confirmed = true,
        planning = listOf(PlanMessage("大纲问题", choices = listOf("甲", "乙"))))
    private val source = chatContext(7L, "曲面", listOf(Turn(1, "user", "主对话问题")))

    private suspend fun SideThread.finish() {
        withTimeout(5_000L) { while (busy) delay(2) }
    }

    @Test fun onlyVisibleTextFromOneConversationIsSent() {
        val quiz = StudyQuestion("计算长度", emptyList(), "秘密答案", "完整解析")
        val p = a.copy(lines = listOf(StudyLine("讲解", sources = listOf(PageLink("几何", 25))))).present(quiz)
        val c = course.copy(points = listOf(p,b.copy(lines = listOf(StudyLine("另一课")))))
        val visible = studyContext(c, p, "刚刚提交的追问")
        val prompt = visible.request(emptyList(),"为什么").first().text
        assertTrue(prompt.contains("计算长度"))
        assertTrue(prompt.contains("尚未作答"))
        assertTrue(prompt.contains("讲解"))
        assertTrue(prompt.contains("《几何》第 25 页"))
        assertTrue(prompt.contains("刚刚提交的追问"))
        for (secret in listOf("秘密答案","完整解析","另一课","大纲问题")) assertFalse(prompt.contains(secret))
        val outline = studyContext(c, null)
        assertTrue(outline.transcript.contains("大纲问题"))
        assertTrue(outline.transcript.contains("甲"))
        assertNotEquals(visible.target, outline.target)
        assertFalse(studyContext(c, b).transcript.contains("大纲问题"))
        assertEquals(quiz, p.pending)
        val rows = listOf(Turn(1,"system","内部信息"),Turn(2,"user","图片","private.jpg"),
            Turn(3,"assistant","已生成的部分",state="streaming"))
        val request = chatContext(9,"普通对话", rows).request(emptyList(),"追问")
        assertTrue(request.first().text.contains("已生成的部分"))
        assertFalse(request.first().text.contains("private.jpg"))
        assertFalse(request.first().text.contains("内部信息"))
        assertTrue(request.all { it.image == null })
    }

    @Test fun transientHistoryIsBoundedByNewestContent() {
        val rows = (1..100).map { Turn(it.toLong(), "user", "第$it 条" + "。😀".repeat(5000) + "结尾$it") }
        val source = chatContext(9,"长对话",rows)
        assertTrue(source.transcript.length < 24_100)
        assertTrue(source.transcript.contains("第100 条"))
        assertTrue(source.transcript.endsWith("结尾100"))
        assertFalse(source.transcript.contains("第1 条"))
        val request = source.request(List(40) { SideExchange("提问$it", "答".repeat(1000)) }, "继续")
        assertFalse(request.any { it.text == "提问0" })
        assertEquals("提问39", request[request.lastIndex - 2].text)
        assertEquals("继续", request.last().text)
        assertEquals("user", request[1].role)
    }

    @Test fun liveContextAndHistoryStayWithTheirParentAcrossCollapseAndRestart() = runBlocking {
        val calls = mutableListOf<List<Message>>()
        val chats = SideChats(this, files) { messages, receive ->
            calls += messages
            receive("侧边")
            "侧边回复"
        }
        chats.show(source.target)
        val first = chats.opened!!
        first.finish()
        first.draft = "第一次"
        first.ask(source)
        assertEquals("", first.draft)
        first.draft = "下一条"
        chats.hide()
        val other = studyContext(course, a)
        chats.show(other.target)
        val second = chats.opened!!
        second.finish()
        first.finish()
        assertTrue(second.history.isEmpty())
        assertEquals("下一条", first.draft)
        second.draft = "独立问题"
        second.ask(source)
        assertEquals("独立问题", second.draft)
        assertEquals(1, calls.size)
        second.ask(other)
        second.finish()
        assertFalse(calls.last().any { it.text.contains("主对话问题") || it.text.contains("第一次") })
        chats.show(source.target)
        assertSame(first, chats.opened)
        first.ask(source.copy(transcript = "新加入主对话的内容"))
        first.finish()
        assertTrue(calls.last().first().text.contains("新加入主对话的内容"))
        assertEquals(listOf("第一次","侧边回复","下一条"), calls.last().drop(1).map { it.text })
        val reloaded = SideThread(source.target, this, files) { _, _ -> error("不应重新请求模型") }
        reloaded.finish()
        assertEquals(first.history, reloaded.history)
        assertEquals(2, reloaded.history.size)
        assertFalse(folder.root.listFiles()!!.any { it.readText().contains("主对话") })
        reloaded.clear()
        reloaded.finish()
        assertTrue(files.read(source.target).isEmpty())
        assertEquals(1, files.read(other.target).size)
    }

    @Test fun stoppingRetryingAndDeletingCannotRestartOrLeakAnAnswer() = runBlocking {
        var n = 0
        val chats = SideChats(this, files) { _, emit ->
            n++
            emit("片段")
            if (n == 1 || n == 3) awaitCancellation()
            "已回复"
        }
        chats.show(source.target)
        val t = chats.opened!!
        t.finish()
        t.draft = "原问题"
        t.ask(source)
        withTimeout(3000) { while (t.pending?.reply != "片段") delay(2) }
        t.draft = "新草稿"
        t.ask(source)
        t.stop()
        t.finish()
        assertTrue(t.history.isEmpty())
        assertEquals("原问题", t.pending?.question)
        assertEquals("新草稿", t.draft)
        t.ask(source, retry = true)
        t.finish()
        assertEquals("新草稿", t.draft)
        assertEquals(1, t.history.size)
        t.ask(source)
        withTimeout(3000) { while (n < 3) delay(2) }
        chats.forget(source.target.owner)
        files.deleteOwner(source.target.owner)
        t.finish()
        assertNull(chats.opened)
        assertTrue(files.read(source.target).isEmpty())
    }

    @Test fun pruningPointsAndDeletingCoursesKeepOtherHistories() {
        val store = MasteryStore(folder.root)
        store.save(course)
        val keys = listOf(studyContext(course, a), studyContext(course,b), studyContext(course,null), source)
            .map { it.target }
        keys.forEach { store.side.write(it, listOf(SideExchange("问题","回答"))) { true } }
        store.side.deleteOwner(course.id, setOf(b.id))
        assertEquals(listOf(0,1,1,1), keys.map { store.side.read(it).size })
        assertTrue(store.delete(course.id, false))
        assertEquals(listOf(0,0,0,1), keys.map { store.side.read(it).size })
    }
}
