import Foundation

// URLs never cross the wire. Only short-lived handles for the current directory
// are valid, and the security scope closes on disconnect or Stop sharing.
actor DocumentShare {
  struct Entry: Encodable {
    let id: String
    let name: String
    let folder: Bool
    let size: Int
  }
  struct Listing: Encodable {
    let name: String
    let parent: Bool
    let items: [Entry]
  }
  private var root: URL?
  private var current: URL?
  private var handles = [String:URL]()
  func clear() {
    if scoped { root?.stopAccessingSecurityScopedResource() }
    scoped=false
    root=nil
    current=nil
    handles.removeAll()
  }
  private var scoped = false
  func openLocal() throws {
    clear()
    root = try FileManager.default.url(for:.documentDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
    current = root
  }
  func open(_ url: URL) throws {
    guard url.startAccessingSecurityScopedResource() else { throw LinkError.invalid }
    scoped=true
    root=url
    current=url
  }
  private func inside(_ url:URL)->Bool {
    guard let root else { return false }
    return url.resolvingSymlinksInPath().standardizedFileURL.pathComponents.starts(with:root.resolvingSymlinksInPath().standardizedFileURL.pathComponents)
  }
  func list(_ handle:String,_ c:Connection) async throws {
    guard let root,let current else {
      try await c.post("directory","0",JSONEncoder().encode(Listing(name:"",parent:false,items:[])))
      return
    }
    let dir:URL
    switch handle {
    case "root": dir=root
    case "refresh": dir=current
    case "up": dir=current.deletingLastPathComponent()
    default:
      guard let url=handles[handle] else {throw LinkError.invalid}
      dir=url
    }
    guard inside(dir) else { throw LinkError.invalid }
    let keys:Set<URLResourceKey>=[.isDirectoryKey,.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey]
    let urls=try FileManager.default.contentsOfDirectory(at:dir,includingPropertiesForKeys:Array(keys),options:[.skipsHiddenFiles])
    var lookup=[String:URL]()
    var entries=[Entry]()
    for url in urls {
      guard let values=try? url.resourceValues(forKeys:keys), values.isSymbolicLink != true,
        values.isDirectory == true || values.isRegularFile == true else { continue }
      let id=Self.token()
      lookup[id]=url
      entries.append(Entry(id:id,name:url.lastPathComponent,folder:values.isDirectory == true,size:values.fileSize ?? 0))
    }
    let listing=Listing(name:dir.lastPathComponent,parent:dir.standardizedFileURL.path != root.standardizedFileURL.path,items:entries)
    self.current=dir
    handles=lookup
    try await c.post("directory","0",JSONEncoder().encode(listing))
  }
  static func token()->String { UUID().uuidString.replacingOccurrences(of:"-",with:"") }
  func send(_ id:String,_ c:Connection) async throws {
    guard let url=handles[id], inside(url) else { throw LinkError.invalid }
    try await Self.sendOne(url,id,c)
  }
  static func sendOne(_ url:URL,_ id:String,_ c:Connection) async throws {
    let values=try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
    guard values.isRegularFile==true, values.isSymbolicLink != true else {throw LinkError.invalid}
    try await c.upload(url,name:url.lastPathComponent,id:id,action:"document")
  }

  // Keep at most three file-backed transfers in flight, regardless of batch size.
  static func parallel<T: Sendable>(_ items:[T], limit:Int = 3, _ run:@escaping @Sendable (T) async -> Bool) async -> Int {
    await withTaskGroup(of:Bool.self) { group in
      var count=0
      for (i,item) in items.enumerated() {
        if i >= limit, await group.next() == true { count+=1 }
        group.addTask { await run(item) }
      }
      for await success in group { if success { count+=1 } }
      return count
    }
  }
  static func upload(_ urls:[URL],_ c:Connection) async -> Int {
    await parallel(urls) { url in
      let scope=url.startAccessingSecurityScopedResource()
      defer { if scope {url.stopAccessingSecurityScopedResource()} }
      let id=token()
      do { try await sendOne(url,id,c); return true }
      catch { _=try? await c.post("fileError",id); return false }
    }
  }
  static func download(_ batch:[Job.File],_ allowed:Bool,_ c:Connection) async -> Int {
    await parallel(batch) { item in
      if !allowed { _=try? await c.post("declined",item.id); return false }
      do {
        let name=item.name
        guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
          item.id.allSatisfy({$0.isHexDigit}) else {throw LinkError.invalid}
        let fm=FileManager.default
        let dir=try fm.url(for:.documentDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
        let tmp=try await c.fetch(item.id)
        defer {try? FileManager.default.removeItem(at:tmp)}
        let ext=(name as NSString).pathExtension
        let base=(name as NSString).deletingPathExtension
        var n=0
        while true {
          let suffix=ext.isEmpty ? "" : "."+ext
          let dest=dir.appendingPathComponent(n==0 ? name : "\(base) (\(n))"+suffix)
          do { try fm.moveItem(at:tmp,to:dest); break }
          catch { guard fm.fileExists(atPath:dest.path), n<10000 else {throw error}; n+=1 }
        }
        _=try? await c.post("fileAccepted",item.id)
        return true
      } catch { _=try? await c.post("fileError",item.id); return false }
    }
  }
}
