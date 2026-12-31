package com.hbweb.deviceagent.core

/**
 * 解锁口令逐字念给总部听时，每个字下面配的读法：字母用国际通用的无线电读法（B 念 Bravo、P 念 Papa），
 * 电话里 B / D / P / T 这类字母听不清；数字写成当前界面语言的数词。
 */
object SpellOut {
  private val LETTERS = mapOf(
    'A' to "Alfa", 'B' to "Bravo", 'C' to "Charlie", 'D' to "Delta", 'E' to "Echo", 'F' to "Foxtrot", 'G' to "Golf",
    'H' to "Hotel", 'I' to "India", 'J' to "Juliett", 'K' to "Kilo", 'L' to "Lima", 'M' to "Mike", 'N' to "November",
    'O' to "Oscar", 'P' to "Papa", 'Q' to "Quebec", 'R' to "Romeo", 'S' to "Sierra", 'T' to "Tango", 'U' to "Uniform",
    'V' to "Victor", 'W' to "Whiskey", 'X' to "X-ray", 'Y' to "Yankee", 'Z' to "Zulu",
  )
  private val DIGITS_EN = listOf("Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine")
  private val DIGITS_ZH = listOf("零", "一", "二", "三", "四", "五", "六", "七", "八", "九")

  fun word(char: Char, chinese: Boolean): String {
    if (char in '0'..'9') return (if (chinese) DIGITS_ZH else DIGITS_EN)[char - '0']
    return LETTERS[char.uppercaseChar()].orEmpty()
  }
}
