package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 安装决策与提交前四项校验。 */
class InstallRulesTest {
  private val cashierCert = "75B81BA2E657248C68A7913351A32A971ACD1234D87F81FBFC429BB6B2DE4EA9"
  private val rustdeskCert = "C9BF2D6DEDD63EDFB4DDCB474E0DC917B6AA864B15B8024629389A44106C7BB8"
  private val agentCert = "A".repeat(64)
  private val otherCert = "B".repeat(64)
  private val sha = "c".repeat(64)

  private fun app(packageName: String, versionCode: Long, reinstall: Boolean = false) = AppPolicy(
    packageName = packageName,
    versionCode = versionCode,
    sha256 = sha,
    url = null,
    blockUninstall = true,
    runtimePermissions = emptyList(),
    reinstallIfForeignInstaller = reinstall,
  )

  private fun rule(packageName: String) = ManagedPackages.find(packageName)!!

  private fun installed(versionCode: Long, installer: String?, cert: String) =
    InstalledApp(versionCode, installer, cert)

  private fun single(cert: String, history: Set<String> = setOf(cert)) =
    SignerEvidence(hasMultipleSigners = false, currentSignerDigests = setOf(cert), signingCertificateHistory = history)

  // ---- 安装决策 ----

  @Test
  fun `没装就全新安装`() {
    val decision = InstallPlanner.decide(app(ManagedPackages.CASHIER, 22), rule(ManagedPackages.CASHIER), null)
    assertEquals(InstallDecision.Install(upgrade = false), decision)
  }

  @Test
  fun `版本低就覆盖升级 版本相同不动 本机更新不降级`() {
    val cashier = rule(ManagedPackages.CASHIER)
    val target = app(ManagedPackages.CASHIER, 22)
    assertEquals(
      InstallDecision.Install(upgrade = true),
      InstallPlanner.decide(target, cashier, installed(21, null, cashierCert)),
    )
    assertEquals(InstallDecision.UpToDate, InstallPlanner.decide(target, cashier, installed(22, null, cashierCert)))
    assertEquals(
      InstallDecision.NewerInstalled,
      InstallPlanner.decide(target, cashier, installed(23, null, cashierCert)),
    )
  }

  @Test
  fun `收银 App 即使策略要求也绝不先卸再装`() {
    val decision = InstallPlanner.decide(
      app(ManagedPackages.CASHIER, 22, reinstall = true),
      rule(ManagedPackages.CASHIER),
      installed(22, "com.android.packageinstaller", cashierCert),
    )
    assertEquals(InstallDecision.UpToDate, decision)
  }

  @Test
  fun `RustDesk 不是管家装的且策略明确要求才先卸再装`() {
    val rustdesk = rule(ManagedPackages.RUSTDESK)
    val foreign = installed(6707, null, rustdeskCert)
    assertEquals(
      InstallDecision.UpToDate,
      InstallPlanner.decide(app(ManagedPackages.RUSTDESK, 6707, reinstall = false), rustdesk, foreign),
    )
    assertEquals(
      InstallDecision.ReinstallAsAgent,
      InstallPlanner.decide(app(ManagedPackages.RUSTDESK, 6707, reinstall = true), rustdesk, foreign),
    )
    // 已经是管家装的：不会反复卸了又装。
    assertEquals(
      InstallDecision.UpToDate,
      InstallPlanner.decide(
        app(ManagedPackages.RUSTDESK, 6707, reinstall = true),
        rustdesk,
        installed(6707, ManagedPackages.AGENT, rustdeskCert),
      ),
    )
    // 本机版本更新时不卸：卸了再装等于降级。
    assertEquals(
      InstallDecision.NewerInstalled,
      InstallPlanner.decide(
        app(ManagedPackages.RUSTDESK, 6707, reinstall = true),
        rustdesk,
        installed(6800, null, rustdeskCert),
      ),
    )
  }

  @Test
  fun `管家自己排在最后装`() {
    val ordered = InstallPlanner.order(
      listOf(app(ManagedPackages.AGENT, 2), app(ManagedPackages.CASHIER, 22), app(ManagedPackages.RUSTDESK, 6707)),
    )
    assertEquals(
      listOf(ManagedPackages.CASHIER, ManagedPackages.RUSTDESK, ManagedPackages.AGENT),
      ordered.map { it.packageName },
    )
  }

  // ---- 升级时间段 ----

  @Test
  fun `时间段含开始不含结束 可以跨午夜 起止相同永远不命中`() {
    val evening = UpgradeWindow(22 * 60, 23 * 60)
    assertFalse(evening.contains(22 * 60 - 1))
    assertTrue(evening.contains(22 * 60))
    assertTrue(evening.contains(23 * 60 - 1))
    assertFalse(evening.contains(23 * 60))

    val overnight = UpgradeWindow(23 * 60, 60)
    assertTrue(overnight.contains(23 * 60 + 30))
    assertTrue(overnight.contains(0))
    assertTrue(overnight.contains(59))
    assertFalse(overnight.contains(60))
    assertFalse(overnight.contains(12 * 60))

    for (minute in listOf(0, 1, 720, 1439)) assertFalse(UpgradeWindow.CLOSED.contains(minute))
  }

  @Test
  fun `时间段外只推迟会打断正在用的应用的动作 全新安装不受限`() {
    val window = UpgradeWindow(22 * 60, 23 * 60)
    val noon = 12 * 60
    val limited = app(ManagedPackages.CASHIER, 22).copy(upgradeWindow = window)

    assertTrue(InstallPlanner.mustWaitForWindow(limited, InstallDecision.Install(upgrade = true), noon))
    assertTrue(InstallPlanner.mustWaitForWindow(limited, InstallDecision.ReinstallAsAgent, noon))
    // 全新安装：机器上还没有这个应用，开通新平板不用等到夜里。
    assertFalse(InstallPlanner.mustWaitForWindow(limited, InstallDecision.Install(upgrade = false), noon))
    assertFalse(InstallPlanner.mustWaitForWindow(limited, InstallDecision.UpToDate, noon))
    assertFalse(InstallPlanner.mustWaitForWindow(limited, InstallDecision.NewerInstalled, noon))

    // 到了时间段里就放行；没设时间段的应用任何时候都不等。
    assertFalse(InstallPlanner.mustWaitForWindow(limited, InstallDecision.Install(upgrade = true), 22 * 60 + 5))
    assertFalse(
      InstallPlanner.mustWaitForWindow(app(ManagedPackages.CASHIER, 22), InstallDecision.Install(upgrade = true), noon),
    )

    // 时间段配错（关死）：升级一直等，全新安装照装。
    val closed = limited.copy(upgradeWindow = UpgradeWindow.CLOSED)
    assertTrue(InstallPlanner.mustWaitForWindow(closed, InstallDecision.Install(upgrade = true), 22 * 60 + 5))
    assertFalse(InstallPlanner.mustWaitForWindow(closed, InstallDecision.Install(upgrade = false), noon))
  }

  // ---- 四项校验 ----

  private fun check(
    packageName: String = ManagedPackages.CASHIER,
    policyVersion: Long = 22,
    fileSha: String = sha,
    archivePackage: String = packageName,
    archiveVersion: Long = policyVersion,
    signer: SignerEvidence = single(cashierCert),
    installed: InstalledApp? = null,
  ) = ArtifactVerifier.check(
    app = app(packageName, policyVersion),
    rule = rule(packageName),
    fileSha256 = fileSha,
    archive = ArchiveFacts(archivePackage, archiveVersion, signer),
    installed = installed,
    agentSigner = agentCert,
  )

  @Test
  fun `四项都对才放行`() {
    assertNull(check())
    // SHA-256 比对不分大小写。
    assertNull(check(fileSha = sha.uppercase()))
    assertNull(check(installed = installed(21, null, cashierCert)))
  }

  @Test
  fun `文件 包名 版本号任何一项不符都拒绝`() {
    assertEquals(ArtifactRejection.SHA256_MISMATCH, check(fileSha = "d".repeat(64)))
    assertEquals(ArtifactRejection.PACKAGE_MISMATCH, check(archivePackage = ManagedPackages.RUSTDESK))
    assertEquals(ArtifactRejection.VERSION_MISMATCH, check(archiveVersion = 23))
    assertEquals(ArtifactRejection.DOWNGRADE, check(installed = installed(23, null, cashierCert)))
  }

  @Test
  fun `签名不是白名单里的证书就拒绝`() {
    assertEquals(ArtifactRejection.SIGNER_MISMATCH, check(signer = single(otherCert)))
    // 用 RustDesk 的证书签收银 App 的包名也不行：证书按包名分别钉住。
    assertEquals(ArtifactRejection.SIGNER_MISMATCH, check(signer = single(rustdeskCert)))
    // 白名单证书只出现在历史里、当前签名是别人的：不放行。
    assertEquals(
      ArtifactRejection.SIGNER_MISMATCH,
      check(signer = single(otherCert, history = setOf(otherCert, cashierCert))),
    )
    // 已装版本的证书不在新包的证书历史里：系统也会拒绝，提前拦下。
    assertEquals(ArtifactRejection.SIGNER_MISMATCH, check(installed = installed(21, null, otherCert)))
  }

  @Test
  fun `读不清签名的包一律拒绝`() {
    val multi = SignerEvidence(true, setOf(cashierCert, otherCert), emptySet())
    assertEquals(ArtifactRejection.SIGNER_UNREADABLE, check(signer = multi))
    assertEquals(ArtifactRejection.SIGNER_UNREADABLE, check(signer = SignerEvidence(false, emptySet(), emptySet())))
    assertEquals(
      ArtifactRejection.SIGNER_UNREADABLE,
      check(signer = SignerEvidence(false, setOf(cashierCert.lowercase()), setOf(cashierCert.lowercase()))),
    )
    assertEquals(
      ArtifactRejection.SIGNER_UNREADABLE,
      check(signer = SignerEvidence(false, setOf(cashierCert), setOf(otherCert))),
    )
  }

  @Test
  fun `管家自己升级必须是同一张证书`() {
    assertNull(check(packageName = ManagedPackages.AGENT, policyVersion = 2, signer = single(agentCert)))
    assertEquals(
      ArtifactRejection.SIGNER_MISMATCH,
      check(packageName = ManagedPackages.AGENT, policyVersion = 2, signer = single(otherCert)),
    )
    // 管家证书永远不换：即使新包的证书历史里有旧证书（轮换）也不接受。
    assertEquals(
      ArtifactRejection.SIGNER_MISMATCH,
      check(
        packageName = ManagedPackages.AGENT,
        policyVersion = 2,
        signer = single(otherCert, history = setOf(agentCert, otherCert)),
      ),
    )
  }
}
