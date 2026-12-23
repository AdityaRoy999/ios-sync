import Foundation
import UniformTypeIdentifiers

// Hold picker references until Send. Never pass file URLs across the JS bridge.
enum TransferItem: @unchecked Sendable {
  case file(URL)
  case media(NSItemProvider)

  var kind: String {
    switch self {
    case .file: return "file"
    case .media(let provider):
      return provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ? "video" : "photo"
    }
  }

  var name: String {
    switch self {
    case .file(let url): return url.lastPathComponent
    case .media(let provider): return provider.suggestedName ?? (kind == "video" ? "Video" : "Photo")
    }
  }

  func send(_ id:String, _ connection:Connection) async throws {
    switch self {
    case .file(let url):
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      try await DocumentShare.sendOne(url,id,connection)
    case .media(let provider):
      let type: UTType = kind == "video" ? .movie : .image
      let identifier = provider.registeredTypeIdentifiers.first {
        UTType($0)?.conforms(to:type) == true
      } ?? type.identifier
      // The picker deletes its temporary file when the callback returns.
      let (temp,sourceName): (URL,String) = try await withCheckedThrowingContinuation { continuation in
        provider.loadFileRepresentation(forTypeIdentifier:identifier) { source, error in
          guard let source else {
            continuation.resume(throwing:error ?? LinkError.missing)
            return
          }
          let target = FileManager.default.temporaryDirectory.appendingPathComponent(id)
          do {
            try FileManager.default.copyItem(at:source,to:target)
            continuation.resume(returning:(target,source.lastPathComponent))
          } catch { continuation.resume(throwing:error) }
        }
      }
      defer { try? FileManager.default.removeItem(at:temp) }
      let sourceExtension = (sourceName as NSString).pathExtension
      let ext = sourceExtension.isEmpty ? (UTType(identifier)?.preferredFilenameExtension ?? "") : sourceExtension
      var filename = ((provider.suggestedName ?? sourceName) as NSString).lastPathComponent
      if filename.isEmpty || filename == "Photo" || filename == "Video" { filename = kind + "-" + String(id.prefix(8)) }
      if (filename as NSString).pathExtension.isEmpty && !ext.isEmpty { filename += "." + ext }
      try await connection.upload(temp,name:filename,id:id,action:"document")
    }
  }
}
