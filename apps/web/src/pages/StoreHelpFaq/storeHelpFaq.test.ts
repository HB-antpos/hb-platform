import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  STORE_HELP_FAQ_CONTACT_EMAIL,
  STORE_HELP_FAQ_COPY,
  STORE_HELP_FAQ_PATH,
  STORE_HELP_FAQ_POS_PRIVACY_PATH,
  type StoreHelpFaqGroup,
  type StoreHelpFaqLanguage,
  type StoreHelpFaqTab,
} from './faqContent'
import {
  buildStoreHelpFaqNumbering,
  filterStoreHelpFaqGroups,
  findStoreHelpFaqTabByQuestionId,
  fromStoreHelpFaqAnchor,
  isStoreHelpFaqHeading,
  parseStoreHelpFaqText,
  resolveStoreHelpFaqLanguage,
  resolveStoreHelpFaqTab,
  toStoreHelpFaqAnchor,
} from './faqText'

const appSource = readFileSync('src/App.tsx', 'utf8')
const publicPathSource = readFileSync('src/pages/MobilePrivacy/publicPath.ts', 'utf8')
// 问答内容已落库，页面在接口失败时使用的兜底快照就是这里断言的数据（与后端种子逐字节一致，见 faqData.test.ts）
const STORE_HELP_FAQ_GROUPS = (JSON.parse(readFileSync('src/pages/StoreHelpFaq/faqSnapshot.json', 'utf8')) as {
  tabs: Record<StoreHelpFaqTab, StoreHelpFaqGroup[]>
}).tabs

// 路由：懒加载 + 免登录白名单
assert.equal(STORE_HELP_FAQ_PATH, '/support/faq')
assert.ok(appSource.includes("const StoreHelpFaqPage = lazy(() => import('./pages/StoreHelpFaq'))"))
assert.ok(appSource.includes('path="/support/faq"'))
assert.ok(publicPathSource.includes("'/support/faq'"))

// 记号解析：中文页主显中文并附英文小字，英文页只显示英文
assert.deepEqual(parseStoreHelpFaqText('点 [p:Pay Now|立即付款]。', 'zh'), [
  { kind: 'text', text: '点 ' },
  { kind: 'control', variant: 'p', label: '立即付款', secondary: 'Pay Now' },
  { kind: 'text', text: '。' },
])
assert.deepEqual(parseStoreHelpFaqText('Tap [p:Pay Now|立即付款].', 'en'), [
  { kind: 'text', text: 'Tap ' },
  { kind: 'control', variant: 'p', label: 'Pay Now' },
  { kind: 'text', text: '.' },
])
// 非字母开头的英文（数字、符号、中英混排）不重复附注
assert.deepEqual(parseStoreHelpFaqText('[k:10%]', 'zh'), [{ kind: 'control', variant: 'k', label: '10%' }])
assert.deepEqual(parseStoreHelpFaqText('[k:中 / EN]', 'zh'), [{ kind: 'control', variant: 'k', label: '中 / EN' }])
assert.deepEqual(parseStoreHelpFaqText('[tab:iOS]', 'zh'), [{ kind: 'control', variant: 'tab', label: 'iOS' }])
assert.deepEqual(parseStoreHelpFaqText('[tab:Lay-bys|分期订单]', 'zh'), [
  { kind: 'control', variant: 'tab', label: '分期订单', secondary: 'Lay-bys' },
])

// 内容完整性：中英齐全、id 唯一、记号全部可解析
const tabs = Object.keys(STORE_HELP_FAQ_GROUPS) as StoreHelpFaqTab[]
const languages: StoreHelpFaqLanguage[] = ['en', 'zh']
const seenIds = new Set<string>()
for (const tab of tabs) {
  for (const group of STORE_HELP_FAQ_GROUPS[tab]) {
    assert.ok(group.questions.length > 0, `${tab}/${group.id} 没有问题`)
    for (const question of group.questions) {
      assert.ok(!seenIds.has(question.id), `重复的问题 id: ${question.id}`)
      seenIds.add(question.id)
      assert.equal(question.steps.en.length, question.steps.zh.length, `${question.id} 中英步骤数不一致`)
      assert.equal(question.steps.en.filter(isStoreHelpFaqHeading).length, question.steps.zh.filter(isStoreHelpFaqHeading).length)
      if (question.tips) {
        assert.equal(question.tips.en.length, question.tips.zh.length, `${question.id} 中英提示数不一致`)
      }
      for (const language of languages) {
        assert.ok(question.title[language].trim(), `${question.id} 缺 ${language} 标题`)
        const texts = [
          question.where[language],
          ...question.steps[language],
          ...(question.tips?.[language] ?? []),
          ...(question.related?.[language].map((item) => item.body) ?? []),
        ]
        for (const text of texts) {
          for (const segment of parseStoreHelpFaqText(text, language)) {
            if (segment.kind === 'text') {
              assert.ok(!/\[(k|p|t|d|i|g|tab):/.test(segment.text), `${question.id} 有未解析的记号: ${text}`)
            }
          }
        }
      }
    }
  }
}
const countQuestions = (tab: StoreHelpFaqTab) => STORE_HELP_FAQ_GROUPS[tab].reduce((total, group) => total + group.questions.length, 0)
// 快照当前的题数（防止快照被误截断）；刷新快照后同步更新这几个数字
assert.equal(countQuestions('pos'), 29)
assert.equal(countQuestions('tablet'), 29)
assert.equal(countQuestions('mobile'), 24)

// 编号跨分组连续，过滤后保持原编号
const posNumbering = buildStoreHelpFaqNumbering(STORE_HELP_FAQ_GROUPS.pos)
assert.equal(posNumbering.get('remove'), 1)
assert.equal(posNumbering.get('hold-recall'), 4)
assert.equal(posNumbering.get('voucher'), 7)
assert.equal(posNumbering.get('card-failure'), 8)
// zeller-card-failure 追加在 pay 分组末尾（第 13 题），其后各题编号随之 +1
assert.equal(posNumbering.get('zeller-card-failure'), 13)
assert.equal(posNumbering.get('pos-daily-close'), 14)
assert.equal(posNumbering.get('return-scan'), 20)
assert.equal(posNumbering.get('scanner-double-scan'), 21)
assert.equal(posNumbering.get('anz-terminal-unresponsive'), 23)
assert.equal(posNumbering.get('advertisement-manage'), 25)
assert.equal(posNumbering.get('advertisement-not-playing'), 26)
assert.equal(posNumbering.get('app-update'), 27)
assert.equal(posNumbering.get('remote-assist'), 28)
assert.equal(posNumbering.get('pda-product-sync'), 29)
const tabletNumbering = buildStoreHelpFaqNumbering(STORE_HELP_FAQ_GROUPS.tablet)
assert.equal(tabletNumbering.get('tablet-remove'), 1)
assert.equal(tabletNumbering.get('tablet-zeller-card-failure'), 12)
assert.equal(tabletNumbering.get('tablet-daily-close'), 16)
assert.equal(tabletNumbering.get('tablet-pda-product-sync'), 29)
const mobileNumbering = buildStoreHelpFaqNumbering(STORE_HELP_FAQ_GROUPS.mobile)
// roster-manage 追加在 people 分组末尾（第 4 题），其后各题编号随之 +1
assert.equal(mobileNumbering.get('roster-manage'), 4)
assert.equal(mobileNumbering.get('revenue-report'), 7)
assert.equal(mobileNumbering.get('product-report'), 8)
assert.equal(mobileNumbering.get('supplier-invoices'), 13)
assert.equal(mobileNumbering.get('promotions-manage'), 15)
assert.equal(mobileNumbering.get('promotion-not-applied'), 16)
assert.equal(mobileNumbering.get('floating-button'), 19)
assert.equal(mobileNumbering.get('app-download'), 20)
// 对讲分组追加在移动端末尾，前面各题编号不变
assert.equal(mobileNumbering.get('intercom-start'), 21)
assert.equal(mobileNumbering.get('intercom-troubleshooting'), 24)

// 搜索：中英按钮名都能命中，多词需全部命中，空词返回全部
const refundHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '退款', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(refundHits.includes('refund'))
assert.ok(refundHits.includes('no-receipt-refund'))
const englishLabelHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'whole order', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(englishLabelHits.includes('order-discount'))
const holdHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '挂单', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(holdHits.includes('hold-recall') && holdHits.includes('held-other-till'))
const squareHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'square', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.deepEqual(squareHits, ['card-terminal-pairing'])
const dailyCloseHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '日结', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(dailyCloseHits.includes('pos-daily-close'))
const settleHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'settle & print', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(settleHits.includes('pos-daily-close'))
const remoteHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '设备号', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(remoteHits.includes('remote-assist'))
const remoteEnHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'remote maintenance', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(remoteEnHits.includes('remote-assist'))
const frozenHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '死机', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.deepEqual(frozenHits, ['anz-terminal-unresponsive'])
const funcClearHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'func clear', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(funcClearHits.includes('anz-terminal-unresponsive'))
const pdaHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'PDA 改价', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(pdaHits.includes('pda-product-sync'))
const dataDownloadHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'data download', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(dataDownloadHits.includes('pda-product-sync'))
const adHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '广告', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(adHits.includes('advertisement-manage') && adHits.includes('advertisement-not-playing'))
const adEnHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'advertisements', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(adEnHits.includes('advertisement-manage'))
const reportHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, '营业额报告', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(reportHits.includes('revenue-report'))
const productReportHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, 'product report', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(productReportHits.includes('product-report'))
// 本次新增 / 改写的条目：中英关键词都能搜到
const onlineReceiptHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, 'online receipt', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(onlineReceiptHits.includes('online-receipt'))
const guardianLinkHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, '家长签字', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(guardianLinkHits.includes('minor-guardian-link'))
// 店长手机端排班：中文按钮名、英文按钮名都能搜到；标签与权限与手机端 Roster 页一致
const rosterZhHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, '发布本周', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(rosterZhHits.includes('roster-manage'))
const rosterEnHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, 'publish week', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(rosterEnHits.includes('roster-manage'))
const rosterQuestion = STORE_HELP_FAQ_GROUPS.mobile.flatMap((group) => group.questions).find((question) => question.id === 'roster-manage')
assert.deepEqual(rosterQuestion?.permissions, ['Attendance.Schedule.ViewStore', 'Attendance.Schedule.EditManagedStore'])
// 对讲：中英关键词都能搜到 4 条；权限码与后端 Permissions.Chat 一致
const intercomGroup = STORE_HELP_FAQ_GROUPS.mobile.find((group) => group.id === 'intercom')
assert.ok(intercomGroup)
for (const [query, language] of [['对讲', 'zh'], ['intercom', 'en']] as const) {
  const intercomHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, query, language).flatMap((group) => group.questions.map((question) => question.id))
  for (const question of intercomGroup.questions) assert.ok(intercomHits.includes(question.id), `搜「${query}」应命中 ${question.id}`)
}
for (const question of intercomGroup.questions) {
  assert.deepEqual(question.permissions, ['Chat.Use', 'Chat.Intercom'])
}
const candyThemeHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '糖果紫', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(candyThemeHits.includes('color-theme'))
const scannerHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, '扫码枪灵敏度', 'zh').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(scannerHits.includes('scanner-double-scan'))
const scannerEnHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.pos, 'scanner sensitivity', 'en').flatMap((group) => group.questions.map((question) => question.id))
assert.ok(scannerEnHits.includes('scanner-double-scan'))
// Zeller 刷卡异常：收银端和平板各有一条，中英关键词都能搜到
for (const [tab, questionId] of [['pos', 'zeller-card-failure'], ['tablet', 'tablet-zeller-card-failure']] as const) {
  for (const [query, language] of [['zeller 未知', 'zh'], ['zeller unknown', 'en']] as const) {
    const zellerHits = filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS[tab], query, language).flatMap((group) => group.questions.map((question) => question.id))
    assert.ok(zellerHits.includes(questionId), `${tab} 搜「${query}」应命中 ${questionId}`)
  }
}
// 正文里「见『某某问题？』」的引用必须对得上真实标题，改标题时不会留下找不到的指引
const faqQuestions = tabs.flatMap((tab) => STORE_HELP_FAQ_GROUPS[tab].flatMap((group) => group.questions))
for (const [language, reference] of [['zh', /「([^「」]*？)」/g], ['en', /“([^“”]*\?)”/g]] as const) {
  const titles = new Set(faqQuestions.map((question) => question.title[language]))
  for (const question of STORE_HELP_FAQ_GROUPS.tablet.flatMap((group) => group.questions)) {
    const text = [...question.steps[language], ...(question.tips?.[language] ?? [])].join('\n')
    for (const match of text.matchAll(reference)) assert.ok(titles.has(match[1]), `${question.id} 引用的问题不存在：${match[1]}`)
  }
}
assert.deepEqual(filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, 'zzz-no-match', 'en'), [])
assert.equal(filterStoreHelpFaqGroups(STORE_HELP_FAQ_GROUPS.mobile, '   ', 'en'), STORE_HELP_FAQ_GROUPS.mobile)

// 语言与标签解析
assert.equal(resolveStoreHelpFaqLanguage('en', 'zh-CN'), 'en')
assert.equal(resolveStoreHelpFaqLanguage(null, 'zh-CN'), 'zh')
assert.equal(resolveStoreHelpFaqLanguage('fr', 'en-AU'), 'en')
assert.equal(resolveStoreHelpFaqTab('mobile'), 'mobile')
assert.equal(resolveStoreHelpFaqTab('tablet'), 'tablet')
assert.equal(resolveStoreHelpFaqTab('other'), 'pos')

// 锚点：分享链接能定位到问题所在标签
assert.equal(toStoreHelpFaqAnchor('daily-closes'), 'faq-daily-closes')
assert.equal(fromStoreHelpFaqAnchor('#faq-daily-closes'), 'daily-closes')
assert.equal(fromStoreHelpFaqAnchor('#other'), undefined)
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'daily-closes'), 'mobile')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'revenue-report'), 'mobile')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'product-report'), 'mobile')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'lay-by-continue'), 'pos')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'pos-daily-close'), 'pos')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'tablet-offline-payment'), 'tablet')
assert.equal(findStoreHelpFaqTabByQuestionId(STORE_HELP_FAQ_GROUPS, 'missing'), undefined)

// iPad 版说明与公开联系方式：本页是 App Store 里 HB POS（iPad）的「技术支持网址」，审核方必须看得到可用邮箱
const pageSource = readFileSync('src/pages/StoreHelpFaq/index.tsx', 'utf8')
assert.match(STORE_HELP_FAQ_CONTACT_EMAIL, /^[^\s@]+@[^\s@]+\.[^\s@]+$/)
// 邮箱必须与 POS 隐私政策页（中英两份）里的联系邮箱是同一个，避免两处公开页面写出不同地址
for (const file of ['pos-privacy-policy.en.json', 'pos-privacy-policy.zh.json']) {
  const privacyPolicy = JSON.parse(readFileSync(`src/content/${file}`, 'utf8')) as { organization: { email: string } }
  assert.equal(privacyPolicy.organization.email, STORE_HELP_FAQ_CONTACT_EMAIL, `${file} 的联系邮箱与支持页不一致`)
}
// 支持页里链到的隐私政策路径必须是免登录的公开路径
assert.equal(STORE_HELP_FAQ_POS_PRIVACY_PATH, '/privacy/pos')
assert.ok(publicPathSource.includes(`'${STORE_HELP_FAQ_POS_PRIVACY_PATH}'`))
// 中英文案齐全且条数一致；明确写出「不开放公开注册」，与 App Store 描述保持同一口径
assert.equal(STORE_HELP_FAQ_COPY.en.ipadPoints.length, STORE_HELP_FAQ_COPY.zh.ipadPoints.length)
assert.ok(STORE_HELP_FAQ_COPY.en.ipadPoints.length >= 1)
for (const language of languages) {
  const copy = STORE_HELP_FAQ_COPY[language]
  for (const text of [copy.ipadTitle, copy.ipadBody, copy.contactLabel, copy.contactHint, copy.privacyLink, ...copy.ipadPoints]) {
    assert.ok(text.trim().length > 0, `${language} 的 iPad 说明文案不能为空`)
  }
}
assert.match(STORE_HELP_FAQ_COPY.en.ipadBody, /no public sign-up/)
assert.match(STORE_HELP_FAQ_COPY.zh.ipadBody, /不开放公开注册/)
// 页面渲染：说明卡片里和页脚各有一个 mailto（搜索时卡片收起，页脚保证联系方式始终可见）
assert.ok(pageSource.includes('className="store-faq-card store-faq-ipad"'))
assert.equal(pageSource.split('mailto:${STORE_HELP_FAQ_CONTACT_EMAIL}').length - 1, 2)

console.log('store help FAQ tests passed')
