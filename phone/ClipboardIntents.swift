import AppIntents
import Foundation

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
