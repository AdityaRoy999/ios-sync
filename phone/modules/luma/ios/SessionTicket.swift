import Foundation
import Security

struct SessionTicket: Codable {
  let qr: String
  let until: Date

  func connection() throws -> Connection {
    guard until > Date() else { throw LinkError.pairing }
    return try Connection(qr)
  }

  // A broadcast can only start during the brief window after explicit confirmation.
  static func broadcastURL() throws -> URL {
    let group = "group.com.lumapair.companion"
    var groups = Bundle.main.infoDictionary?["ALTAppGroups"] as? [String] ?? []
    // Sideloaders may append the signing team ID to the provisioned group.
    let key: [String:Any] = [kSecClass as String:kSecClassGenericPassword,
      kSecAttrService as String:"Luma.team", kSecAttrAccount as String:"identifier",
      kSecReturnAttributes as String:true]
    var result: CFTypeRef?
    if SecItemCopyMatching(key as CFDictionary,&result) == errSecItemNotFound {
      SecItemAdd(key as CFDictionary,&result)
    }
    if let access = (result as? [String:Any])?[kSecAttrAccessGroup as String] as? String,
       let team = access.split(separator:".").first {
      groups.append(group + "." + team)
    }
    for name in groups + [group] where name == group || name.hasPrefix(group+".") {
      if let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier:name) {
        return dir.appendingPathComponent("Library/Caches",isDirectory:true).appendingPathComponent("screen.ticket")
      }
    }
    throw NSError(domain:"Luma",code:1,userInfo:[NSLocalizedDescriptionKey:"Install Luma with its broadcast extension and shared app group enabled."])
  }

  static func takeBroadcast() throws -> Connection {
    let url = try broadcastURL()
    let used = url.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
    try FileManager.default.moveItem(at:url,to:used)
    defer { try? FileManager.default.removeItem(at:used) }
    return try JSONDecoder().decode(Self.self,from:Data(contentsOf:used)).connection()
  }

  private static var key: [String:Any] {
    [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"Luma.shortcuts",
     kSecAttrAccount as String:"paired"]
  }
  static func clear() { SecItemDelete(key as CFDictionary) }
  static func enable(_ c: Connection) throws {
    var record = key
    record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    record[kSecValueData as String] = try JSONEncoder().encode(Self(qr:c.qr,until:Date(timeIntervalSinceNow:900)))
    clear()
    guard SecItemAdd(record as CFDictionary,nil) == errSecSuccess else { throw LinkError.pairing }
  }
  static func shortcut() throws -> Connection {
    var query = key
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary,&result) == errSecSuccess, let data = result as? Data else {throw LinkError.pairing}
    return try JSONDecoder().decode(Self.self,from:data).connection()
  }
}
