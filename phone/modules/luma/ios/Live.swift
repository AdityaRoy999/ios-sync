import AVFoundation
import ReplayKit
import UIKit

// One outstanding frame and a short audio queue keep slow peers from accumulating latency.
final class Live: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
  private let camera = AVCaptureSession()
  private let engine = AVAudioEngine()
  private let queue = DispatchQueue(label:"Luma.camera")
  private let context = CIContext()
  private let frames = DispatchSemaphore(value:1)
  private let audio = DispatchSemaphore(value:4)
  private var last = 0.0
  private let c:Connection
  var failure:(@MainActor ()->Void)?
  private func transmit(_ op:String,_ id:String,_ bytes:Data) async {
    do { _=try await c.post(op,id,bytes) }
    catch { await MainActor.run { self.failure?() } }
  }
  private var observer:NSObjectProtocol?
  init(_ connection:Connection) {
    c=connection
    super.init()
    observer=NotificationCenter.default.addObserver(forName:UIApplication.didEnterBackgroundNotification,object:nil,queue:.main) { [weak self] _ in self?.stop() }
  }
  deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }
  func stop() {
    queue.async { [self] in
      if camera.isRunning { camera.stopRunning() }
    }
    if engine.isRunning {
      engine.stop()
      engine.inputNode.removeTap(onBus:0)
      try? AVAudioSession.sharedInstance().setActive(false)
    }
    if RPScreenRecorder.shared().isRecording {RPScreenRecorder.shared().stopCapture { _ in }}
    Task { [c] in _ = try? await c.post("live","stop") }
  }

  @MainActor func start(_ mode:String) async throws {
    if mode=="screen" {
      try await withCheckedThrowingContinuation { (cont:CheckedContinuation<Void,Error>) in
        RPScreenRecorder.shared().startCapture(handler:{ [weak self] sample,type,error in
          if type == .video, error == nil { self?.frame(sample) }
        },completionHandler:{ error in
          if let error {cont.resume(throwing:error)} else {cont.resume()}
        })
      }
    } else if mode=="camera" {
      guard await AVCaptureDevice.requestAccess(for:.video), let device=AVCaptureDevice.default(for:.video) else {throw LinkError.access}
      let input=try AVCaptureDeviceInput(device:device)
      camera.sessionPreset = .hd1280x720
      let output=AVCaptureVideoDataOutput()
      output.alwaysDiscardsLateVideoFrames=true
      output.setSampleBufferDelegate(self,queue:queue)
      guard camera.canAddInput(input) else {throw LinkError.invalid}
      camera.addInput(input)
      guard camera.canAddOutput(output) else {throw LinkError.invalid}
      camera.addOutput(output)
      output.connection(with:.video)?.videoOrientation = .portrait
      queue.async { [self] in camera.startRunning() }
    } else {
      guard await AVCaptureDevice.requestAccess(for:.audio) else {throw LinkError.access}
      let session=AVAudioSession.sharedInstance()
      try session.setCategory(.record,mode:.measurement)
      try session.setActive(true)
      let input=engine.inputNode
      let format=input.outputFormat(forBus:0)
      guard format.sampleRate>0,format.channelCount>0 else {throw LinkError.invalid}
      input.installTap(onBus:0,bufferSize:2048,format:format) { [weak self] buffer,_ in
        guard let self, let samples=buffer.floatChannelData, audio.wait(timeout:.now()) == .success else {return}
        let bytes=Data(bytes:samples[0],count:Int(buffer.frameLength)*4)
        let rate=Int(format.sampleRate)
        Task { [self] in
          defer {self.audio.signal()}
          await self.transmit("audio",String(rate),bytes)
        }
      }
      try engine.start()
    }
  }

  func captureOutput(_ output:AVCaptureOutput,didOutput sampleBuffer:CMSampleBuffer,from connection:AVCaptureConnection) {
    frame(sampleBuffer)
  }
  private func frame(_ sample:CMSampleBuffer) {
    guard frames.wait(timeout:.now()) == .success else {return}
    let t=ProcessInfo.processInfo.systemUptime
    guard t-last>0.05, let buffer=CMSampleBufferGetImageBuffer(sample) else {frames.signal();return}
    last=t
    let source=CIImage(cvPixelBuffer:buffer)
    let scale=min(1,1280/max(source.extent.width,source.extent.height))
    guard let bytes=context.jpegRepresentation(of:source.transformed(by:CGAffineTransform(scaleX:scale,y:scale)),colorSpace:CGColorSpaceCreateDeviceRGB(),options:[:]) else {frames.signal();return}
    Task { [self] in
      defer { frames.signal() }
      await transmit("frame","jpeg",bytes)
    }
  }
}
