package com.hbweb.deviceagent.core

/** 一个受管应用允许用哪张证书签名。 */
sealed interface SignerRule {
  /** 当前签名证书的 SHA-256 必须在这个集合里（大写十六进制，无冒号）。 */
  data class Pinned(val sha256: Set<String>) : SignerRule

  /** 必须与本机正在运行的管家是同一张证书——只给管家自己升级用。 */
  data object SameAsAgent : SignerRule
}

/** 写死在管家里的受管应用规则。策略只能在这张表的范围内下发。 */
data class ManagedPackage(
  val packageName: String,
  val signer: SignerRule,
  /** 是否允许「先卸载再全新安装」。收银 App 有本地数据，任何情况下都只覆盖安装。 */
  val allowUninstallForReinstall: Boolean,
)

/**
 * 管家只认这三个包。
 *
 * 白名单不跟着策略下发：即使总部接口被人控制，也只能让平板装我们自己签名的应用。
 * 新增受管应用必须发新版管家。
 */
object ManagedPackages {
  const val CASHIER = "com.hbweb.posipad"
  const val RUSTDESK = "com.hbweb.rustdesk"
  const val AGENT = "com.hbweb.deviceagent"

  private val all: Map<String, ManagedPackage> = listOf(
    ManagedPackage(
      packageName = CASHIER,
      // 收银 App 正式签名证书（vc20、vc21 实测一致）。
      signer = SignerRule.Pinned(
        setOf("75B81BA2E657248C68A7913351A32A971ACD1234D87F81FBFC429BB6B2DE4EA9"),
      ),
      allowUninstallForReinstall = false,
    ),
    ManagedPackage(
      packageName = RUSTDESK,
      // 公司版 RustDesk（hb7，CN=Hot Bargain）的签名证书。
      signer = SignerRule.Pinned(
        setOf("C9BF2D6DEDD63EDFB4DDCB474E0DC917B6AA864B15B8024629389A44106C7BB8"),
      ),
      // 只有管家全新安装的 RustDesk 才不受「受限制的设置」限制，所以允许先卸再装。
      allowUninstallForReinstall = true,
    ),
    ManagedPackage(
      packageName = AGENT,
      signer = SignerRule.SameAsAgent,
      allowUninstallForReinstall = false,
    ),
  ).associateBy { it.packageName }

  fun find(packageName: String): ManagedPackage? = all[packageName]

  val packageNames: Set<String> get() = all.keys
}
