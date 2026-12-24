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
  private var thumbnails: Task<Void, Never>?
  private var albums: Task<Void, Never>?
  private var assets = [String:PHAsset]()
  private var link: Connection?
  private let manager = PHCachingImageManager()
  private var offers = [Job.File]()

  private var filesOnly = false
  private let share = DocumentShare()
  private var selections = [String: TransferItem]()
  func stage(_ batch: [TransferItem]) -> [[String:String]] {
    guard link != nil else { return [] }
    return batch.map { item in
      let id = DocumentShare.token()
      selections[id] = item
      return ["id":id, "name":item.name, "kind":item.kind]
    }
  }
  func discard(_ id: String) { selections[id] = nil }
  func sendItem(_ id: String) async throws {
    guard let c = link, let item = selections[id] else { throw LinkError.missing }
    do {
      try await item.send(id, c)
      selections[id] = nil
    } catch {
      _ = try? await c.post("fileError",id)
      throw error
    }
  }
  func connect(_ qr: String, files: Bool, quick: Bool) async throws -> Int {
    let c = try Connection(qr)
    if !files {
      guard await PHPhotoLibrary.requestAuthorization(for: .readWrite) == .authorized else { throw LinkError.access }
    }
    SessionTicket.clear()
    await share.clear()
    filesOnly = files
    link?.session.invalidateAndCancel()
    link = c
    await TransferTime.shared.start()
    thumbnails?.cancel()
    if files {
      try await c.post("filesReady",quick ? "quick" : "only")
      return 0
    }
    thumbnails = Task { await self.loadTiles(c) }
    let count = try await catalog(c)
    _ = try? await c.post("filesReady","both")
    return count
  }
  func syncAll() async throws -> [String] {
    guard let c = link, !filesOnly else {throw LinkError.pairing}
    var missed = [String]()
    do { try SessionTicket.enable(c) } catch { missed.append("Clipboard shortcuts") }
    do {
      try await share.openLocal()
      try await share.list("root",c)
    } catch {
      await share.clear()
      missed.append("Files")
    }
    for name in ["contacts","calendar"] {
      guard link === c else {throw LinkError.transfer}
      do { try await Tools.personal("Export "+name,c) }
      catch { missed.append(name.capitalized) }
    }
    return missed
  }
  func photosEnabled() -> Bool {link != nil && !filesOnly}
  func connection() -> Connection? {link}
  func backup(_ c:Connection) async throws -> String {
    guard link === c, !filesOnly else {return "Pair in Photos mode first"}
    let data=try await c.post("manifest","photos")
    let known=Set(try JSONDecoder().decode([String].self,from:data))
    var saved=0, skipped=0
    for (id,asset) in assets where !known.contains(id) {
      try Task.checkCancellation()
      guard link === c else {throw LinkError.transfer}
      do {
        try await send(asset,c)
        _=try await c.post("mark",id)
        saved+=1
      } catch {
        if error is URLError {throw error}
        skipped+=1
      }
    }
    return "\(saved) backed up · \(skipped) failed"
  }
  func disconnect() async {
    guard let c = link else { return }
    SessionTicket.clear()
    if let url = try? SessionTicket.broadcastURL() { try? FileManager.default.removeItem(at:url) }
    selections.removeAll()
    link = nil
    await share.clear()
    thumbnails?.cancel()
    albums?.cancel()
    await TransferTime.shared.stop()
    assets.removeAll()
    offers.removeAll()
    _ = try? await c.post("bye")
    c.session.invalidateAndCancel()
  }
  private static let hex = Array("0123456789abcdef".utf8)
  func key(_ a: PHAsset) -> String {
    let input = a.localIdentifier + String(a.modificationDate?.timeIntervalSince1970 ?? 0)
    var bytes = [UInt8]()
    bytes.reserveCapacity(32)
    for byte in SHA256.hash(data: Data(input.utf8)).prefix(16) {
      bytes.append(Self.hex[Int(byte >> 4)])
      bytes.append(Self.hex[Int(byte & 15)])
    }
    return String(decoding: bytes, as: UTF8.self)
  }
  func catalog(_ c: Connection) async throws -> Int {
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key:"creationDate", ascending:false)]
    options.predicate = NSPredicate(format:"mediaType == %d OR mediaType == %d",PHAssetMediaType.image.rawValue,PHAssetMediaType.video.rawValue)
    options.includeAllBurstAssets = true
    let results = PHAsset.fetchAssets(with: options)
    albums?.cancel()
    assets.removeAll(keepingCapacity:true)
    var ids = [String:String]()
    var page = [Entry]()
    // One in-flight page overlaps enumeration with Wi-Fi without reordering pages.
    var upload: Task<Void, Error>?
    defer { upload?.cancel() }
    var index = 0
    ids.reserveCapacity(results.count)
    assets.reserveCapacity(results.count)
    page.reserveCapacity(400)
    let encoder = JSONEncoder()
    for i in 0..<results.count {
      if i % 32 == 0 {
        await Task.yield()
        guard link === c else { throw LinkError.transfer }
      }
      let a = results.object(at:i)
      let id = key(a)
      assets[id] = a
      ids[a.localIdentifier] = id
      let name = PHAssetResource.assetResources(for:a).first(where:{$0.type == .photo || $0.type == .video})?.originalFilename ?? "Item \(i+1)"
      page.append(Entry(id:id,name:name,time:Int(a.creationDate?.timeIntervalSince1970 ?? 0),
        video:a.mediaType == .video,live:a.mediaSubtypes.contains(.photoLive),duration:Int(a.duration),
        width:a.pixelWidth,height:a.pixelHeight))
      if page.count == (index == 0 ? 60 : 400) {
        let payload = try encoder.encode(page)
        try await upload?.value
        guard link === c else { throw LinkError.transfer }
        let number = String(index)
        upload = Task {
          try Task.checkCancellation()
          _ = try await c.post("list",number,payload)
        }
        page.removeAll(keepingCapacity:true)
        index += 1
      }
    }
    try await upload?.value
    guard link === c else { throw LinkError.transfer }
    if !page.isEmpty || index == 0 { try await c.post("list",String(index),encoder.encode(page)) }
    guard link === c else { throw LinkError.transfer }
    try await c.post("ready","master")
    albums = Task.detached(priority:.utility) { [ids] in
      try? await Library.sendAlbums(c, ids)
    }
    return ids.count
  }

  // Only transmit members already present in the authorized catalog.
  private struct Album: Encodable {
    let key: String
    let name: String
    let ids: [String]
  }
  private static func sendAlbums(_ c: Connection, _ ids: [String:String]) async throws {
    let options = PHFetchOptions()
    options.includeAllBurstAssets = true
    for type in [PHAssetCollectionType.album, .smartAlbum] {
      let collections = PHAssetCollection.fetchAssetCollections(with:type, subtype:.any, options:nil)
      for i in 0..<collections.count {
        try Task.checkCancellation()
        let album = collections.object(at:i)
        guard let name = album.localizedTitle, album.assetCollectionSubtype != .smartAlbumAllHidden else { continue }
        let key = String(type.rawValue) + "-" + String(i)
        let members = PHAsset.fetchAssets(in:album, options:options)
        var batch = [String]()
        for j in 0..<members.count {
          if let id = ids[members.object(at:j).localIdentifier] { batch.append(id) }
          if batch.count == 2000 {
            try Task.checkCancellation()
            try await c.post("album","0",JSONEncoder().encode(Album(key:key,name:name,ids:batch)))
            batch.removeAll(keepingCapacity:true)
            await Task.yield()
          }
        }
        if !batch.isEmpty || members.count == 0 {
          try Task.checkCancellation()
          try await c.post("album","0",JSONEncoder().encode(Album(key:key,name:name,ids:batch)))
        }
      }
    }
    try await c.post("albumsDone")
  }

  // Keep the interactive poll free for individual previews and originals.
  private func loadTiles(_ c: Connection) async {
    // Refill after three completions instead of waiting for the slowest video.
    // Older Windows builds may still reply with six jobs. Never run more than six.
    await withTaskGroup(of: Void.self) { group in
      var running = 0
      let decoder = JSONDecoder()
      while link === c && !Task.isCancelled {
        do {
          while running > 3 { _ = await group.next(); running -= 1 }
          guard link === c, !Task.isCancelled else { break }
          let data = try await c.post("tiles", running == 0 ? "6" : "3")
          let jobs = try decoder.decode([Job].self,from:data)
          for job in jobs where job.op == "thumb" {
            if running == 6 { _ = await group.next(); running -= 1 }
            guard link === c, !Task.isCancelled else { break }
            group.addTask { await self.perform(job,c) }
            running += 1
          }
        } catch {
          if case LinkError.invalid = error { break }
          try? await Task.sleep(nanoseconds:500_000_000)
        }
      }
      group.cancelAll()
    }
  }
  func image(_ a: PHAsset, small: Bool) async throws -> Data {
    let options = PHImageRequestOptions()
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .fast
    options.isNetworkAccessAllowed = false
    let side: CGFloat = small ? 336 : 2048
    return try await withCheckedThrowingContinuation { continuation in
      manager.requestImage(for:a,targetSize:CGSize(width:side,height:side),contentMode:.aspectFit,options:options) { image,info in
        if info?[PHImageResultIsDegradedKey] as? Bool == true { return }
        if let bytes = image?.jpegData(compressionQuality:small ? 0.72 : 0.9) {
          continuation.resume(returning:bytes)
        } else { continuation.resume(throwing:LinkError.missing) }
      }
    }
  }
  func send(_ a: PHAsset, _ c: Connection, viewer: Bool = false) async throws {
    let resources = PHAssetResource.assetResources(for:a).filter {
      // The viewer needs the primary camera resource, not Live Photo sidecars.
      if viewer { return $0.type == (a.mediaType == .video ? .video : .photo) }
      return [.photo,.video,.pairedVideo,.alternatePhoto,.audio].contains($0.type)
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
      try await c.upload(temp,name:r.originalFilename,id:key(a),action:viewer ? "master" : "original")
      if viewer { return }
    }
  }
  func selected(_ ids: [String]) async throws -> Int {
    guard let c = link else { throw LinkError.transfer }
    let selected = PHAsset.fetchAssets(withLocalIdentifiers:ids, options:nil)
    var sent = 0
    // Overlap PhotoKit extraction with upload, with at most two temporary originals.
    await withTaskGroup(of: Bool.self) { group in
      for i in 0..<selected.count {
        if i >= 2, await group.next() == true { sent += 1 }
        guard link === c else { group.cancelAll(); break }
        let asset = selected.object(at:i)
        group.addTask {
          do { try await self.send(asset,c); return true }
          catch {
            let id = await self.key(asset)
            _ = try? await c.post("failed",id)
            return false
          }
        }
      }
      for await success in group where success { sent += 1 }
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
      else if job.op == "master" { try await send(a,c,viewer:true) }
      else if job.op == "movie" { try await movie(a,id,c) }
      else if job.op == "thumb" || job.op == "preview" {
        let data = try await image(a,small:job.op == "thumb")
        try await c.post(job.op,id,data)
      }
    } catch { _ = try? await c.post("failed",id,Data(job.op.utf8)) }
  }
  func documents(_ urls:[URL], folder:Bool) async throws -> Int {
    guard let c = link else { throw LinkError.transfer }
    if folder {
      await share.clear()
      if let url=urls.first { try await share.open(url) }
      try await share.list("root",c)
      return urls.count
    }
    return await DocumentShare.upload(urls,c)
  }
  func receiveDocuments(_ allow:Bool) async throws -> Int {
    guard let c = link else { throw LinkError.transfer }
    let batch=offers
    offers.removeAll()
    return await DocumentShare.download(batch,allow,c)
  }
  func poll() async throws -> String {
    guard let c = link else { throw LinkError.transfer }
    let data: Data
    do { data = try await c.post("poll","1") }
    catch let error as URLError where [.networkConnectionLost,.timedOut,.notConnectedToInternet].contains(error.code) {
      // iOS may discard the idle socket during suspension.
      try await Task.sleep(nanoseconds:500_000_000)
      guard link === c else {throw LinkError.transfer}
      data = try await c.post("poll","1")
    }
    let jobs = try JSONDecoder().decode([Job].self,from:data)
    if let first = jobs.first {
      if first.op == "browse" || first.op == "getFile" {
        guard let id = first.id else { return "" }
        do {
          if first.op == "browse" { try await share.list(id,c) }
          else { try await share.send(id,c) }
        } catch { _ = try? await c.post("fileError",id) }
        return ""
      }
      if first.op == "fileOffer" {
        offers = first.files ?? []
        return "files:" + offers.map { $0.name }.joined(separator:"\n")
      }
      if filesOnly { return "" }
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
    if !allowed {
      for item in batch { try await c.post("declined",item.id) }
      return 0
    }
    // Overlap a second download with Photos import while bounding temporary files.
    return await DocumentShare.parallel(batch,limit:2) { item in
      do {
        let ext = (item.name as NSString).pathExtension.lowercased()
        let video = ["mp4","mov","m4v","avi","3gp"].contains(ext)
        guard video || ["heic","heif","jpg","jpeg","png","tif","tiff","dng","webp","gif","avif","bmp"].contains(ext) else { throw LinkError.invalid }
        let download=try await c.fetch(item.id)
        defer {try? FileManager.default.removeItem(at:download)}
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
        try FileManager.default.moveItem(at:download,to:file)
        defer { try? FileManager.default.removeItem(at:file) }
        // Only hand off the app-owned download, never a user-selected source.
        func importMedia(move: Bool) async throws {
          try await PHPhotoLibrary.shared().performChanges {
            let opts = PHAssetResourceCreationOptions()
            opts.shouldMoveFile = move
            opts.originalFilename = (item.name as NSString).lastPathComponent
            PHAssetCreationRequest.forAsset().addResource(with:video ? .video : .photo,fileURL:file,options:opts)
          }
        }
        do { try await importMedia(move:true) }
        catch {
          guard !Task.isCancelled, FileManager.default.fileExists(atPath:file.path) else { throw error }
          try await importMedia(move:false)
        }
        // A lost acknowledgement must not trigger another import.
        _ = try? await c.post("accepted",item.id)
        return true
      } catch {
        _ = try? await c.post("failed",item.id)
        return false
      }
    }
  }
}

// An active link gets only the finite grace period granted by UIKit.
@MainActor
private final class TransferTime: NSObject {
  static let shared = TransferTime()
  private var token = UIBackgroundTaskIdentifier.invalid

  func start() {
    stop()
    let center = NotificationCenter.default
    center.addObserver(self, selector:#selector(extend), name:UIApplication.didEnterBackgroundNotification, object:nil)
    center.addObserver(self, selector:#selector(finish), name:UIApplication.willEnterForegroundNotification, object:nil)
    if UIApplication.shared.applicationState == .background { extend() }
  }
  func stop() {
    NotificationCenter.default.removeObserver(self)
    finish()
  }
  @objc private func extend() {
    guard token == .invalid else { return }
    token = UIApplication.shared.beginBackgroundTask(withName:"Luma sync") { [weak self] in
      Task { @MainActor in self?.finish() }
    }
  }
  @objc private func finish() {
    guard token != .invalid else { return }
    UIApplication.shared.endBackgroundTask(token)
    token = .invalid
  }
}
