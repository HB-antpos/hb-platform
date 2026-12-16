Pod::Spec.new do |s|
  s.name           = 'HBIntercom'
  s.version        = '1.0.0'
  s.summary        = 'HB 门店对讲和通话的来电（iOS PushToTalk / CallKit）'
  s.description    = '接系统的 PushToTalk 框架：加入门店对讲频道、锁屏收听、按住说话；声音经群聊服务转发。'
  s.author         = 'HB'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # 锁着屏被来电叫醒时要在没有界面的情况下启动 JS（HBCallHeadless.swift），用得到这两个。
  s.dependency 'Expo'
  s.dependency 'EXUpdates'
  s.frameworks = 'PushToTalk', 'AVFoundation', 'AudioToolbox', 'CallKit', 'PushKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
