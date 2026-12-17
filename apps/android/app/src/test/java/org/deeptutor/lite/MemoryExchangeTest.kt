package org.deeptutor.lite

import java.io.ByteArrayInputStream
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MemoryExchangeTest {
    private val pc = "a".repeat(32)
    private val pad = "b".repeat(32)
    private val id = "m_01HZK4ABCDEFGHJKMNPQRSTVWX"
    private val initial = MemoryEntry(
        id, PREFS, "Preferences", "先说明有向曲面的法向选择。", listOf("chat:session-a"),
        false, mapOf(pc to 1)
    )
    private val json = """
        {"version":1,"format":"dtmem","entries":[
          {"doc":"L3/preferences","id":"m_01HZK4ABCDEFGHJKMNPQRSTVWX","deleted":false,
           "text":"先说明有向曲面的法向选择。","section":"Preferences","refs":["chat:session-a"],
           "clock":{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":1}}
        ]}
    """.trimIndent()

    private fun read(text: String) = MemoryExchange.decode(text.byteInputStream())
    private fun merge(a: MemoryEntry, b: MemoryEntry) = MemoryExchange.plan(listOf(a), listOf(b))

    @Test fun desktopFixtureAndRoundTrip() {
        assertEquals(listOf(initial), read(json))
        val notes = listOf(
            initial, MemoryEntry.create(pad, "L3/recent", "正在练习二次型。", listOf("chat")),
            MemoryEntry.create(pad, "L2/chat", "向量举例。")
        )
        assertEquals(notes, MemoryExchange.decode(ByteArrayInputStream(MemoryExchange.encode(notes))))
        assertTrue(MemoryExchange.plan(notes, notes).changed.isEmpty())
        assertEquals(3, notes.map { it.id }.distinct().size)
    }

    @Test fun localAndIncomingAdditionsSurvive() {
        val extra = MemoryEntry.create(pad, "L3/profile", "学生")
        val plan = MemoryExchange.plan(listOf(initial), listOf(extra))
        assertEquals(listOf(initial, extra), plan.resolve(pad, emptyMap()))
        assertEquals(listOf(extra), plan.changed)
    }

    @Test fun concurrentEditsNeedExplicitChoiceAndConverge() {
        val a = initial.edited(pc, "电脑修改")
        val b = initial.edited(pad, "平板修改")
        val conflict = merge(a, b)
        assertThrows(IllegalArgumentException::class.java) { conflict.resolve(pc, emptyMap()) }
        assertEquals("电脑修改", conflict.resolve(pc, mapOf(id to false)).single().text)
        val chosen = conflict.resolve(pc, mapOf(id to true)).single()
        assertEquals("平板修改", chosen.text)
        assertEquals(chosen, merge(chosen, a).result.single())
        assertEquals(chosen, merge(b, chosen).result.single())
        assertEquals(chosen, merge(chosen, initial).result.single())
    }

    @Test fun deletionHidesBodyAndSurvivesReplay() {
        val erased = initial.edited(pad, null)
        val payload = MemoryExchange.encode(listOf(erased)).decodeToString()
        assertFalse(payload.contains(initial.text))
        assertFalse(payload.contains("session-a"))
        assertEquals(erased, merge(read(payload).single(), initial).result.single())
        assertEquals(erased, merge(initial, erased).changed.single())
        val concurrent = initial.edited(pc, "和删除冲突")
        assertEquals(1, merge(erased, concurrent).conflicts.size)
    }

    @Test fun undoIsANewRevisionOfAllAffectedEntries() {
        val changed = initial.edited(pc, "新内容")
        val added = MemoryEntry.create(pc, "L3/scope", "会计算法向量。")
        val undo = MemoryExchange.undo(pad, listOf(changed, added), listOf(initial))
        val (reverted, erased) = undo
        assertEquals(initial.text, reverted.text)
        assertTrue(erased.deleted)
        assertEquals(reverted, merge(changed, reverted).result.single())
        assertEquals(erased, merge(added, erased).result.single())
    }

    @Test fun impossibleVersionsDuplicateIdsAndInvalidMarkdownAreRejected() {
        val duplicate = JSONObject(json)
        val array = duplicate.getJSONArray("entries")
        array.put(array.get(0))
        for (invalid in listOf(
            duplicate.toString(), json.replace("\"version\":1", "\"version\":5"),
            json.replace(initial.text, "台词\\n## 伪造标题"),
            json.replace(initial.text, "丢失的脚注[^1]"),
            json.replace("L3/preferences", "L3/../trace"),
            json.replace(pc, "other/invalid"),
            json.replace("\"deleted\":false", "\"deleted\":true"),
            json.replace("\"deleted\":false", "\"deleted\":\"false\""),
            json + " extra", "[".repeat(5000) + "]".repeat(5000)
        )) {
            assertThrows(Exception::class.java) { read(invalid) }
        }
    }
}
