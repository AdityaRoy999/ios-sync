import UIKit

@main
@MainActor
class Harness:UIResponder,UIApplicationDelegate {
  var window:UIWindow?
  func application(_ application:UIApplication,didFinishLaunchingWithOptions options:[UIApplication.LaunchOptionsKey:Any]?=nil)->Bool {
    let root=UIViewController()
    let w=UIWindow(frame:UIScreen.main.bounds)
    w.rootViewController=root
    window=w
    w.makeKeyAndVisible()
    Task {
      await pause()
      await check(root)
    }
    return true
  }
  func pause() async {try? await Task.sleep(nanoseconds:350_000_000)}
  func check(_ root:UIViewController) async {
    UIView.setAnimationsEnabled(false)
    var log=[String]()
    func record(_ text:String){
      log.append(text)
      try! log.joined(separator:"\n").write(to:FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent("results.txt"),atomically:true,encoding:.utf8)
    }
    let library=Library()
    let qr="https://192.168.1.2:444/"+String(repeating:"a",count:48)+"/"+String(repeating:"b",count:64)
    let c=try! Connection(qr)
    for connected in [false,true] {
      let menu=Tools(library,connected ? c:nil,photos:false,pending:""){ _ in }
      let nav=UINavigationController(rootViewController:menu)
      root.present(nav,animated:false)
      await pause()
      guard let table=menu.tableView,table.allowsSelection,table.delegate === menu else {record("FAIL delegate");return}
      for section in 0...3 {
        for row in 0..<table.numberOfRows(inSection:section) {
          let index=IndexPath(row:row,section:section)
          table.scrollToRow(at:index,at:.middle,animated:false)
          table.layoutIfNeeded()
          let label=menu.tableView(table,cellForRowAt:index).textLabel?.text ?? ""
          if connected && (section==0 && row<2 || section==1 && row<2 || section==2 && row==3 || section==3) {continue}
          if !connected && section==3 && row==1 {continue}
          guard let cell=table.cellForRow(at:index),cell.isUserInteractionEnabled,
            table.indexPathForRow(at:CGPoint(x:cell.center.x,y:cell.center.y))==index else {
            record("FAIL row hit area "+label);return
          }
          record("Selecting "+label)
          table.delegate?.tableView?(table,didSelectRowAt:index)
          await pause()
          let title=menu.presentedViewController?.title ?? nav.topViewController?.title ?? ""
          record("\(connected) \(label) → \(title)")
          if connected && label=="Remote & presenter" {
            guard nav.topViewController is Remote else {record("FAIL remote");return}
            guard let stack=nav.topViewController?.view.subviews.compactMap({$0 as? UIStackView}).first,
                  stack.arrangedSubviews.count==4,stack.arrangedSubviews[1].bounds.height>0 else {record("FAIL trackpad layout");return}
            nav.popViewController(animated:false)
          } else {
            guard menu.presentedViewController is UIAlertController else {record("FAIL alert");return}
            if !connected && section != 3 && title != "Pair with Windows" {record("FAIL pair");return}
            menu.dismiss(animated:false)
          }
          await pause()
        }
      }
      root.dismiss(animated:false)
      await pause()
    }
    let resume=Tools(library,c,photos:true,pending:"Continue on PC"){_ in}
    root.present(UINavigationController(rootViewController:resume),animated:false)
    await pause()
    guard resume.presentedViewController is UIAlertController else {record("FAIL return to pending tool");return}
    record("PASS")
  }
}
