package com.hbweb.deviceagent.core

/** 本机上一个已安装应用的现状。 */
data class InstalledApp(
  val versionCode: Long,
  /** 是谁装的；adb 或文件管理器装的可能为空。 */
  val installerPackage: String?,
  /** 当前签名证书 SHA-256，大写十六进制。 */
  val signerSha256: String,
)

sealed interface InstallDecision {
  /** 已经是目标版本，不用动。 */
  data object UpToDate : InstallDecision

  /** 本机版本比策略还新（例如收银 App 自己升过级）：不降级，原样保留。 */
  data object NewerInstalled : InstallDecision

  /** 全新安装或覆盖升级。 */
  data class Install(val upgrade: Boolean) : InstallDecision

  /** 先卸载再全新安装，让应用变成「管家亲自装的」。 */
  data object ReinstallAsAgent : InstallDecision
}

/**
 * 决定一个受管应用要不要装。
 *
 * 「先卸再装」只在两个条件同时满足时发生：策略明确要求（reinstallIfForeignInstaller），
 * 并且写死的规则允许（收银 App 与管家自己永远不允许）。开通时要不要重装，
 * 也由总部在策略里打这个开关来表达，管家不自己猜。
 */
object InstallPlanner {
  fun decide(app: AppPolicy, rule: ManagedPackage, installed: InstalledApp?): InstallDecision {
    if (installed == null) return InstallDecision.Install(upgrade = false)
    if (installed.versionCode > app.versionCode) return InstallDecision.NewerInstalled

    val installedByAgent = installed.installerPackage == ManagedPackages.AGENT
    val mayReinstall = app.reinstallIfForeignInstaller && rule.allowUninstallForReinstall
    if (!installedByAgent && mayReinstall) return InstallDecision.ReinstallAsAgent

    return if (installed.versionCode == app.versionCode) InstallDecision.UpToDate
    else InstallDecision.Install(upgrade = true)
  }

  /**
   * 这次动作要不要等升级时间段。
   *
   * 只管「机器上已经装着」的情况：覆盖安装和先卸再装都会直接结束正在运行的应用，
   * 收银中发生就是打断收银。全新安装不受限——开通新平板不应该等到夜里。
   */
  fun mustWaitForWindow(app: AppPolicy, decision: InstallDecision, minuteOfDay: Int): Boolean {
    val window = app.upgradeWindow ?: return false
    val touchesRunningApp = when (decision) {
      is InstallDecision.Install -> decision.upgrade
      InstallDecision.ReinstallAsAgent -> true
      InstallDecision.UpToDate, InstallDecision.NewerInstalled -> false
    }
    return touchesRunningApp && !window.contains(minuteOfDay)
  }

  /**
   * 安装顺序：管家自己永远排最后——它一升级，进程就会被系统结束，
   * 排在前面会让同一轮里其它应用装不上。
   */
  fun order(apps: List<AppPolicy>): List<AppPolicy> =
    apps.sortedBy { if (it.packageName == ManagedPackages.AGENT) 1 else 0 }
}
