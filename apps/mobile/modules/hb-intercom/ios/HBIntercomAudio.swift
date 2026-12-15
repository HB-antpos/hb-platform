import AVFoundation

enum HBIntercomAudioError: Error {
  case formatUnavailable
  case microphoneUnavailable
}

private func makeAacFormat() -> AVAudioFormat? {
  var description = AudioStreamBasicDescription(
    mSampleRate: HBIntercomAdts.sampleRate,
    mFormatID: kAudioFormatMPEG4AAC,
    mFormatFlags: AudioFormatFlags(MPEG4ObjectID.AAC_LC.rawValue),
    mBytesPerPacket: 0,
    mFramesPerPacket: UInt32(HBIntercomAdts.framesPerPacket),
    mBytesPerFrame: 0,
    mChannelsPerFrame: 1,
    mBitsPerChannel: 0,
    mReserved: 0
  )
  return AVAudioFormat(streamDescription: &description)
}

private func makePcmFormat() -> AVAudioFormat? {
  AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: HBIntercomAdts.sampleRate, channels: 1, interleaved: false)
}

/// 把收到的 AAC 解出来直接放。只能在系统激活音频之后创建（PushToTalk 的规矩），否则引擎起不来。
final class HBIntercomPlayer {
  private let engine = AVAudioEngine()
  private let node = AVAudioPlayerNode()
  private let pcmFormat: AVAudioFormat
  private let aacFormat: AVAudioFormat
  private let converter: AVAudioConverter
  private var parser = HBIntercomAdts.Parser()
  private let lock = NSLock()
  private var scheduled = 0
  private var finished = false
  private var drained = false
  /// 收完并且放完时叫一次（在音频线程上，接的人自己切队列）。
  var onDrained: (() -> Void)?

  init() throws {
    guard let pcm = makePcmFormat(), let aac = makeAacFormat(), let converter = AVAudioConverter(from: aac, to: pcm)
    else { throw HBIntercomAudioError.formatUnavailable }
    pcmFormat = pcm
    aacFormat = aac
    self.converter = converter
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: pcm)
    try engine.start()
    node.play()
  }

  func feed(_ data: Data) {
    for frame in parser.push(data) { decode(frame) }
  }

  private func decode(_ frame: Data) {
    let input = AVAudioCompressedBuffer(format: aacFormat, packetCapacity: 1, maximumPacketSize: frame.count)
    frame.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress { input.data.copyMemory(from: base, byteCount: frame.count) }
    }
    input.byteLength = UInt32(frame.count)
    input.packetCount = 1
    input.packetDescriptions?.pointee = AudioStreamPacketDescription(
      mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(frame.count)
    )
    guard let output = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(HBIntercomAdts.framesPerPacket * 2))
    else { return }
    var supplied = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      // 一次只给一帧；再来要就说「暂时没有」，转换器会把已经解出来的交出来。
      if supplied {
        inputStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      inputStatus.pointee = .haveData
      return input
    }
    // 解码器开头有一小段延迟，头一两帧可能解不出声音，属于正常。
    guard status != .error, output.frameLength > 0 else { return }
    lock.lock()
    scheduled += 1
    lock.unlock()
    node.scheduleBuffer(output, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      self?.bufferPlayed()
    }
  }

  private func bufferPlayed() {
    lock.lock()
    scheduled -= 1
    let done = finished && scheduled == 0 && !drained
    if done { drained = true }
    lock.unlock()
    if done { onDrained?() }
  }

  /// 声音收完了：等已经排上的放完再通知。
  func finish() {
    lock.lock()
    finished = true
    let done = scheduled == 0 && !drained
    if done { drained = true }
    lock.unlock()
    if done { onDrained?() }
  }

  func stop() {
    node.stop()
    engine.stop()
  }
}

/// 录音并压成带 ADTS 头的 AAC，每攒够几帧交出去一段。同样只能在系统激活音频之后开始。
final class HBIntercomRecorder {
  private let engine = AVAudioEngine()
  private let onChunk: (Data) -> Void
  private let pcmFormat: AVAudioFormat
  private let encoder: AVAudioConverter
  private let aacFormat: AVAudioFormat
  private var resampler: AVAudioConverter?
  private var samples = [Float]()
  private var chunk = Data()
  private var framesInChunk = 0
  private var running = false
  // 麦克风的回调在音频线程上，stop 在引擎的队列上：两边都会动 samples / chunk，用锁隔开。
  private let lock = NSLock()

  init(onChunk: @escaping (Data) -> Void) throws {
    guard let pcm = makePcmFormat(), let aac = makeAacFormat(), let encoder = AVAudioConverter(from: pcm, to: aac)
    else { throw HBIntercomAudioError.formatUnavailable }
    // 24 kbps：人声够清楚，30 秒约 90 KB，离服务端一次 512 KB 的上限很远。
    encoder.bitRate = 24_000
    pcmFormat = pcm
    aacFormat = aac
    self.encoder = encoder
    self.onChunk = onChunk
  }

  func start() throws {
    let input = engine.inputNode
    let hardware = input.outputFormat(forBus: 0)
    // 音频还没激活、或没有麦克风权限时拿到的是 0 Hz，这时候装监听会直接崩。
    guard hardware.sampleRate > 0, hardware.channelCount > 0,
      let resampler = AVAudioConverter(from: hardware, to: pcmFormat)
    else { throw HBIntercomAudioError.microphoneUnavailable }
    self.resampler = resampler
    running = true
    input.installTap(onBus: 0, bufferSize: 4_096, format: hardware) { [weak self] buffer, _ in
      self?.consume(buffer)
    }
    try engine.start()
  }

  /// 停止并把最后不满一段的声音交出去。
  func stop() {
    lock.lock()
    defer { lock.unlock() }
    guard running else { return }
    running = false
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    if !chunk.isEmpty {
      onChunk(chunk)
      chunk = Data()
      framesInChunk = 0
    }
  }

  /// 麦克风给的是硬件采样率（一般 48 kHz）：先转成 16 kHz 单声道，再每 1024 个采样压一帧。
  private func consume(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    guard running, let resampler else { return }
    let ratio = pcmFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
    guard let converted = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: capacity) else { return }
    var supplied = false
    var error: NSError?
    let status = resampler.convert(to: converted, error: &error) { _, inputStatus in
      if supplied {
        inputStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard status != .error, converted.frameLength > 0, let channel = converted.floatChannelData?[0] else { return }
    samples.append(contentsOf: UnsafeBufferPointer(start: channel, count: Int(converted.frameLength)))
    while samples.count >= HBIntercomAdts.framesPerPacket {
      encode(Array(samples.prefix(HBIntercomAdts.framesPerPacket)))
      samples.removeFirst(HBIntercomAdts.framesPerPacket)
    }
  }

  private func encode(_ frame: [Float]) {
    guard let input = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: AVAudioFrameCount(frame.count)),
      let target = input.floatChannelData?[0]
    else { return }
    frame.withUnsafeBufferPointer { source in
      if let base = source.baseAddress { target.update(from: base, count: frame.count) }
    }
    input.frameLength = AVAudioFrameCount(frame.count)
    let output = AVAudioCompressedBuffer(
      format: aacFormat, packetCapacity: 1, maximumPacketSize: max(encoder.maximumOutputPacketSize, 768)
    )
    var supplied = false
    var error: NSError?
    let status = encoder.convert(to: output, error: &error) { _, inputStatus in
      if supplied {
        inputStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      inputStatus.pointee = .haveData
      return input
    }
    guard status != .error, output.packetCount > 0, output.byteLength > 0 else { return }
    let payload = Data(bytes: output.data, count: Int(output.byteLength))
    chunk.append(HBIntercomAdts.header(payloadSize: payload.count))
    chunk.append(payload)
    framesInChunk += 1
    if framesInChunk >= HBIntercomAdts.framesPerChunk {
      onChunk(chunk)
      chunk = Data()
      framesInChunk = 0
    }
  }
}
