import ReplayKit
import CoreImage

final class SampleHandler: RPBroadcastSampleHandler {
  private let context = CIContext(options:[.cacheIntermediates:false])
  private let capacity = DispatchSemaphore(value:1)
  private var link: Connection?
  private var last = -Double.infinity
  private var paused = false

  override func broadcastStarted(withSetupInfo setupInfo: [String:NSObject]?) {
    do {
      let c = try SessionTicket.takeBroadcast()
      link = c
      Task { _ = try? await c.post("workspace","video") }
    } catch {
      finishBroadcastWithError(NSError(domain:"Luma",code:1,userInfo:[NSLocalizedDescriptionKey:"Pair with Windows and start Broadcast screen in Luma Tools within one minute."]))
    }
  }
  override func broadcastPaused() {
    paused = true
    if let c = link { Task { _ = try? await c.post("live","stop") } }
  }
  override func broadcastResumed() {
    paused = false
    if let c = link { Task { _ = try? await c.post("workspace","video") } }
  }
  override func broadcastFinished() {
    guard let c = link else { return }
    link = nil
    let done = DispatchSemaphore(value:0)
    Task {
      _ = try? await c.post("live","stop")
      done.signal()
    }
    _ = done.wait(timeout:.now()+0.6)
    c.session.invalidateAndCancel()
  }
  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
    guard sampleBufferType == .video, !paused, let c = link,
      let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let now = ProcessInfo.processInfo.systemUptime
    guard now-last >= 0.05, capacity.wait(timeout:.now()) == .success else { return }
    last = now
    let bytes: Data? = autoreleasepool {
      let orientation = CMGetAttachment(sampleBuffer,key:RPVideoSampleOrientationKey as CFString,attachmentModeOut:nil) as? NSNumber
      let frame = CIImage(cvPixelBuffer:buffer).oriented(forExifOrientation:orientation?.int32Value ?? 1)
      let scale = min(1,1120/max(frame.extent.width,frame.extent.height))
      return context.jpegRepresentation(of:frame.transformed(by:CGAffineTransform(scaleX:scale,y:scale)),
        colorSpace:CGColorSpaceCreateDeviceRGB(),options:[:])
    }
    guard let bytes else { capacity.signal(); return }
    Task {
      defer { capacity.signal() }
      do { try await c.post("frame","jpeg",bytes) }
      catch { if (error as? URLError)?.code != .cancelled { finishBroadcastWithError(LinkError.transfer) } }
    }
  }
}
