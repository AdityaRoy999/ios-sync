import Photos
import PhotosUI
import UIKit
import CryptoKit
import AVFoundation

struct Entry: Encodable {
  let id: String
  let name: String
  let time: Int
  let video: Bool
  let live: Bool
  let duration: Int
  let width: Int
  let height: Int
}

actor Library {
  private var assets = [String:PHAsset]()
  private var link: Connection?
  private let manager = PHCachingImageManager()
  private var offers = [Job.File]()

  func connect(_ qr: String) async throws -> Int {
    let c = try Connection(qr)
    guard await PHPhotoLibrary.requestAuthorization(for: .readWrite) == .authorized else { throw LinkError.access }
    link?.session.invalidateAndCancel()
    link = c
    return try await catalog(c)
  }
  func disconnect() async {
    guard let c = link else { return }
    link = nil
    assets.removeAll()
    offers.removeAll()
    _ = try? await c.post("bye")
    c.session.invalidateAndCancel()
  }
  func key(_ a: PHAsset) -> String {
    let input = a.localIdentifier + String(a.modificationDate?.timeIntervalSince1970 ?? 0)
    return SHA256.hash(data: Data(input.utf8)).prefix(16).map { String(format:"%02x",$0) }.joined()
  }
  func catalog(_ c: Connection) async throws -> Int {
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key:"creationDate", ascending:false)]
    options.predicate = NSPredicate(format:"mediaType == %d OR mediaType == %d",PHAssetMediaType.image.rawValue,PHAssetMediaType.video.rawValue)
    options.includeAllBurstAssets = true
    let results = PHAsset.fetchAssets(with: options)
    var next = [String:PHAsset]()
    var page = [Entry]()
    var index = 0
    for i in 0..<results.count {
      let a = results.object(at:i)
      let id = key(a)
      next[id] = a
      let name = PHAssetResource.assetResources(for:a).first(where:{$0.type == .photo || $0.type == .video})?.originalFilename ?? "Item \(i+1)"
      page.append(Entry(id:id,name:name,time:Int(a.creationDate?.timeIntervalSince1970 ?? 0),
        video:a.mediaType == .video,live:a.mediaSubtypes.contains(.photoLive),duration:Int(a.duration),
        width:a.pixelWidth,height:a.pixelHeight))
      if page.count == 400 {
        try await c.post("list",String(index),JSONEncoder().encode(page))
        page.removeAll(keepingCapacity:true)
        index += 1
      }
    }
    if !page.isEmpty || index == 0 { try await c.post("list",String(index),JSONEncoder().encode(page)) }
    guard link === c else { throw LinkError.transfer }
    assets = next
    try await c.post("ready")
    return next.count
  }
  func image(_ a: PHAsset, small: Bool) async throws -> Data {
    let options = PHImageRequestOptions()
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .fast
    options.isNetworkAccessAllowed = false
    let side: CGFloat = small ? 440 : 2400
    return try await withCheckedThrowingContinuation { continuation in
      manager.requestImage(for:a,targetSize:CGSize(width:side,height:side),contentMode:small ? .aspectFill : .aspectFit,options:options) { image,info in
        if info?[PHImageResultIsDegradedKey] as? Bool == true { return }
        if let bytes = image?.jpegData(compressionQuality:small ? 0.78 : 0.92) {
          continuation.resume(returning:bytes)
        } else { continuation.resume(throwing:LinkError.missing) }
      }
    }
  }
  func send(_ a: PHAsset, _ c: Connection) async throws {
    let resources = PHAssetResource.assetResources(for:a).filter {
      [.photo,.video,.pairedVideo,.alternatePhoto,.audio].contains($0.type)
    }
    guard !resources.isEmpty else { throw LinkError.missing }
    for r in resources {
      let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      defer { try? FileManager.default.removeItem(at:temp) }
      let options = PHAssetResourceRequestOptions()
      options.isNetworkAccessAllowed = false
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void,Error>) in
        PHAssetResourceManager.default().writeData(for:r,toFile:temp,options:options) { error in
          if let error { continuation.resume(throwing:error) }
          else { continuation.resume() }
        }
      }
      try await c.upload(temp,name:r.originalFilename,id:key(a))
    }
  }
  func selected(_ ids: [String]) async throws -> Int {
    guard let c = link else { throw LinkError.transfer }
    var sent = 0
    for id in ids {
      guard let a = PHAsset.fetchAssets(withLocalIdentifiers:[id],options:nil).firstObject else { continue }
      do { try await send(a,c); sent += 1 }
      catch { _ = try? await c.post("failed",key(a)) }
    }
    return sent
  }
  func movie(_ asset: PHAsset, _ id: String, _ c: Connection) async throws {
    let options = PHVideoRequestOptions()
    options.isNetworkAccessAllowed = false
    options.deliveryMode = .automatic
    let encoder: AVAssetExportSession = try await withCheckedThrowingContinuation { continuation in
      manager.requestExportSession(forVideo:asset,options:options,exportPreset:AVAssetExportPresetMediumQuality) { session,_ in
        if let session { continuation.resume(returning:session) }
        else { continuation.resume(throwing:LinkError.missing) }
      }
    }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
    defer { try? FileManager.default.removeItem(at:file) }
    encoder.outputURL = file
    encoder.outputFileType = .mp4
    encoder.shouldOptimizeForNetworkUse = true
    await encoder.export()
    guard encoder.status == .completed else { throw LinkError.missing }
    try await c.upload(file,name:id+".mp4",id:id,action:"movie")
  }
  func perform(_ job: Job, _ c: Connection) async {
    guard let id = job.id else { return }
    do {
      guard let a = assets[id] else { throw LinkError.missing }
      if job.op == "original" { try await send(a,c) }
      else if job.op == "movie" { try await movie(a,id,c) }
      else if job.op == "thumb" || job.op == "preview" {
        let data = try await image(a,small:job.op == "thumb")
        try await c.post(job.op,id,data)
      }
    } catch { _ = try? await c.post("failed",id) }
  }
  func poll() async throws -> String {
    guard let c = link else { throw LinkError.transfer }
    let data = try await c.post("poll")
    let jobs = try JSONDecoder().decode([Job].self,from:data)
    if let first = jobs.first {
      if first.op == "offer" {
        offers = first.files ?? []
        return "offer:\(offers.count)"
      }
      if first.op == "refresh" { return "count:\(try await catalog(c))" }
      await withTaskGroup(of:Void.self) { group in
        for job in jobs { group.addTask { await self.perform(job,c) } }
      }
      if first.op == "original" { return "processed" }
    }
    return ""
  }
  func accept(_ allowed: Bool) async throws -> Int {
    guard let c = link else { throw LinkError.transfer }
    let batch = offers
    offers.removeAll()
    var count = 0
    for item in batch {
      if !allowed { try await c.post("declined",item.id); continue }
      do {
        let ext = (item.name as NSString).pathExtension.lowercased()
        let video = ["mp4","mov","m4v","avi","3gp"].contains(ext)
        guard video || ["heic","heif","jpg","jpeg","png","tif","tiff","dng","webp","gif","avif","bmp"].contains(ext) else { throw LinkError.invalid }
        let (download,response) = try await c.session.download(from:c.endpoint("fetch",item.id))
        try c.check(response)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
        try FileManager.default.moveItem(at:download,to:file)
        defer { try? FileManager.default.removeItem(at:file) }
        try await PHPhotoLibrary.shared().performChanges {
          let opts = PHAssetResourceCreationOptions()
          opts.originalFilename = (item.name as NSString).lastPathComponent
          PHAssetCreationRequest.forAsset().addResource(with:video ? .video : .photo,fileURL:file,options:opts)
        }
        count += 1
        try await c.post("accepted",item.id)
      } catch { _ = try? await c.post("failed",item.id) }
    }
    return count
  }
}
