import ReplayKit
import UIKit

@MainActor
final class BroadcastPicker: UIViewController {
  private var ticket: URL?
  func prepare(_ c:Connection) throws {
    guard let root = Bundle.main.builtInPlugInsURL,
          let id = Bundle(url:root.appendingPathComponent("LumaBroadcast.appex"))?.bundleIdentifier else {
      throw NSError(domain:"Luma",code:1,userInfo:[NSLocalizedDescriptionKey:"Reinstall Luma with the broadcast extension included."])
    }
    let url = try SessionTicket.broadcastURL()
    try FileManager.default.createDirectory(at:url.deletingLastPathComponent(),withIntermediateDirectories:true)
    let data = try JSONEncoder().encode(SessionTicket(qr:c.qr,until:Date(timeIntervalSinceNow:60)))
    try data.write(to:url,options:[.atomic,.completeFileProtection])
    ticket = url
    view.backgroundColor = .secondarySystemBackground
    let picker = RPSystemBroadcastPickerView(frame:CGRect(x:0,y:0,width:64,height:64))
    picker.preferredExtension = id
    picker.showsMicrophoneButton = false
    picker.backgroundColor = .systemMint
    picker.layer.cornerRadius = 32
    let label = UILabel()
    label.font = .preferredFont(forTextStyle:.body)
    label.text = "Tap below within one minute and choose Start Broadcast. Switch apps to share your screen. Stop from the red iOS indicator or Control Center."
    label.numberOfLines = 0
    label.textAlignment = .center
    let stack = UIStackView(arrangedSubviews:[label,picker])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 24
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerYAnchor.constraint(equalTo:view.centerYAnchor),
      stack.leadingAnchor.constraint(equalTo:view.leadingAnchor,constant:24),
      stack.trailingAnchor.constraint(equalTo:view.trailingAnchor,constant:-24),
      picker.widthAnchor.constraint(equalToConstant:64), picker.heightAnchor.constraint(equalToConstant:64)])
    sheetPresentationController?.detents = [.medium(),.large()]
    sheetPresentationController?.prefersGrabberVisible = true
    DispatchQueue.main.asyncAfter(deadline:.now()+60) { [weak self] in
      guard let self else {return}
      self.disarm()
      self.dismiss(animated:true)
    }
  }
  private func disarm() {
    if let ticket {try? FileManager.default.removeItem(at:ticket)}
    ticket = nil
  }
  override func viewDidDisappear(_ animated:Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed {disarm()}
  }
}
