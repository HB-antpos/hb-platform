Pod::Spec.new do |s|
  s.name           = 'HBIntercom'
  s.version        = '1.0.0'
  s.summary        = 'HB 门店对讲（iOS PushToTalk）'
  s.description    = '接系统的 PushToTalk 框架：加入门店对讲频道、锁屏收听、按住说话；声音经群聊服务转发。'
  s.author         = 'HB'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'PushToTalk', 'AVFoundation', 'AudioToolbox'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
