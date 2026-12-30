package com.hbweb.deviceagent.core

/** 一轮同步走到哪一步，给「检查这台平板」和首次开通页显示。 */
sealed interface SyncStep {
  data object Registering : SyncStep
  data object FetchingPolicy : SyncStep
  data class Downloading(val packageName: String, val percent: Int) : SyncStep
  data class Installing(val packageName: String) : SyncStep
  /** 一个应用处理完了：[settled] = 已是目标版本（或按计划推迟），否则这一轮没装上，原因见 [failure]。 */
  data class AppFinished(val packageName: String, val settled: Boolean, val failure: InstallOutcome?) : SyncStep
  data object Applying : SyncStep
  data object Reporting : SyncStep
}

/** 首次开通页的五行。 */
enum class SetupRow { REGISTER, SETTINGS, POS, REMOTE_HELP, APPLY }

enum class SetupState { TODO, NOW, DONE, FAILED }

data class SetupItem(val row: SetupRow, val state: SetupState = SetupState.TODO, val percent: Int? = null, val failure: InstallOutcome? = null)

/** 首次开通的清单：按同步报上来的步骤推进，不自己猜进度。不可变，每一步得到一份新的。 */
data class SetupChecklist(val items: List<SetupItem> = SetupRow.entries.map { SetupItem(it) }) {
  fun on(step: SyncStep): SetupChecklist = when (step) {
    SyncStep.Registering -> set(SetupItem(SetupRow.REGISTER, SetupState.NOW))
    SyncStep.FetchingPolicy -> done(SetupRow.REGISTER).set(SetupItem(SetupRow.SETTINGS, SetupState.NOW))
    is SyncStep.Downloading -> done(SetupRow.SETTINGS).set(SetupItem(row(step.packageName), SetupState.NOW, percent = step.percent))
    is SyncStep.Installing -> done(SetupRow.SETTINGS).set(SetupItem(row(step.packageName), SetupState.NOW))
    is SyncStep.AppFinished -> done(SetupRow.SETTINGS).set(
      SetupItem(row(step.packageName), if (step.settled) SetupState.DONE else SetupState.FAILED, failure = if (step.settled) null else step.failure),
    )
    // 走到套设置还没动过的应用，就是策略里没有、这台用不着的。
    SyncStep.Applying -> done(SetupRow.SETTINGS).skipUntouchedApps().set(SetupItem(SetupRow.APPLY, SetupState.NOW))
    SyncStep.Reporting -> done(SetupRow.APPLY)
  }

  /** 这一行没成（登记不上、取不到设置）；后面还没做的保持没做。 */
  fun failed(row: SetupRow): SetupChecklist = set(SetupItem(row, SetupState.FAILED))

  fun state(row: SetupRow): SetupState = items.first { it.row == row }.state

  val failedApps: Int get() = items.count { it.row in APP_ROWS && it.state == SetupState.FAILED }

  private fun set(item: SetupItem) = SetupChecklist(items.map { if (it.row == item.row) item else it })

  private fun done(row: SetupRow) = set(SetupItem(row, SetupState.DONE))

  private fun skipUntouchedApps() =
    SetupChecklist(items.map { if (it.row in APP_ROWS && it.state == SetupState.TODO) it.copy(state = SetupState.DONE) else it })

  companion object {
    private val APP_ROWS = setOf(SetupRow.POS, SetupRow.REMOTE_HELP)

    /** 管家升级自己排在最后，算进「套用设置」那一行。 */
    private fun row(packageName: String): SetupRow = when (packageName) {
      ManagedPackages.CASHIER -> SetupRow.POS
      ManagedPackages.RUSTDESK -> SetupRow.REMOTE_HELP
      else -> SetupRow.APPLY
    }
  }
}
