import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import PageContainer from '../../../components/PageContainer'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import { getActiveStores, type StoreOption } from '../../../services/storeService'
import en from '../../System/FaceMatch/messages.en.json'
import zh from '../../System/FaceMatch/messages.zh.json'
import TrafficTab from '../../System/FaceMatch/TrafficTab'

// 客流统计页签沿用人脸比对页的文案（faceMatch.traffic.* 等），随本页代码块懒注册，不进首屏 i18n 包。
registerPageMessages({ zh, en })

/**
 * 分店客流统计（StoreTraffic.View，菜单「分店客流统计」）：2026-11-30 从人脸比对页拆出的独立页面，
 * 内容复用原客流统计页签——只有进店人次、员工、估算访客等计数，没有任何照片或生物识别信息；
 * 门店范围由后端 GET /face-match/traffic 按登录人所属分店裁剪，本页不另做判断。
 */
export default function StoreTrafficPage() {
  const { t } = useTranslation()
  // 分店下拉只取一次；失败（例如账号没有分店查看权限）降级成手填分店编码，与人脸比对页一致。
  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([])
  const [storeOptionsFailed, setStoreOptionsFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    getActiveStores()
      .then((options) => {
        if (!cancelled) setStoreOptions(options)
      })
      .catch(() => {
        if (!cancelled) setStoreOptionsFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <PageContainer compact title={t('menu.storeTraffic')}>
      <TrafficTab context={{ storeOptions, storeOptionsFailed }} />
    </PageContainer>
  )
}
