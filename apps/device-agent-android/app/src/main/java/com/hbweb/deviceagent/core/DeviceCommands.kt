package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** 总部给这一台平板下的一条指令。编号由总部分配，同一台平板上只增不减。 */
data class DeviceCommand(val id: Long, val type: String)

enum class CommandOutcome {
  DONE,
  FAILED,
  /** 这一版管家不认识这种指令。照样记为已处理，免得每轮同步都重试。 */
  UNSUPPORTED,
}

data class CommandResult(
  val id: Long,
  val type: String,
  val outcome: CommandOutcome,
  val detail: String?,
  val finishedAtMs: Long,
)

/** 随心跳上报：这台平板现在能不能被远程重置锁屏密码。 */
data class LockResetStatus(
  /** 管家登记过重置令牌（令牌只存在本机，不上传）。 */
  val tokenRegistered: Boolean,
  /** 系统已经认可这个令牌。平板登记令牌时已有密码的话，要等有人用旧密码解锁一次才会变成 true。 */
  val tokenActive: Boolean,
)

object DeviceCommands {
  /** 清空锁屏密码（店员忘记密码时由总部下达）。 */
  const val RESET_LOCK_PASSWORD = "reset_lock_password"

  private const val MAX_COMMANDS = 20
  private const val MAX_TYPE_LENGTH = 64

  /**
   * 从取策略接口的响应正文里读出指令。指令是可选的：旧版主后台不带这一项，读出来就是空。
   * 单条读不懂的直接跳过，不影响其它指令，也不影响策略本身。
   */
  fun parse(policyBody: String): List<DeviceCommand> {
    val array = try {
      JSONObject(policyBody).optJSONArray("commands")
    } catch (error: JSONException) {
      null
    } ?: return emptyList()
    val result = mutableListOf<DeviceCommand>()
    for (index in 0 until minOf(array.length(), MAX_COMMANDS)) {
      val item = array.optJSONObject(index) ?: continue
      val id = item.optLong("id", -1)
      val type = item.optString("type")
      if (id < 1 || type.isEmpty() || type.length > MAX_TYPE_LENGTH) continue
      result += DeviceCommand(id, type)
    }
    return result
  }

  /**
   * 这一轮要执行的指令：只取编号比「已处理到的编号」大的，按编号从小到大。
   * 这条规则同时挡住两件事：同一条指令被重复下发，以及旧的响应被人截下来重放。
   */
  fun pending(commands: List<DeviceCommand>, lastHandledId: Long): List<DeviceCommand> =
    commands.filter { it.id > lastHandledId }.distinctBy { it.id }.sortedBy { it.id }
}

/**
 * 指令的本机流水：已处理到哪个编号，以及最近几条的结果。
 * 结果每次心跳都带上（总部按编号去重），所以某一次心跳丢了也不会丢结果。
 */
data class CommandJournal(val lastHandledId: Long, val results: List<CommandResult>) {
  fun recorded(result: CommandResult): CommandJournal =
    CommandJournal(maxOf(lastHandledId, result.id), (results + result).takeLast(MAX_RESULTS))

  fun toJson(): String {
    val array = JSONArray()
    for (result in results) array.put(resultJson(result))
    return JSONObject().put("lastHandledId", lastHandledId).put("results", array).toString()
  }

  companion object {
    private const val MAX_RESULTS = 5
    val EMPTY = CommandJournal(0, emptyList())

    fun resultJson(result: CommandResult): JSONObject = JSONObject()
      .put("id", result.id)
      .put("type", result.type)
      .put("outcome", result.outcome.name)
      .put("detail", result.detail ?: JSONObject.NULL)
      .put("finishedAtMs", result.finishedAtMs)

    /** 读不懂就当没有流水。此时编号从 0 算起，总部尚未完成的指令会再执行一次（重置密码重复执行无害）。 */
    fun fromJson(json: String?): CommandJournal {
      if (json == null) return EMPTY
      return try {
        val root = JSONObject(json)
        val array = root.optJSONArray("results") ?: JSONArray()
        val results = mutableListOf<CommandResult>()
        for (index in 0 until array.length()) {
          val item = array.optJSONObject(index) ?: continue
          val outcome = CommandOutcome.entries.firstOrNull { it.name == item.optString("outcome") } ?: continue
          results += CommandResult(
            id = item.optLong("id"),
            type = item.optString("type"),
            outcome = outcome,
            detail = if (item.isNull("detail")) null else item.optString("detail"),
            finishedAtMs = item.optLong("finishedAtMs"),
          )
        }
        CommandJournal(maxOf(0, root.optLong("lastHandledId", 0)), results)
      } catch (error: JSONException) {
        EMPTY
      }
    }
  }
}
