package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
  fun `升级时间段 没带就不限制 读不懂就暂停升级`() {
    fun cashier(extra: String) = PolicyParser.parse(
      """
      { "policyVersion": 1, "apps": [ { "package": "com.hbweb.posipad", "versionCode": 22, "sha256": "$sha"$extra } ] }
      """.trimIndent(),
    )

    // 没带、或明确写 null：不限制（旧版主后台下发的策略就是这样）。
    assertNull(cashier("").apps.single().upgradeWindow)
    assertNull(cashier(""", "upgradeWindow": null""").apps.single().upgradeWindow)

    // 正常时间段，允许跨午夜。
    val window = cashier(""", "upgradeWindow": { "startMinutes": 1320, "endMinutes": 60 }""")
    assertEquals(UpgradeWindow(1320, 60), window.apps.single().upgradeWindow)
    assertTrue(window.problems.isEmpty())

    // 读不懂时不能当成不限制：应用照常受管，但升级关死，并上报。
    val broken = listOf(
      """, "upgradeWindow": { "startMinutes": 60, "endMinutes": 60 }""",
      """, "upgradeWindow": { "startMinutes": -1, "endMinutes": 60 }""",
      """, "upgradeWindow": { "startMinutes": 0, "endMinutes": 1440 }""",
      """, "upgradeWindow": { "startMinutes": 60 }""",
      """, "upgradeWindow": "22:00-23:00"""",
    )
    for (extra in broken) {
      val policy = cashier(extra)
      assertEquals(extra, UpgradeWindow.CLOSED, policy.apps.single().upgradeWindow)
      assertTrue(extra, policy.problems.single().contains("升级时间段无效"))
    }
  }

  @Test
  fun `只接受内置名单里的限制且不允许由通用限制项关调试功能`() {
    val policy = PolicyParser.parse(
      """
      { "policyVersion": 1,
        "restrictions": ["no_factory_reset", "no_debugging_features", "no_install_unknown_sources", "no_safe_boot", "no_install_apps"] }
      """.trimIndent(),
    )

    // no_install_unknown_sources 是第 3 期放开的；no_install_apps 会连管家自己的安装一起挡，不在名单里。
    assertEquals(setOf("no_factory_reset", "no_install_unknown_sources", "no_safe_boot"), policy.restrictions)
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
  fun `屏幕两项照策略读_没带或为null时都不管_形状不对时不管并上报`() {
    fun screen(json: String) = PolicyParser.parse("""{ "policyVersion": 1 $json }""")

    val both = screen(""", "screen": { "keyguardDisabled": true, "stayOnWhilePluggedIn": true }""")
    assertEquals(ScreenPolicy(keyguardDisabled = true, stayOnWhilePluggedIn = true), both.screen)
    assertTrue(both.problems.isEmpty())
    assertEquals(ScreenPolicy(stayOnWhilePluggedIn = true), screen(""", "screen": { "stayOnWhilePluggedIn": true }""").screen)

    // 旧版主后台下发的策略里没有这一项，或显式为 null：两项都不管，也不算问题。
    for (absent in listOf("", """, "screen": null""")) {
      val policy = screen(absent)
      assertEquals(absent, ScreenPolicy(), policy.screen)
      assertTrue(absent, policy.problems.isEmpty())
    }

    val malformed = screen(""", "screen": true""")
    assertEquals(ScreenPolicy(), malformed.screen)
    assertTrue(malformed.problems.single().startsWith("screen："))
  }

  @Test
  fun `只开了锁机总开关时照锁_缺的两项按整包放行与不禁调试处理并上报`() {
    val policy = PolicyParser.parse("""{ "policyVersion": 1, "kiosk": { "enabled": true } }""")
    assertTrue(policy.kiosk.enabled)
    assertEquals(SettingsAccess.FULL, policy.kiosk.settingsAccess)
    assertFalse(policy.kiosk.blockDebugging)
    assertEquals(2, policy.problems.size)
  }

  @Test
  fun `门店号照策略读_没带或读不懂时为空且不算问题`() {
    fun policy(json: String) = PolicyParser.parse("""{ "policyVersion": 1 $json }""")

    assertEquals("1013", policy(""", "storeCode": "1013" """).storeCode)
    assertEquals("1013", policy(""", "storeCode": " 1013 " """).storeCode)
    // 旧版主后台不带这一项；null、空串、形状不对都不能冲掉本机记着的门店号，更不能显示成 "null"。
    for (absent in listOf("", """, "storeCode": null""", """, "storeCode": "  " """, """, "storeCode": {}""")) {
      assertNull(absent, policy(absent).storeCode)
      assertTrue(absent, policy(absent).problems.isEmpty())
    }
  }

  @Test
  fun `门店名称照策略读_没带或读不懂时为空且不影响门店号`() {
    fun policy(json: String) = PolicyParser.parse("""{ "policyVersion": 1, "storeCode": "1013" $json }""")

    assertEquals("Orion", policy(""", "storeName": " Orion " """).storeName)
    for (absent in listOf("", """, "storeName": null""", """, "storeName": "  " """, """, "storeName": 7""")) {
      assertNull(absent, policy(absent).storeName)
      assertEquals(absent, "1013", policy(absent).storeCode)
      assertTrue(absent, policy(absent).problems.isEmpty())
    }
  }
}
