import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AVATAR_REJECT_REASONS, getAvatarThumbnails, parseUtc, rejectAvatar } from './employeeAvatarService'

// 后端的 UTC 时间不管带不带 Z 都要读成同一刻
assert.equal(parseUtc('2026-12-27T01:02:03').toISOString(), '2026-12-27T01:02:03.000Z')
assert.equal(parseUtc('2026-12-27T01:02:03Z').toISOString(), '2026-12-27T01:02:03.000Z')
assert.equal(parseUtc('2026-12-27T12:02:03+11:00').toISOString(), '2026-12-27T01:02:03.000Z')

// 每个退回原因两种语言都有文案
for (const language of ['zh', 'en']) {
  const messages = JSON.parse(readFileSync(`src/pages/System/EmployeeProfiles/employeeProfilesMessages.${language}.json`, 'utf8'))
  assert.deepEqual(Object.keys(messages.system.employeeProfiles.avatar.reasons), [...AVATAR_REJECT_REASONS])
}

const calls: { url: string; init?: RequestInit }[] = []
let reply: unknown = null
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  calls.push({ url: String(url), init })
  return new Response(JSON.stringify({ success: true, data: reply }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}) as typeof fetch

// 用户编号大小写不一致也要对得上
reply = { enabled: true, items: [{ userGuid: 'ABC-1', url: 'https://example.test/a.jpg' }] }
assert.deepEqual(await getAvatarThumbnails(['abc-1']), { 'abc-1': 'https://example.test/a.jpg' })
assert.deepEqual(JSON.parse(String(calls[calls.length - 1]?.init?.body)), { userGuids: ['abc-1'] })

reply = true
await rejectAvatar('id-1', 'NotSelf', '请重拍')
assert.match(calls[calls.length - 1]?.url ?? '', /\/api\/employee-avatars\/reviews\/id-1\/reject$/)
assert.deepEqual(JSON.parse(String(calls[calls.length - 1]?.init?.body)), { reason: 'NotSelf', note: '请重拍' })

console.log('employeeAvatarService.test: ok')
