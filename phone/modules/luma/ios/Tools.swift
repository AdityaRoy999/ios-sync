import UIKit
import VisionKit
import Contacts
import EventKit
import CryptoKit

@MainActor
final class Tools: UITableViewController, VNDocumentCameraViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIDocumentPickerDelegate, NetServiceBrowserDelegate {
  let library: Library
  let link: Connection?
  let photos: Bool
  private var pending:String
  private let finish:(String)->Void
  private let feedback=UILabel()
  private var discoveryTimeout:Task<Void,Never>?
  private var closing=false
  private var activeItem=""
  private let descriptions=[
    ["Send copied text or an image to Windows","Copy what you shared from Windows","Paste a web or Maps address","Trackpad, typing and slide controls","Use Shortcuts while Luma is in the background"],
    ["Send a multipage PDF","Send a new JPEG to Downloads","Show the camera in Windows Tools","Listen in Windows Tools","Share this app’s screen only","Continue across apps using iOS Broadcast","End the active capture"],
    ["Names, email and phone numbers as vCard","Event titles and times as ICS","New originals in Pictures / Luma","Choose documents in Files"],
    ["Encrypt a file up to 32 MiB on this phone","Use biometrics to save a decrypted copy"],
    ["Find a PC on Wi-Fi and scan its private QR code"]]

  private var stream:Live?
  private var importing=false
  private var browser=NetServiceBrowser()
  private var nearby=[NetService]()
  private var job: Task<Void,Never>?
  private var temporary:URL?
  private let groups=[
    ("Continuity",["Send clipboard","Receive clipboard","Continue on PC","Remote & presenter","Clipboard shortcuts"]),
    ("Capture",["Scan to PDF","Take photo","Camera stream","Microphone stream","Mirror Luma","Broadcast screen","Stop streaming"]),
    ("Personal data",["Export contacts","Export calendar","Back up Photos","Back up files"]),
    ("Private vault",["Protect a copy","Unlock & export"]),
    ("Local Wi-Fi",["Find nearby PCs"])]
  init(_ library:Library,_ connection:Connection?,photos:Bool,pending:String,finish:@escaping(String)->Void) {
    self.photos=photos;self.pending=pending;self.finish=finish
    self.library=library; link=connection
    super.init(style:.insetGrouped)
    title="Tools"
    navigationItem.rightBarButtonItem=UIBarButtonItem(barButtonSystemItem:.done,target:self,action:#selector(close))
    browser.delegate=self
    NotificationCenter.default.addObserver(self,selector:#selector(stop),name:UIApplication.didEnterBackgroundNotification,object:nil)
  }
  required init?(coder:NSCoder) {fatalError()}
  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.delegate=self
    tableView.dataSource=self
    tableView.allowsSelection=true
    tableView.rowHeight=UITableView.automaticDimension
    tableView.estimatedRowHeight=72
    feedback.font = .preferredFont(forTextStyle:.footnote)
    feedback.numberOfLines=0
    feedback.textAlignment = .center
    feedback.textColor = .systemMint
    feedback.accessibilityTraits = .updatesFrequently
    feedback.frame=CGRect(x:0,y:0,width:260,height:44)
    toolbarItems=[UIBarButtonItem(systemItem:.flexibleSpace),UIBarButtonItem(customView:feedback),UIBarButtonItem(systemItem:.flexibleSpace)]
    navigationItem.prompt=link == nil ? "Not paired · Choose a tool to connect" : "Connected · "+(link?.base.host ?? "Windows")
    if link==nil {navigationItem.leftBarButtonItem=UIBarButtonItem(title:"Pair",style:.plain,target:self,action:#selector(pair))}
    status(link == nil ? "Vault and discovery work without pairing." : "Ready to use with Windows")
  }
  override func viewWillAppear(_ animated:Bool) {
    super.viewWillAppear(animated)
    navigationController?.setToolbarHidden(false,animated:false)
  }
  override func viewDidAppear(_ animated:Bool) {
    super.viewDidAppear(animated)
    guard link != nil,!pending.isEmpty else {return}
    let action=pending
    pending=""
    guard groups.contains(where:{$0.1.contains(action)}) else {return}
    // Reconfirm after pairing so scanning a code never sends private content.
    if action=="Back up Photos" || action.contains("stream") || action.hasPrefix("Export") || action=="Mirror Luma" {
      choose(action)
    } else {
      confirm("Connected to Windows. Continue with \(action)?"){ [weak self] in self?.choose(action) }
    }
  }
  @objc func pair(){leave("pair")}
  @objc func close(){leave("")}
  func leave(_ next:String){
    guard !closing else {return}
    if let modal=presentedViewController {
      modal.dismiss(animated:true){ [weak self] in self?.leave(next) }
      return
    }
    closing=true
    discoveryTimeout?.cancel();job?.cancel();stop();browser.stop();clean()
    let callback=finish
    dismiss(animated:true){callback(next)}
  }
  @objc func stop() {
    guard let live=stream else {return}
    stream=nil;live.stop();status("Stream stopped")
    tableView.reloadData()
  }
  func status(_ message:String){
    feedback.text=message
    feedback.accessibilityLabel=message
    UIAccessibility.post(notification:.announcement,argument:message)
  }
  func explain(_ title:String,_ message:String,settings:Bool=false) {
    status(title)
    guard !closing else {return}
    let alert=UIAlertController(title:title,message:message,preferredStyle:.alert)
    alert.addAction(UIAlertAction(title:"OK",style:.cancel))
    if settings {alert.addAction(UIAlertAction(title:"Settings",style:.default){ _ in
      if let url=URL(string:UIApplication.openSettingsURLString){UIApplication.shared.open(url)}
    })}
    showWhenReady(alert)
  }
  func showWhenReady(_ page:UIViewController) {
    guard !closing else {return}
    if let transition=transitionCoordinator ?? presentedViewController?.transitionCoordinator {
      if transition.animate(alongsideTransition:nil,completion:{ [weak self] _ in
        DispatchQueue.main.async { self?.showWhenReady(page) }
      }) {return}
    }
    guard presentedViewController == nil,view.window != nil else {return}
    present(page,animated:true)
  }
  func requestPair(_ item:String){
    let message=link==nil ? "Open Pair iPhone in Luma on Windows. Scan its QR code to use \(item)." : "This needs Photos access. Finish pending transfers first. Reconnect in Photos mode with a new Windows QR code."
    let alert=UIAlertController(title:link==nil ? "Pair with Windows" : "Reconnect for Photos",message:message,preferredStyle:.alert)
    alert.addAction(UIAlertAction(title:"Cancel",style:.cancel))
    alert.addAction(UIAlertAction(title:"Scan Windows code",style:.default){ [weak self] _ in
      guard let self else{return}
      if let t=self.presentedViewController?.transitionCoordinator,
         t.animate(alongsideTransition:nil,completion:{_ in DispatchQueue.main.async{self.leave(item)}}){return}
      DispatchQueue.main.async {self.leave(item)}
    })
    showWhenReady(alert)
  }
  override func numberOfSections(in tableView:UITableView)->Int {groups.count}
  override func tableView(_ tableView:UITableView,numberOfRowsInSection section:Int)->Int {groups[section].1.count - (section==1 && stream==nil ? 1 : 0)}
  override func tableView(_ tableView:UITableView,titleForHeaderInSection section:Int)->String? {groups[section].0}
  override func tableView(_ tableView:UITableView,cellForRowAt indexPath:IndexPath)->UITableViewCell {
    let cell=UITableViewCell(style:.subtitle,reuseIdentifier:nil)
    cell.detailTextLabel?.text=descriptions[indexPath.section][indexPath.row]
    cell.detailTextLabel?.numberOfLines=0
    cell.detailTextLabel?.textColor = .secondaryLabel
    cell.detailTextLabel?.font = .preferredFont(forTextStyle:.footnote)
    cell.accessibilityTraits.insert(.button)
    cell.textLabel?.text=groups[indexPath.section].1[indexPath.row]
    let icons=[["doc.on.clipboard","clipboard","link","cursorarrow","bolt.fill"],["doc.viewfinder","camera","video","mic","rectangle.on.rectangle","dot.radiowaves.left.and.right","stop.circle"],["person.crop.circle","calendar","photo.stack","folder"],["lock","faceid"],["wifi"]]
    cell.imageView?.image=UIImage(systemName:icons[indexPath.section][indexPath.row])
    cell.imageView?.tintColor = .systemMint
    if indexPath.section==1 && indexPath.row==6 {
      cell.textLabel?.textColor = .systemRed
    } else {cell.accessoryType = .disclosureIndicator}
    return cell
  }

  func run(_ work:@escaping () async throws -> Void) {
    guard !closing else {return}
    guard job==nil else {status("Another task is running");return}
    status(activeItem+"…")
    job=Task { [self] in
      defer {job=nil}
      do {try await work()} catch {
        if closing || Task.isCancelled {return}
        let denied = (error as? LinkError) == .access
        let reason = denied ? "Allow access in iPhone Settings for this tool." :
          error is URLError ? "Connection interrupted. Keep Luma open on Windows and pair again." :
          activeItem.contains("copy") || activeItem.contains("Unlock") ? "Check Face ID, your passcode and the 32 MiB limit. " + error.localizedDescription :
          error.localizedDescription
        explain(activeItem+" failed",reason,settings:denied)
      }
    }
  }
  func confirm(_ text:String,_ action:@escaping ()->Void) {
    let alert=UIAlertController(title:"Luma",message:text,preferredStyle:.alert)
    alert.addAction(UIAlertAction(title:"Cancel",style:.cancel))
    alert.addAction(UIAlertAction(title:"Continue",style:.default){ [weak alert] _ in
      if let coordinator=alert?.transitionCoordinator,
        coordinator.animate(alongsideTransition:nil,completion:{_ in DispatchQueue.main.async{action()}}){return}
      DispatchQueue.main.async { action() }
    })
    showWhenReady(alert)
  }
  override func tableView(_ tableView:UITableView,didSelectRowAt i:IndexPath){
    tableView.deselectRow(at:i,animated:true)
    choose(groups[i.section].1[i.row])
  }
  func choose(_ item:String){
    discoveryTimeout?.cancel()
    browser.stop()
    if job==nil {activeItem=item}
    if item=="Stop streaming" {stop();return}
    if stream != nil {explain("Stream active","Choose Stop streaming before starting another tool.");return}
    if job != nil {explain("Task in progress","Wait for "+activeItem+" to finish.");return}
    switch item {
    case "Find nearby PCs":
      nearby=[];status("Searching local Wi-Fi…")
      discoveryTimeout=Task { [weak self] in
        try? await Task.sleep(nanoseconds:4_000_000_000)
        guard !Task.isCancelled,let self else{return}
        self.browser.stop()
        let text=self.nearby.isEmpty ? "No PC found. Open Pair iPhone in Windows Luma and check Local Network access. You can still scan the QR code." : self.nearby.map{$0.name}.joined(separator:" · ")+"\nScan the code on the PC you trust."
        let alert=UIAlertController(title:"Nearby PCs",message:text,preferredStyle:.alert)
        alert.addAction(UIAlertAction(title:"Done",style:.cancel))
        if self.link==nil {alert.addAction(UIAlertAction(title:"Scan Windows code",style:.default){_ in self.pair()})}
        self.showWhenReady(alert)
      }
      browser.searchForServices(ofType:"_lumapair._tcp.",inDomain:"local.")
      return
    case "Protect a copy":
      confirm("Up to 32 MB per file. Originals remain where they are. Changing biometrics, removing the passcode or deleting Luma may permanently lock you out."){ self.pick(true) }
      return
    case "Unlock & export":
      run { [self] in
        let files=try await Task.detached {try Vault.unlock()}.value
        guard !files.isEmpty else {explain("Vault is empty","Choose Protect a copy to add your first file.");return}
        let sheet=UIAlertController(title:"Export a decrypted copy",message:nil,preferredStyle:.actionSheet)
        for file in files {
          sheet.addAction(UIAlertAction(title:file.0,style:.default){ _ in
            self.run {
              let url=try Vault.export(file)
              self.temporary=url
              let picker=UIDocumentPickerViewController(forExporting:[url],asCopy:true)
              picker.delegate=self
              self.showWhenReady(picker)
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
    guard let c=link else {requestPair(item);return}
    if item=="Back up Photos" && !photos {requestPair(item);return}
    switch item {
    case "Clipboard shortcuts":
      confirm("Allow text and image transfers for 15 minutes while unlocked? In Shortcuts, use Get Clipboard → Send text to Luma, or Receive text from Luma → Copy to Clipboard. Disconnect to revoke.") { [weak self] in
        do { try SessionTicket.enable(c); self?.status("Shortcuts enabled for 15 minutes") }
        catch { self?.status(error.localizedDescription) }
      }
    case "Broadcast screen":
      confirm("Your paired PC will see the whole screen, including notifications. Turn on Focus to hide alerts. Audio stays off.") { [weak self] in
        do {
          let sheet = BroadcastPicker()
          try sheet.prepare(c)
          self?.showWhenReady(sheet)
        } catch { self?.explain("Broadcast unavailable",error.localizedDescription) }
      }
    case "Send clipboard":
      run { [self] in
        let paste=UIPasteboard.general
        if let image=paste.image,let data=image.pngData() { _=try await c.post("clip","png",data) }
        else if let text=paste.string { _=try await c.post("clip","text",Data(text.utf8)) }
        else {explain("Clipboard empty","Copy text or an image, then try again.");return}
        status("Windows → Tools → Copy received")
      }
    case "Receive clipboard":
      run { [self] in
        let data=try await c.post("pull","clip")
        if let image=UIImage(data:data){ UIPasteboard.general.image=image }
        else if let text=String(data:data,encoding:.utf8),!text.isEmpty { UIPasteboard.general.string=text }
        else {explain("Nothing shared yet","Open Windows Tools → Continuity and choose Share clipboard, then tap Receive clipboard here.");return}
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
      showWhenReady(dialog)
    case "Remote & presenter":
      navigationController?.pushViewController(Remote(c),animated:true)
      Task { _=try? await c.post("workspace","remote") }
    case "Scan to PDF":
      guard VNDocumentCameraViewController.isSupported else {explain("Scanner unavailable","This device cannot use the document scanner.");return}
      let scanner=VNDocumentCameraViewController();scanner.delegate=self;showWhenReady(scanner)
    case "Take photo":
      guard UIImagePickerController.isSourceTypeAvailable(.camera) else {explain("Camera unavailable","This device cannot take a photo right now.");return}
      let camera=UIImagePickerController();camera.sourceType = .camera;camera.delegate=self;showWhenReady(camera)
    case "Camera stream","Microphone stream","Mirror Luma":
      confirm("Stream \(item) to this PC until you stop or leave Luma? Screen sharing includes only this app.") {
        self.run {
          let live=Live(c)
          live.failure = { [weak self, weak live] in
            guard let self, let live, self.stream === live else {return}
            self.stop()
            self.explain("Stream interrupted","Check your Wi-Fi connection and reopen Windows Tools → Live.")
          }
          self.stream=live
          do {try await live.start(item=="Mirror Luma" ? "screen" : item=="Camera stream" ? "camera":"mic")}
          catch { self.stop();throw error }
          guard self.stream === live, !self.closing else {live.stop();return}
          _=try? await c.post("workspace",item=="Microphone stream" ? "mic":"video")
          guard self.stream === live else {return}
          self.tableView.reloadData()
          self.status(item=="Microphone stream" ? "Live · Tap Listen on Windows" : "Live · Windows Tools → Live")
        }
      }
    case "Back up files":pick(false)
    default:
      let message = item=="Back up Photos" ? "Copy new locally available photo and video originals to Pictures / Luma? Keep this screen open." :
        item=="Export contacts" ? "Save names, phone numbers and email addresses as Contacts.vcf on your paired PC?" :
        "Save event titles and times for the past and next year as Calendar.ics on your paired PC?"
      confirm(message) {
        self.run {
          self.status("Working… Keep Luma open")
          if item=="Back up Photos" {
            let result=try await self.library.backup(c)
            self.status(result)
          } else { try await Tools.personal(item,c); self.status("Saved to Downloads / Luma") }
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
  func netServiceBrowser(_ browser:NetServiceBrowser,didNotSearch errorDict:[String:NSNumber]){
    discoveryTimeout?.cancel()
    explain("Discovery unavailable","Check Local Network access in Settings or use Pair to scan the code.",settings:true)
  }
  func pick(_ secure:Bool) {
    importing=secure
    let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.item],asCopy:false)
    picker.delegate=self;picker.allowsMultipleSelection = !secure
    showWhenReady(picker)
  }
  func clean(){if let url=temporary {try? FileManager.default.removeItem(at:url);temporary=nil}}
  func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){clean()}
  func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){
    if temporary != nil {clean();status("Exported decrypted copy");return}
    guard let first=urls.first else {return}
    if importing { run { [self] in try await Task.detached {try Vault.store(first)}.value;status("Copy secured") } }
    else if let c=link {run { [self] in
      var sent=0
      for url in urls {
        try Task.checkCancellation()
        status("Checking "+url.lastPathComponent)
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
  static func send(_ data:Data,_ filename:String,_ c:Connection) async throws {
    let url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer {try? FileManager.default.removeItem(at:url)}
    try data.write(to:url)
    try await c.upload(url,name:filename,id:DocumentShare.token(),action:"document")
  }
  static func personal(_ item:String,_ c:Connection) async throws {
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
    guard let c=link,let image=info[.originalImage] as? UIImage,let data=image.jpegData(compressionQuality:1) else {status("Photo not available");return}
    run {try await Tools.send(data,"Capture.jpg",c);self.status("Photo sent")}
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
    run {try await Tools.send(pdf,"Scan.pdf",c);self.status("PDF sent")}
  }
}
