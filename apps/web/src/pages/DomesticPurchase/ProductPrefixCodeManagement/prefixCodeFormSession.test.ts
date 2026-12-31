import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 前缀弹窗每次打开都要连同表单实例整个重建。复用同一个表单实例时，连续编辑两个前缀，
// 第二个弹窗标题是新前缀、内容却是上一个，保存就会写错前缀（2026-12-09 国内商品弹窗同一问题）。
// 弹窗依赖 DOM，Node 里渲染不出来，这里守住「从关到开换编号，编号就是弹窗本体的 key，表单实例在本体里」。
const source = readFileSync(
  resolve('src/pages/DomesticPurchase/ProductPrefixCodeManagement/PrefixCodeFormModal.tsx'),
  'utf8',
)

const dialogStart = source.indexOf('\nfunction PrefixCodeFormDialog(')
assert.ok(dialogStart > 0, '弹窗本体 PrefixCodeFormDialog 必须独立且不导出，调用方不能绕过换编号的外层')

const shellStart = source.indexOf('export default function PrefixCodeFormModal(')
assert.ok(shellStart > 0 && shellStart < dialogStart, '对外导出的 PrefixCodeFormModal 必须是负责换编号的外层')
const shell = source.slice(shellStart, dialogStart)
const dialog = source.slice(dialogStart)

assert.match(
  shell,
  /if \(props\.open !== wasOpen\) \{\s*setWasOpen\(props\.open\)\s*if \(props\.open\) \{\s*setFormSession\(\(session\) => session \+ 1\)/,
  '从关到开时必须递增 formSession，关闭时不变',
)
assert.match(shell, /<PrefixCodeFormDialog key=\{formSession\} \{\.\.\.props\} \/>/, 'formSession 必须是弹窗本体的 key')
assert.ok(!shell.includes('Form.useForm'), '表单实例不能放在外层，否则换 key 也不会重建')
assert.ok(dialog.includes('Form.useForm<PrefixCodeFormValues>()'), '表单实例必须在弹窗本体里创建')
assert.equal((source.match(/<PrefixCodeFormDialog\b/g) ?? []).length, 1, '弹窗本体只能在外层使用一次')

console.log('prefixCodeFormSession.test.ts: ok')
