import assert from 'node:assert/strict'

import { getImageLastModified, isImageLastModifiedSettled, loadImageLastModified, resetImageLastModifiedForTest } from './imageLastModified'

// 图片修改时间的查询：分批、去重、近期不重复查；查不到时不影响显示。

const image = (name: string) => `https://hb-1300114625.cos.ap-shanghai.myqcloud.com/${name}.jpg`

async function main() {
  let clock = 0
  let calls: string[][] = []
  resetImageLastModifiedForTest({
    now: () => clock,
    fetcher: async (urls) => {
      calls.push(urls)
      return { versions: { [image('a')]: '100', [image('b')]: '200' }, missing: [image('gone')] }
    },
  })

  // 1) 同一批里重复的、空的、外链都不发；桶里没有的记成 null，查不了的保持未知
  assert.equal(isImageLastModifiedSettled(image('a')), false)
  await loadImageLastModified([image('a'), ` ${image('a')} `, null, undefined, '', 'https://example.com/x.jpg', image('gone'), image('denied')])
  assert.deepEqual(calls, [[image('a'), image('gone'), image('denied')]])
  assert.equal(getImageLastModified(image('a')), '100')
  assert.equal(getImageLastModified(image('gone')), null)
  assert.equal(getImageLastModified(image('denied')), undefined)
  assert.equal(isImageLastModifiedSettled(image('denied')), true)
  assert.equal(isImageLastModifiedSettled('https://example.com/x.jpg'), true, '外链不用等')

  // 2) 10 分钟内不重复查，没查成的除外；过了再查；force 立刻查
  calls = []
  await loadImageLastModified([image('a'), image('gone'), image('denied')])
  assert.deepEqual(calls, [[image('denied')]], '没说有、也没说没有的下次还要查')
  calls = []
  await loadImageLastModified([image('a')], true)
  assert.equal(calls.length, 1)
  clock += 10 * 60 * 1000
  await loadImageLastModified([image('a')])
  assert.equal(calls.length, 2)

  // 3) 正在查的不再发第二次，但要等到它回来
  calls = []
  clock += 10 * 60 * 1000
  await Promise.all([loadImageLastModified([image('b')]), loadImageLastModified([image('b')])])
  assert.equal(calls.length, 1)
  assert.equal(getImageLastModified(image('b')), '200')

  // 4) 一次最多 200 张，多的分批，一批回来再发下一批；中间有一批失败不影响后面的
  let running = 0
  let peak = 0
  calls = []
  resetImageLastModifiedForTest({
    now: () => clock,
    fetcher: async (urls) => {
      calls.push(urls)
      running += 1
      peak = Math.max(peak, running)
      await new Promise<void>((resolve) => setImmediate(resolve))
      running -= 1
      if (calls.length === 2) throw new Error('offline')
      return { versions: Object.fromEntries(urls.map((url) => [url, '100'])), missing: [] }
    },
  })
  await loadImageLastModified(Array.from({ length: 450 }, (_, index) => image(`n${index}`)))
  assert.deepEqual(calls.map((batch) => batch.length), [200, 200, 50])
  assert.equal(peak, 1, '不能同时发')
  assert.deepEqual([getImageLastModified(image('n0')), getImageLastModified(image('n200')), getImageLastModified(image('n449'))], ['100', undefined, '100'])

  // 5) 接口失败：不抛错、不当成换过，下次还会再查
  let failing = true
  resetImageLastModifiedForTest({
    now: () => clock,
    fetcher: async (urls) => {
      if (failing) throw new Error('offline')
      return { versions: { [urls[0]]: '300' }, missing: [] }
    },
  })
  await loadImageLastModified([image('c')])
  assert.equal(getImageLastModified(image('c')), undefined)
  assert.equal(isImageLastModifiedSettled(image('c')), true, '查询失败也要让界面往下走')
  failing = false
  await loadImageLastModified([image('c')])
  assert.equal(getImageLastModified(image('c')), '300')

  // 6) 现查撞上正在进行的普通查询：另发一次，而且普通查询晚回来也不能把旧时间盖回去
  const replies: { fresh: boolean | undefined; reply: (version: string) => void }[] = []
  resetImageLastModifiedForTest({
    now: () => clock,
    fetcher: (urls, fresh) => new Promise((resolve) => replies.push({ fresh, reply: (version) => resolve({ versions: { [urls[0]]: version }, missing: [] }) })),
  })
  const cached = loadImageLastModified([image('d')])
  const fresh = loadImageLastModified([image('d')], true)
  const joined = loadImageLastModified([image('d')], true)
  assert.deepEqual(replies.map((item) => item.fresh), [false, true], '普通查询一次、现查一次，第二次现查跟着等')
  replies[1].reply('new')
  await Promise.all([fresh, joined])
  assert.equal(getImageLastModified(image('d')), 'new')
  replies[0].reply('old')
  await cached
  assert.equal(getImageLastModified(image('d')), 'new')

  resetImageLastModifiedForTest()
  console.log('ok imageLastModified')
}

await main()
