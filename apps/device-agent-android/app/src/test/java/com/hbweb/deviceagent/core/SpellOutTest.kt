package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SpellOutTest {
  @Test
  fun `口令里可能出现的每个字都有读法_互不相同`() {
    for (chinese in listOf(false, true)) {
      val words = UnlockCode.ALPHABET.map { SpellOut.word(it, chinese) }
      assertTrue("有字没有读法", words.all { it.isNotEmpty() })
      assertEquals("有两个字读法一样", words.size, words.toSet().size)
    }
  }

  @Test
  fun `字母的读法以这个字母开头`() {
    for (char in 'A'..'Z') {
      assertEquals(char, SpellOut.word(char, chinese = false).first())
      assertEquals("小写也认", SpellOut.word(char, chinese = false), SpellOut.word(char.lowercaseChar(), chinese = false))
    }
  }

  @Test
  fun `数字按界面语言写`() {
    assertEquals("Seven", SpellOut.word('7', chinese = false))
    assertEquals("七", SpellOut.word('7', chinese = true))
  }
}
