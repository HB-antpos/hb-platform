import assert from 'node:assert/strict'
import { ImageLoadError, loadAnalysisImage } from './imagePixels'

// 取像素要用浏览器的画布，在真实浏览器里验证；这里守住失败时的行为：不存在和打不开分得清，连不上的不会一直等，失败了还能重试。

const url = 'https://hb-1250000000.cos.ap-shanghai.myqcloud.com/a.jpg'
let requests = 0
let respond: () => Promise<Response> = async () => new Response('x', { status: 404 })
globalThis.fetch = (() => {
  requests += 1
  return respond()
}) as typeof fetch
const reasonOf = (loading: Promise<unknown>) => loading.then(() => 'ok', (error: unknown) => (error instanceof ImageLoadError ? error.reason : String(error)))

assert.equal(await reasonOf(loadAnalysisImage(url, '1')), 'missing')
respond = async () => new Response('x', { status: 403 })
assert.equal(await reasonOf(loadAnalysisImage(url, '1')), 'failed')
assert.equal(requests, 4, '失败的不留在缓存里，下次重新取')

// 连不上：到时限按打不开处理
const realSetTimeout = globalThis.setTimeout
let expire: (() => void) | null = null
let waitMs = 0
globalThis.setTimeout = ((callback: () => void, ms: number) => {
  expire = callback
  waitMs = ms
  return 0
}) as unknown as typeof setTimeout
respond = () => new Promise(() => undefined)
const hanging = reasonOf(loadAnalysisImage(url, '1'))
globalThis.setTimeout = realSetTimeout
assert.equal(waitMs, 20_000)
expire!()
assert.equal(await hanging, 'failed')

console.log('imagePixels.test: ok')
