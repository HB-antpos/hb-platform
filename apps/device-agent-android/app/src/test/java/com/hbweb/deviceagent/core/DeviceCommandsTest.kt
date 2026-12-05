package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceCommandsTest {
  private val reset = DeviceCommands.RESET_LOCK_PASSWORD

  @Test
  fun `旧版主后台的策略不带指令时读出来是空`() {
    assertEquals(emptyList<DeviceCommand>(), DeviceCommands.parse("""{"policyVersion":4,"apps":[]}"""))
    assertEquals(emptyList<DeviceCommand>(), DeviceCommands.parse("不是 JSON"))
  }

  @Test
  fun `读不懂的单条指令被跳过，其余照常`() {
    val body = """{"policyVersion":4,"commands":[
      {"id":7,"type":"$reset"}, {"id":0,"type":"$reset"}, {"type":"$reset"},
      {"id":8}, "乱写", {"id":9,"type":"${"x".repeat(65)}"}, {"id":10,"type":"reboot"}]}"""
    assertEquals(listOf(DeviceCommand(7, reset), DeviceCommand(10, "reboot")), DeviceCommands.parse(body))
  }

  @Test
  fun `只执行编号比已处理编号大的指令，按编号从小到大，重复的只留一条`() {
    val commands = listOf(DeviceCommand(12, reset), DeviceCommand(5, reset), DeviceCommand(9, "reboot"), DeviceCommand(12, reset))
    assertEquals(listOf(DeviceCommand(9, "reboot"), DeviceCommand(12, reset)), DeviceCommands.pending(commands, 5))
    // 重放一份旧响应：里面的编号都不比已处理的大，一条都不执行。
    assertEquals(emptyList<DeviceCommand>(), DeviceCommands.pending(commands, 12))
  }

  @Test
  fun `流水记住已处理到的编号，只保留最近五条结果，存取一致`() {
    var journal = CommandJournal.EMPTY
    for (id in 1L..7L) {
      journal = journal.recorded(CommandResult(id, reset, if (id == 7L) CommandOutcome.FAILED else CommandOutcome.DONE, if (id == 7L) "TOKEN_NOT_ACTIVE" else null, id * 1000))
    }
    assertEquals(7, journal.lastHandledId)
    assertEquals(listOf(3L, 4L, 5L, 6L, 7L), journal.results.map { it.id })
    assertEquals(journal, CommandJournal.fromJson(journal.toJson()))
    // 乱序记一条旧编号的结果，不能把已处理编号往回拨。
    assertEquals(7, journal.recorded(CommandResult(2, reset, CommandOutcome.DONE, null, 1)).lastHandledId)
  }

  @Test
  fun `流水读不懂时从零开始`() {
    assertEquals(CommandJournal.EMPTY, CommandJournal.fromJson(null))
    assertEquals(CommandJournal.EMPTY, CommandJournal.fromJson("{坏的"))
    assertEquals(0, CommandJournal.fromJson("""{"lastHandledId":-3}""").lastHandledId)
  }

  @Test
  fun `心跳带上重置能力与指令结果，旧字段不受影响`() {
    fun heartbeat(lockReset: LockResetStatus?, commands: CommandJournal?) = Heartbeat(
      agentVersionCode = 3,
      agentVersionName = "0.2.0",
      isDeviceOwner = true,
      appliedPolicyVersion = 4,
      androidRelease = "16",
      sdkInt = 36,
      securityPatch = "2026-11-01",
      manufacturer = "samsung",
      model = "SM-X820",
      serialNumber = null,
      apps = emptyList(),
      policyProblems = emptyList(),
      sentAtMs = 1,
      lockReset = lockReset,
      commands = commands,
    )
    val journal = CommandJournal.EMPTY.recorded(CommandResult(12, reset, CommandOutcome.DONE, null, 99))
    val json = JSONObject(AgentMessages.heartbeat(heartbeat(LockResetStatus(tokenRegistered = true, tokenActive = false), journal)))
    assertTrue(json.getJSONObject("lockReset").getBoolean("tokenRegistered"))
    assertFalse(json.getJSONObject("lockReset").getBoolean("tokenActive"))
    assertEquals(12, json.getLong("lastCommandId"))
    val result = json.getJSONArray("commandResults").getJSONObject(0)
    assertEquals(12, result.getLong("id"))
    assertEquals("DONE", result.getString("outcome"))
    assertTrue(result.isNull("detail"))
    assertEquals(99, result.getLong("finishedAtMs"))
    assertEquals(3, json.getLong("agentVersionCode"))

    val bare = JSONObject(AgentMessages.heartbeat(heartbeat(null, null)))
    assertTrue(bare.isNull("lockReset"))
    assertTrue(bare.isNull("lastCommandId"))
    assertEquals(0, bare.getJSONArray("commandResults").length())
  }
}
