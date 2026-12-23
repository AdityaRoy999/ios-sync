import Foundation

extension Connection {
  private func retry<T>(_ work: () async throws -> T) async throws -> T {
    for attempt in 0...4 {
      do { return try await work() }
      catch {
        guard attempt < 4, !Task.isCancelled, error is URLError else { throw error }
        try await Task.sleep(nanoseconds: UInt64(1 << attempt) * 500_000_000)
      }
    }
    throw LinkError.transfer
  }

  private func waitForResume(_ token:String) async throws {
    while try await retry({try await post("flow",token)}) == Data("pause".utf8) {
      try await Task.sleep(nanoseconds:500_000_000)
    }
  }

  func bulk(_ file:URL, size:Int, name:String, id:String, action:String) async throws {
    let token = UUID().uuidString.replacingOccurrences(of:"-",with:"")
    let handle = try FileHandle(forReadingFrom:file)
    defer { try? handle.close() }
    let modified = try file.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate
    var offset=0
    while offset<size {
      try Task.checkCancellation()
      let data = try handle.read(upToCount:min(8388608,size-offset)) ?? Data()
      guard !data.isEmpty else { throw LinkError.transfer }
      var req = URLRequest(url:endpoint("part",token))
      req.httpMethod="POST"
      for (k,v) in ["X-Size":String(size),"X-Offset":String(offset),"X-Name":Data(name.utf8).base64EncodedString(),"X-Key":id,"X-Mode":action] {
        req.setValue(v,forHTTPHeaderField:k)
      }
      let request=req
      let reply = try await retry {
        let (body,response)=try await session.upload(for:request,from:data)
        try check(response)
        return body
      }
      offset+=data.count
      if reply == Data("pause".utf8) { try await waitForResume(token) }
    }
    guard try file.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate == modified else {throw LinkError.transfer}
    _ = try await retry {try await post("finish",token)}
  }

  func fetch(_ id:String) async throws -> URL {
    let (plan,response) = try await retry {try await session.data(from:endpoint("plan",id))}
    if (response as? HTTPURLResponse)?.statusCode==404 {
      let (url,r)=try await session.download(from:endpoint("fetch",id))
      try check(r)
      return url
    }
    try check(response)
    struct Plan:Decodable { let size:Int; let version:String }
    let info=try JSONDecoder().decode(Plan.self,from:plan)
    if info.size<16777216 {
      let (url,r)=try await session.download(from:endpoint("fetch",id))
      try check(r)
      return url
    }
    let url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    guard FileManager.default.createFile(atPath:url.path,contents:nil) else {throw LinkError.transfer}
    do {
      let output=try FileHandle(forWritingTo:url)
      defer {try? output.close()}
      var offset=0
      while offset<info.size {
        try Task.checkCancellation()
        var req=URLRequest(url:endpoint("piece",id))
        req.setValue(String(offset),forHTTPHeaderField:"X-Offset")
        req.setValue(info.version,forHTTPHeaderField:"X-Version")
        let request=req
        let (data,r)=try await retry {try await session.data(for:request)}
        try check(r)
        guard data.count==min(8388608,info.size-offset) else {throw LinkError.transfer}
        try output.write(contentsOf:data)
        offset+=data.count
        if (r as? HTTPURLResponse)?.value(forHTTPHeaderField:"X-Flow")=="pause" { try await waitForResume(id) }
      }
      try output.synchronize()
      return url
    } catch {try? FileManager.default.removeItem(at:url);throw error}
  }
}
