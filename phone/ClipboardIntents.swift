import AppIntents
import Foundation
import UIKit
import UniformTypeIdentifiers

struct SendLumaText: AppIntent {
  static var title: LocalizedStringResource = "Send text to Luma"
  static var openAppWhenRun = false
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  @Parameter(title:"Text") var text: String
  func perform() async throws -> some IntentResult {
    let c = try SessionTicket.shortcut()
    defer { c.session.invalidateAndCancel() }
    guard !text.isEmpty, text.utf8.count <= 65536 else { throw LinkError.invalid }
    try await c.post("clip","text",Data(text.utf8))
    return .result()
  }
}

struct SendLumaImage: AppIntent {
  static var title: LocalizedStringResource = "Send image to Luma"
  static var openAppWhenRun = false
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  @Parameter(title:"Image") var image: IntentFile
  func perform() async throws -> some IntentResult {
    let c = try SessionTicket.shortcut()
    defer { c.session.invalidateAndCancel() }
    guard let data = UIImage(data:image.data)?.pngData(), data.count <= 16 << 20 else {
      throw LinkError.invalid
    }
    try await c.post("clip","png",data)
    return .result()
  }
}

struct ReceiveLumaImage: AppIntent {
  static var title: LocalizedStringResource = "Receive image from Luma"
  static var openAppWhenRun = false
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
    let c = try SessionTicket.shortcut()
    defer { c.session.invalidateAndCancel() }
    let data = try await c.post("pull","clip")
    guard data.starts(with:[137,80,78,71,13,10,26,10]) else {
      throw NSError(domain:"Luma",code:3,userInfo:[NSLocalizedDescriptionKey:"Share an image from Windows Tools first."])
    }
    return .result(value:IntentFile(data:data,filename:"Clipboard.png",type:.png))
  }
}

struct ReceiveLumaText: AppIntent {
  static var title: LocalizedStringResource = "Receive text from Luma"
  static var openAppWhenRun = false
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  func perform() async throws -> some IntentResult & ReturnsValue<String> {
    let c = try SessionTicket.shortcut()
    defer { c.session.invalidateAndCancel() }
    let data = try await c.post("pull","clip")
    guard let text = String(data:data,encoding:.utf8), !text.isEmpty else {
      throw NSError(domain:"Luma",code:2,userInfo:[NSLocalizedDescriptionKey:"Share text from Windows Tools first."])
    }
    return .result(value:text)
  }
}
