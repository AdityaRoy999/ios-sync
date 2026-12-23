import UIKit
import VisionKit
import Contacts
import EventKit
import CryptoKit

@MainActor
final class Tools: UITableViewController, VNDocumentCameraViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIDocumentPickerDelegate, NetServiceBrowserDelegate {
  let library: Library
  let link: Connection?
  private var stream:Live?
  private var importing=false
  private var browser=NetServiceBrowser()
  private var nearby=[NetService]()
  private var job: Task<Void,Never>?
  private var temporary:URL?
  private let groups=[
    ("Continuity",["Send clipboard","Receive clipboard","Continue on PC","Remote & presenter"]),
    ("Capture",["Scan to PDF","Take photo","Camera stream","Microphone stream","Mirror Luma","Stop streaming"]),
    ("Personal data",["Export contacts","Export calendar","Back up Photos","Back up files"]),
    ("Private vault",["Protect a copy","Unlock & export"]),
    ("Local Wi-Fi",["Find nearby PCs"])]
  init(_ library:Library,_ connection:Connection?) {
    self.library=library; link=connection
    super.init(style:.insetGrouped)
    title="Tools"
    navigationItem.rightBarButtonItem=UIBarButtonItem(barButtonSystemItem:.done,target:self,action:#selector(close))
    browser.delegate=self
    NotificationCenter.default.addObserver(self,selector:#selector(stop),name:UIApplication.didEnterBackgroundNotification,object:nil)
  }
  required init?(coder:NSCoder) {fatalError()}
  @objc func close() {job?.cancel();stop();browser.stop();dismiss(animated:true)}
  @objc func stop() {stream?.stop();stream=nil;navigationItem.prompt=nil}
  func status(_ message:String){ navigationItem.prompt=message }
  override func numberOfSections(in tableView:UITableView)->Int {groups.count}
  override func tableView(_ tableView:UITableView,numberOfRowsInSection section:Int)->Int {groups[section].1.count}
  override func tableView(_ tableView:UITableView,titleForHeaderInSection section:Int)->String? {groups[section].0}
  override func tableView(_ tableView:UITableView,cellForRowAt indexPath:IndexPath)->UITableViewCell {
    let cell=UITableViewCell(style:.default,reuseIdentifier:nil)
    cell.textLabel?.text=groups[indexPath.section].1[indexPath.row]
    let icons=[["doc.on.clipboard","clipboard","link","cursorarrow"],["doc.viewfinder","camera","video","mic","rectangle.on.rectangle","stop.circle"],["person.crop.circle","calendar","photo.stack","folder"],["lock","faceid"],["wifi"]]
    cell.imageView?.image=UIImage(systemName:icons[indexPath.section][indexPath.row])
    cell.imageView?.tintColor = .systemMint
    cell.accessoryType = .disclosureIndicator
    return cell
  }

  func run(_ work:@escaping () async throws -> Void) {
    guard job==nil else {return}
    job=Task { [self] in
      defer {job=nil}
      do {try await work()} catch { status("Failed · Check pairing and permissions") }
    }
  }
  func confirm(_ text:String,_ action:@escaping ()->Void) {
    let alert=UIAlertController(title:"Luma",message:text,preferredStyle:.alert)
    alert.addAction(UIAlertAction(title:"Cancel",style:.cancel))
    alert.addAction(UIAlertAction(title:"Continue",style:.default){_ in action()})
    present(alert,animated:true)
  }
  override func tableView(_ tableView:UITableView,didSelectRowAt i:IndexPath){
    tableView.deselectRow(at:i,animated:true)
    let item=groups[i.section].1[i.row]
    if item=="Stop streaming" {stop();return}
    if stream != nil {status("Stop the live stream first");return}
    if job != nil {status("Another task is running");return}
    switch item {
    case "Find nearby PCs":
      browser.stop();nearby=[];status("Open Pair iPhone on Windows")
      browser.searchForServices(ofType:"_lumapair._tcp.",inDomain:"local.")
      return
    case "Protect a copy":
      confirm("Up to 32 MB per file. Originals remain where they are. Changing biometrics, removing the passcode or deleting Luma may permanently lock you out."){ self.pick(true) }
      return
    case "Unlock & export":
      run { [self] in
        let files=try await Task.detached {try Vault.unlock()}.value
        guard !files.isEmpty else {status("Vault is empty");return}
        let sheet=UIAlertController(title:"Export a decrypted copy",message:nil,preferredStyle:.actionSheet)
        for file in files {
          sheet.addAction(UIAlertAction(title:file.0,style:.default){ _ in
            self.run {
              let url=try Vault.export(file)
              self.temporary=url
              let picker=UIDocumentPickerViewController(forExporting:[url],asCopy:true)
              picker.delegate=self
              self.present(picker,animated:true)
            }
          })
        }
        sheet.addAction(UIAlertAction(title:"Cancel",style:.cancel))
        sheet.popoverPresentationController?.sourceView=view
        present(sheet,animated:true)
      }
      return
    default:break
    }
    guard let c=link else {status("Pair with Windows first");return}
    switch item {
    case "Send clipboard":
      run { [self] in
        let paste=UIPasteboard.general
        if let image=paste.image,let data=image.pngData() { _=try await c.post("clip","png",data) }
        else if let text=paste.string { _=try await c.post("clip","text",Data(text.utf8)) }
        else {status("Copy text or an image first");return}
        status("Ready on Windows")
      }
    case "Receive clipboard":
      run { [self] in
        let data=try await c.post("pull","clip")
        if let image=UIImage(data:data){ UIPasteboard.general.image=image }
        else if let text=String(data:data,encoding:.utf8),!text.isEmpty { UIPasteboard.general.string=text }
        else {status("Share the clipboard from Windows first");return}
        status("Copied to iPhone")
      }
    case "Continue on PC":
      let dialog=UIAlertController(title:"Send link",message:"Paste a web or Maps link",preferredStyle:.alert)
      dialog.addTextField { $0.keyboardType = .URL }
      dialog.addAction(UIAlertAction(title:"Cancel",style:.cancel))
      dialog.addAction(UIAlertAction(title:"Send",style:.default){ [weak dialog] _ in
        guard let text=dialog?.textFields?.first?.text,let url=URL(string:text),["https","http"].contains(url.scheme ?? ""),url.host != nil else {self.status("Invalid web address");return}
        self.run { _=try await c.post("clip","url",Data(text.utf8)); self.status("Link sent") }
      })
      present(dialog,animated:true)
    case "Remote & presenter": navigationController?.pushViewController(Remote(c),animated:true)
    case "Scan to PDF":
      guard VNDocumentCameraViewController.isSupported else {status("Scanner unavailable");return}
      let scanner=VNDocumentCameraViewController();scanner.delegate=self;present(scanner,animated:true)
    case "Take photo":
      guard UIImagePickerController.isSourceTypeAvailable(.camera) else {return}
      let camera=UIImagePickerController();camera.sourceType = .camera;camera.delegate=self;present(camera,animated:true)
    case "Camera stream","Microphone stream","Mirror Luma":
      confirm("Stream \(item) to this PC until you stop or leave Luma? Screen sharing includes only this app.") {
        self.run {
          let live=Live(c)
          self.stream=live
          do {try await live.start(item=="Mirror Luma" ? "screen" : item=="Camera stream" ? "camera":"mic")}
          catch { self.stop();throw error }
          self.status("Live · "+item)
        }
      }
    case "Back up files":pick(false)
    default:
      confirm("Send \(item) to the paired PC? Contacts include names, phone numbers and email. Calendar includes titles and times for the past and next year.") {
        self.run {
          self.status("Working… Keep Luma open")
          if item=="Back up Photos" {
            let result=try await self.library.backup(c)
            self.status(result)
          } else { try await self.personal(item,c); self.status("Saved to Downloads / Luma") }
        }
      }
    }
  }
  func netServiceBrowser(_ browser:NetServiceBrowser,didFind service:NetService,moreComing:Bool){
    nearby.append(service)
    status(nearby.map{$0.name}.joined(separator:", ")+" · Scan QR to pair")
  }
  func netServiceBrowser(_ browser:NetServiceBrowser,didRemove service:NetService,moreComing:Bool){
    nearby.removeAll{$0==service}
    status(nearby.map{$0.name}.joined(separator:", "))
  }
  func pick(_ secure:Bool) {
    importing=secure
    let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.item],asCopy:false)
    picker.delegate=self;picker.allowsMultipleSelection = !secure
    present(picker,animated:true)
  }
  func clean(){if let url=temporary {try? FileManager.default.removeItem(at:url);temporary=nil}}
  func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){clean()}
  func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){
    if temporary != nil {clean();return}
    guard let first=urls.first else {return}
    if importing { run { [self] in try await Task.detached {try Vault.store(first)}.value;status("Copy secured") } }
    else if let c=link {run { [self] in
      var sent=0
      for url in urls {
        try Task.checkCancellation()
        let scoped=url.startAccessingSecurityScopedResource()
        defer {if scoped {url.stopAccessingSecurityScopedResource()}}
        let hash=try await Task.detached { () throws -> String in
          let f=try FileHandle(forReadingFrom:url);defer {try? f.close()}
          var h=SHA256()
          while let d=try f.read(upToCount:1048576),!d.isEmpty {h.update(data:d)}
          h.update(data:Data(url.lastPathComponent.utf8))
          return h.finalize().map{String(format:"%02x",$0)}.joined()
        }.value
        if try await c.post("known",hash) == Data("yes".utf8) {continue}
        try await c.upload(url,name:url.lastPathComponent,id:hash,action:"document")
        _=try await c.post("mark",hash)
        sent+=1
      }
      status("\(sent) new files backed up")
    }}
  }
  func send(_ data:Data,_ filename:String,_ c:Connection) async throws {
    let url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer {try? FileManager.default.removeItem(at:url)}
    try data.write(to:url)
    try await c.upload(url,name:filename,id:DocumentShare.token(),action:"document")
  }
  func personal(_ item:String,_ c:Connection) async throws {
    if item=="Export contacts" {
      let store=CNContactStore()
      guard try await store.requestAccess(for:.contacts) else {throw LinkError.access}
      let req=CNContactFetchRequest(keysToFetch:[CNContactGivenNameKey as CNKeyDescriptor,CNContactFamilyNameKey as CNKeyDescriptor,CNContactPhoneNumbersKey as CNKeyDescriptor,CNContactEmailAddressesKey as CNKeyDescriptor])
      var list=[CNContact]()
      try store.enumerateContacts(with:req){ person,_ in
        let copy=CNMutableContact()
        copy.givenName=person.givenName;copy.familyName=person.familyName
        copy.phoneNumbers=person.phoneNumbers;copy.emailAddresses=person.emailAddresses
        list.append(copy)
      }
      try await send(CNContactVCardSerialization.data(with:list),"Contacts.vcf",c)
    } else {
      let store=EKEventStore()
      if #available(iOS 17,*) {guard try await store.requestFullAccessToEvents() else {throw LinkError.access}}
      else {guard try await store.requestAccess(to:.event) else {throw LinkError.access}}
      let range=store.predicateForEvents(withStart:Date(timeIntervalSinceNow:-31536000),end:Date(timeIntervalSinceNow:31536000),calendars:nil)
      let formatter=DateFormatter();formatter.locale=Locale(identifier:"en_US_POSIX");formatter.timeZone=TimeZone(secondsFromGMT:0);formatter.dateFormat="yyyyMMdd'T'HHmmss'Z'"
      var lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Luma//EN"]
      for event in store.events(matching:range) {
        let title=(event.title ?? "").replacingOccurrences(of:"\\",with:"\\\\").replacingOccurrences(of:"\r",with:"").replacingOccurrences(of:"\n",with:"\\n").replacingOccurrences(of:";",with:"\\;").replacingOccurrences(of:",",with:"\\,")
        lines += ["BEGIN:VEVENT","UID:"+SHA256.hash(data:Data(((event.eventIdentifier ?? title)+formatter.string(from:event.startDate)).utf8)).map{String(format:"%02x",$0)}.joined(),"DTSTAMP:"+formatter.string(from:Date()),"DTSTART:"+formatter.string(from:event.startDate),"DTEND:"+formatter.string(from:event.endDate),"SUMMARY:"+title,"END:VEVENT"]
      }
      lines.append("END:VCALENDAR")
      try await send(Data((lines.joined(separator:"\r\n")+"\r\n").utf8),"Calendar.ics",c)
    }
  }
  func imagePickerControllerDidCancel(_ picker:UIImagePickerController){picker.dismiss(animated:true)}
  func imagePickerController(_ picker:UIImagePickerController,didFinishPickingMediaWithInfo info:[UIImagePickerController.InfoKey:Any]){
    picker.dismiss(animated:true)
    guard let c=link,let image=info[.originalImage] as? UIImage,let data=image.jpegData(compressionQuality:1) else {return}
    run {try await self.send(data,"Capture.jpg",c);self.status("Photo sent")}
  }
  func documentCameraViewControllerDidCancel(_ controller:VNDocumentCameraViewController){controller.dismiss(animated:true)}
  func documentCameraViewController(_ controller:VNDocumentCameraViewController,didFailWithError error:Error){controller.dismiss(animated:true);status("Scan failed")}
  func documentCameraViewController(_ controller:VNDocumentCameraViewController,didFinishWith scan:VNDocumentCameraScan){
    controller.dismiss(animated:true)
    guard let c=link else {return}
    let pdf=UIGraphicsPDFRenderer(bounds:CGRect(x:0,y:0,width:612,height:792)).pdfData { ctx in
      for page in 0..<scan.pageCount {
        let image=scan.imageOfPage(at:page)
        let rect=CGRect(origin:.zero,size:image.size)
        ctx.beginPage(withBounds:rect,pageInfo:[:])
        image.draw(in:rect)
      }
    }
    run {try await self.send(pdf,"Scan.pdf",c);self.status("PDF sent")}
  }
}
