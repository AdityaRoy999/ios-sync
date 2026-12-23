import CryptoKit
import Security
import Foundation

enum Vault {
  private static func key() throws -> SymmetricKey {
    let query:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"Luma.Private",kSecAttrAccount as String:"vault",kSecReturnData as String:true]
    var value:CFTypeRef?
    let status=SecItemCopyMatching(query as CFDictionary,&value)
    if status==errSecSuccess, let bytes=value as? Data {return SymmetricKey(data:bytes)}
    guard status==errSecItemNotFound, !FileManager.default.fileExists(atPath:location.path),
          let access=SecAccessControlCreateWithFlags(nil,kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,.biometryCurrentSet,nil) else {throw LinkError.invalid}
    let secret=SymmetricKey(size:.bits256)
    var add=query
    add.removeValue(forKey:kSecReturnData as String)
    add[kSecAttrAccessControl as String]=access
    add[kSecValueData as String]=secret.withUnsafeBytes {Data($0)}
    guard SecItemAdd(add as CFDictionary,nil)==errSecSuccess else {throw LinkError.invalid}
    return secret
  }
  static var location:URL {
    FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("Private",isDirectory:true)
  }
  static func store(_ file:URL) throws {
    let scoped=file.startAccessingSecurityScopedResource()
    defer {if scoped {file.stopAccessingSecurityScopedResource()}}
    let values=try file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey])
    guard values.isRegularFile==true,let size=values.fileSize,size<=32*1024*1024 else {throw LinkError.invalid}
    let secret=try key()
    try FileManager.default.createDirectory(at:location,withIntermediateDirectories:true)
    var url=location
    var flags=URLResourceValues()
    flags.isExcludedFromBackup=true
    try url.setResourceValues(flags)
    var data=Data(file.lastPathComponent.utf8)
    data.append(0)
    data.append(try Data(contentsOf:file))
    guard let encrypted=try AES.GCM.seal(data,using:secret).combined else {throw LinkError.invalid}
    try encrypted.write(to:location.appendingPathComponent(UUID().uuidString),options:[.atomic,.completeFileProtection])
  }
  static func unlock() throws -> [(String,URL,SymmetricKey)] {
    guard FileManager.default.fileExists(atPath:location.path) else {return []}
    let secret=try key()
    return try FileManager.default.contentsOfDirectory(at:location,includingPropertiesForKeys:nil).map { url in
      let bytes=try AES.GCM.open(AES.GCM.SealedBox(combined:Data(contentsOf:url)),using:secret)
      return (String(decoding:bytes.prefix(while:{$0 != 0}),as:UTF8.self),url,secret)
    }
  }
  static func export(_ entry:(String,URL,SymmetricKey)) throws -> URL {
    let bytes=try AES.GCM.open(AES.GCM.SealedBox(combined:Data(contentsOf:entry.1)),using:entry.2)
    let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
    let url=dir.appendingPathComponent((entry.0 as NSString).lastPathComponent)
    try bytes.drop(while:{$0 != 0}).dropFirst().write(to:url,options:.completeFileProtection)
    return url
  }
}
