import {
  getLatestMobileAppBuild,
  getMobileAppOtaUpdates,
  normalizeMobileAppBuild,
  normalizeMobileAppOtaUpdate,
} from './mobileAppBuildService'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

const build = normalizeMobileAppBuild({
  id: 'build-id',
  easBuildId: 'eas-build-id',
  artifactUrl: 'https://cos.example/hb.apk',
  originalArtifactUrl: 'https://expo.dev/artifacts/hb.apk',
  cosArtifactUrl: 'https://cos.example/hb.apk',
  cosObjectKey: 'mobile-app-builds/android/eas-build-id.apk',
  cosMirroredAt: '2026-06-23T01:02:03Z',
  cosMirrorError: 'mirror failed',
  cosMirrorStatus: 'failed',
  cosMirrorAttempts: '2',
  cosMirrorLastAttemptAtUtc: '2026-06-23T01:01:00Z',
})

assertEqual(build.artifactUrl, 'https://cos.example/hb.apk', '下载/复制应继续使用后端 artifactUrl')
assertEqual(build.originalArtifactUrl, 'https://expo.dev/artifacts/hb.apk', 'normalizer 应保留原始 artifactUrl')
assertEqual(build.cosArtifactUrl, 'https://cos.example/hb.apk', 'normalizer 应保留 COS 镜像 URL')
assertEqual(build.cosObjectKey, 'mobile-app-builds/android/eas-build-id.apk', 'normalizer 应保留 COS object key')
assertEqual(build.cosMirroredAt, '2026-06-23T01:02:03Z', 'normalizer 应保留 COS 镜像时间')
assertEqual(build.cosMirrorError, 'mirror failed', 'normalizer 应保留 COS 镜像错误')
assertEqual(build.cosMirrorStatus, 'failed', 'normalizer 应保留 COS 镜像状态')
assertEqual(build.cosMirrorAttempts, 2, 'normalizer 应保留 COS 镜像尝试次数')
assertEqual(build.cosMirrorLastAttemptAtUtc, '2026-06-23T01:01:00Z', 'normalizer 应保留 COS 上次尝试时间')

const iosLegacyOta = normalizeMobileAppOtaUpdate({
  id: 'ios-bootstrap-id',
  platform: 'ios',
  updateId: '019f36f8-5697-7228-95e0-ff5c0a17eee7',
  androidUpdateId: null,
})
assertEqual(
  iosLegacyOta.updateId,
  '019f36f8-5697-7228-95e0-ff5c0a17eee7',
  'legacy OTA normalizer 应保留 iOS 通用 Update ID',
)

const requestedUrls: string[] = []
const requestedSignals: AbortSignal[] = []
globalThis.fetch = (async (input, init) => {
  requestedUrls.push(String(input))
  const signal = input instanceof Request ? input.signal : init?.signal
  if (signal) {
    requestedSignals.push(signal)
  }
  return new Response(JSON.stringify({ success: true, data: null }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}) as typeof fetch

assertEqual(
  await getLatestMobileAppBuild('production', 'unknown-app'),
  null,
  '显式非法 AppKey 应返回空结果',
)
assertEqual(
  await getLatestMobileAppBuild('production', '   '),
  null,
  '显式空白 AppKey 应返回空结果',
)
assertEqual(requestedUrls.length, 0, '非法 AppKey 不应被改写为 mobile 后发出请求')

await getLatestMobileAppBuild()
assertEqual(requestedUrls.length, 1, '未提供 AppKey 时应继续请求默认 mobile')
assertEqual(
  new URL(requestedUrls[0], 'https://admin.example').searchParams.get('appKey'),
  'mobile',
  '未提供 AppKey 时应继续携带默认 mobile',
)

await getLatestMobileAppBuild('production', ' POS-HANDHELD ')
assertEqual(requestedUrls.length, 2, '受控 AppKey 应正常发出请求')
assertEqual(
  new URL(requestedUrls[1], 'https://admin.example').searchParams.get('appKey'),
  'pos-handheld',
  '受控 AppKey 应规范化后请求对应应用',
)

await getLatestMobileAppBuild('production', ' POS-IPAD ')
assertEqual(requestedUrls.length, 3, '安卓 Pad（pos-ipad）AppKey 应正常发出请求')
assertEqual(
  new URL(requestedUrls[2], 'https://admin.example').searchParams.get('appKey'),
  'pos-ipad',
  '安卓 Pad AppKey 应规范化后请求 pos-ipad 分区，不能回落 mobile',
)

const otaController = new AbortController()
await getMobileAppOtaUpdates(
  { appKey: 'mobile', channel: 'production', page: 1, pageSize: 5 },
  otaController.signal,
)
assertEqual(requestedSignals.length > 0, true, 'legacy OTA 历史请求必须向 transport 传播取消信号')
otaController.abort()
assertEqual(
  requestedSignals[requestedSignals.length - 1]?.aborted,
  true,
  '调用方取消后 transport 信号必须同步终止',
)

console.log('mobileAppBuildService.test.ts: ok')
