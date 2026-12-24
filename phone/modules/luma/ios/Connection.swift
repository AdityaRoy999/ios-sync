import Foundation
import CryptoKit
import Security

enum LinkError: LocalizedError {
  case pairing, access, missing, transfer, invalid
  var errorDescription: String? {
    switch self {
    case .pairing: return "Scan the current Luma code on your PC."
    case .access: return "Allow Full Access to Photos in Settings, then pair again."
    case .missing: return "This original isn't available locally on the iPhone."
    case .transfer: return "Transfer interrupted. Check Wi-Fi and keep both apps open."
    case .invalid: return "The PC didn't accept this file."
    }
  }
}

private final class Pin: NSObject, URLSessionDelegate, URLSessionTaskDelegate, @unchecked Sendable {
  let digest: String
  init(_ digest: String) { self.digest = digest }
  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust,
          let cert = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
          SHA256.hash(data: SecCertificateCopyData(cert) as Data).map({String(format:"%02x",$0)}).joined() == digest
    else { completionHandler(.cancelAuthenticationChallenge, nil); return }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

struct Job: Codable {
  struct File: Codable { let id: String; let name: String }
  let op: String
  let id: String?
  let files: [File]?
}
final class Connection: @unchecked Sendable {
  let qr: String
  let base: URL
  let session: URLSession
  init(_ qr: String) throws {
    guard let url = URL(string: qr), url.scheme == "https", url.port != nil,
          url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
          let host = url.host, url.pathComponents.count == 3,
          url.pathComponents[1].count == 48, url.lastPathComponent.count == 64,
          url.pathComponents.dropFirst().allSatisfy({$0.allSatisfy(\.isHexDigit)})
    else { throw LinkError.pairing }
    let ip = host.split(separator: ".").compactMap { UInt8($0) }
    guard ip.count == 4, ip.map({String($0)}).joined(separator: ".") == host,
          ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 172 && (16...31).contains(ip[1])) || (ip[0] == 169 && ip[1] == 254)
    else { throw LinkError.pairing }
    self.qr = qr
    base = url.deletingLastPathComponent()
    let config = URLSessionConfiguration.ephemeral
    config.allowsCellularAccess = false
    config.timeoutIntervalForRequest = 35
    config.httpMaximumConnectionsPerHost = 8
    session = URLSession(configuration: config, delegate: Pin(url.lastPathComponent), delegateQueue: nil)
  }
  func endpoint(_ action: String, _ id: String) -> URL {
    base.appendingPathComponent(action).appendingPathComponent(id)
  }
  func check(_ r: URLResponse) throws {
    guard let response=r as? HTTPURLResponse else {throw LinkError.transfer}
    if response.statusCode != 200 {
      let reasons=[403:"Allow this feature in Windows Tools first.",404:"This action is unavailable. Update Luma on Windows and pair again.",409:"The file changed or the transfer expired. Select it again.",413:"This item exceeds the transfer limit.",422:"Windows could not save the file. Check the name and free space.",500:"Windows encountered a storage or device error."]
      throw NSError(domain:"Luma",code:response.statusCode,userInfo:[NSLocalizedDescriptionKey:reasons[response.statusCode] ?? "Windows returned HTTP "+String(response.statusCode)])
    }
  }
  @discardableResult func post(_ action: String, _ id: String = "0", _ data: Data = Data()) async throws -> Data {
    var req = URLRequest(url: endpoint(action,id))
    req.httpMethod = "POST"
    req.httpBody = data
    let (result, response) = try await session.data(for: req)
    try check(response)
    return result
  }
  func upload(_ file: URL, name: String, id: String, action: String = "original") async throws {
    var req = URLRequest(url: endpoint(action,id))
    let size = try file.resourceValues(forKeys:[.fileSizeKey]).fileSize
    guard let size, size > 0 || action == "document" else { throw LinkError.missing }
    if size >= 16777216 && (action=="document" || action=="original"),
       let (_,probe)=try? await session.data(from:endpoint("flow",id)), (probe as? HTTPURLResponse)?.statusCode==200 {
      try await bulk(file,size:size,name:name,id:id,action:action)
      return
    }
    req.setValue(String(size), forHTTPHeaderField: "Content-Length")
    req.httpMethod = "POST"
    req.setValue(Data(name.utf8).base64EncodedString(), forHTTPHeaderField: "X-Name")
    let (_, r) = try await session.upload(for:req, fromFile:file)
    try check(r)
  }
}
