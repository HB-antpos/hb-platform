package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PolicyParserTest {
  private val sha = "a".repeat(64)

  @Test
  fun `解析方案文档里的策略样例`() {
    val policy = PolicyParser.parse(
      """
      {
        "policyVersion": 3,
        "apps": [
          { "package": "com.hbweb.posipad", "versionCode": 22, "sha256": "$sha", "url": "https://example.test/a.apk",
            "blockUninstall": true,
            "runtimePermissions": ["android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA"] },
          { "package": "com.hbweb.rustdesk", "versionCode": 6707, "sha256": "${sha.uppercase()}",
            "blockUninstall": true, "reinstallIfForeignInstaller": false }
        ],
        "systemUpdate": { "type": "windowed", "startMinutes": 120, "endMinutes": 240 },
        "restrictions": ["no_factory_reset"],
        "kiosk": { "enabled": false }
      }
      """.trimIndent(),
    )

    assertEquals(3, policy.policyVersion)
    assertEquals(listOf("com.hbweb.posipad", "com.hbweb.rustdesk"), policy.apps.map { it.packageName })
    val cashier = policy.apps[0]
    assertEquals(22, cashier.versionCode)
    assertEquals("https://example.test/a.apk", cashier.url)
    assertTrue(cashier.blockUninstall)
    assertEquals(
      listOf("android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA"),
      cashier.runtimePermissions,
    )
    val rustdesk = policy.apps[1]
    assertNull(rustdesk.url)
    // SHA-256 统一成小写，后面比对才不受大小写影响。
    assertEquals(sha, rustdesk.sha256)
    assertEquals(SystemUpdateRule.Windowed(120, 240), policy.systemUpdate)
    assertEquals(setOf("no_factory_reset"), policy.restrictions)
    assertTrue(policy.problems.isEmpty())
  }

  @Test
  fun `整体结构不对直接拒收`() {
    assertThrows(PolicyFormatException::class.java) { PolicyParser.parse("[]") }
    assertThrows(PolicyFormatException::class.java) { PolicyParser.parse("""{"apps": []}""") }
    assertThrows(PolicyFormatException::class.java) { PolicyParser.parse("""{"policyVersion": 0}""") }
  }

  @Test
  fun `名单外的包和格式不对的应用只忽略那一项`() {
    val policy = PolicyParser.parse(
      """
      {
        "policyVersion": 1,
        "apps": [
          { "package": "com.evil.app", "versionCode": 1, "sha256": "$sha" },
          { "package": "com.hbweb.posipad", "versionCode": 22, "sha256": "not-a-hash" },
          { "package": "com.hbweb.rustdesk", "versionCode": 0, "sha256": "$sha" },
          { "versionCode": 5 },
          { "package": "com.hbweb.deviceagent", "versionCode": 2, "sha256": "$sha",
            "runtimePermissions": ["android.permission.CAMERA", "rm -rf"] },
          { "package": "com.hbweb.deviceagent", "versionCode": 9, "sha256": "$sha" }
        ]
      }
      """.trimIndent(),
    )

    assertEquals(listOf("com.hbweb.deviceagent"), policy.apps.map { it.packageName })
    assertEquals(2, policy.apps.single().versionCode)
    assertEquals(listOf("android.permission.CAMERA"), policy.apps.single().runtimePermissions)
    assertEquals(6, policy.problems.size)
    assertTrue(policy.problems.any { it.startsWith("com.evil.app") })
  }

  @Test
  fun `只接受一期支持的限制且不允许关调试功能`() {
    val policy = PolicyParser.parse(
      """
      { "policyVersion": 1,
        "restrictions": ["no_factory_reset", "no_debugging_features", "no_install_unknown_sources", "no_safe_boot"] }
      """.trimIndent(),
    )

    assertEquals(setOf("no_factory_reset", "no_safe_boot"), policy.restrictions)
    assertEquals(2, policy.problems.size)
    assertTrue(policy.problems.any { "no_debugging_features 不允许" in it })
  }

  @Test
  fun `系统更新策略各类型与无效时间窗`() {
    fun rule(json: String) = PolicyParser.parse("""{ "policyVersion": 1, "systemUpdate": $json }""")

    assertEquals(SystemUpdateRule.Unmanaged, PolicyParser.parse("""{ "policyVersion": 1 }""").systemUpdate)
    assertEquals(SystemUpdateRule.Automatic, rule("""{ "type": "automatic" }""").systemUpdate)
    assertEquals(SystemUpdateRule.Postpone, rule("""{ "type": "postpone" }""").systemUpdate)
    // 跨午夜的时间窗是合法的。
    assertEquals(SystemUpdateRule.Windowed(1380, 60), rule("""{ "type": "windowed", "startMinutes": 1380, "endMinutes": 60 }""").systemUpdate)

    val invalid = rule("""{ "type": "windowed", "startMinutes": 120, "endMinutes": 1440 }""")
    assertEquals(SystemUpdateRule.Unmanaged, invalid.systemUpdate)
    assertEquals(1, invalid.problems.size)
    assertEquals(1, rule("""{ "type": "weekly" }""").problems.size)
  }

  @Test
  fun `策略要求锁机时记为问题而不是悄悄忽略`() {
    val policy = PolicyParser.parse("""{ "policyVersion": 1, "kiosk": { "enabled": true } }""")
    assertEquals(1, policy.problems.size)
  }
}
