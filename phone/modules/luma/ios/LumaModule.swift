import ExpoModulesCore
import PhotosUI
import UniformTypeIdentifiers
import Photos

public final class LumaModule: Module {
  private let library = Library()
  private var documents: DocumentDelegate?
  private var picker: PickerDelegate?

  public func definition() -> ModuleDefinition {
    Name("LumaBridge")
    AsyncFunction("tools") { (pending:String, promise:Promise) in
      Task { @MainActor in
        let link=await self.library.connection()
        let photos=await self.library.photosEnabled()
        guard let host=self.appContext?.utilities?.currentViewController(), host.presentedViewController == nil else {
          promise.reject("TOOLS","Close the active sheet and try again.")
          return
        }
        let tools=Tools(self.library,link,photos:photos,pending:pending) { next in promise.resolve(next) }
        let page=UINavigationController(rootViewController:tools)
        page.isModalInPresentation=true
        page.overrideUserInterfaceStyle = .dark
        host.present(page,animated:true)
      }
    }.runOnQueue(.main)
    AsyncFunction("connect") { (qr: String, files: Bool, quick: Bool) async throws -> Int in
      try await self.library.connect(qr,files:files || quick,quick:quick)
    }
    AsyncFunction("syncAll") { () async throws -> [String] in
      try await self.library.syncAll()
    }
    AsyncFunction("discard") { (id: String) async in
      await self.library.discard(id)
    }
    AsyncFunction("sendItem") { (id: String) async throws -> Bool in
      try await self.library.sendItem(id)
      return true
    }
    AsyncFunction("stage") { (media: Bool, promise: Promise) in
      guard let host = self.appContext?.utilities?.currentViewController(),
            self.documents == nil, self.picker == nil else {
        promise.reject("PICKER", "Unable to present picker.")
        return
      }
      let finish: ([TransferItem]) -> Void = { [weak self] items in
        guard let self else { return }
        self.documents = nil
        self.picker = nil
        Task { promise.resolve(await self.library.stage(items)) }
      }
      if media {
        var config = PHPickerConfiguration()
        config.selectionLimit = 0
        config.filter = .any(of: [.images, .videos])
        config.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration:config)
        let delegate = PickerDelegate { results in
          finish(results.map { TransferItem.media($0.itemProvider) })
        }
        self.picker = delegate
        picker.delegate = delegate
        host.present(picker, animated:true)
      } else {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes:[.item],asCopy:false)
        picker.allowsMultipleSelection = true
        let delegate = DocumentDelegate { urls in finish(urls.map { TransferItem.file($0) }) }
        self.documents = delegate
        picker.delegate = delegate
        host.present(picker,animated:true)
      }
    }.runOnQueue(.main)
    AsyncFunction("pickDocuments") { (folder: Bool, promise: Promise) in
      guard let host=self.appContext?.utilities?.currentViewController(), self.documents == nil else {
        promise.reject("PICKER","Unable to open Files.")
        return
      }
      let picker=UIDocumentPickerViewController(forOpeningContentTypes:folder ? [.folder] : [.item],asCopy:false)
      picker.allowsMultipleSelection = !folder
      let delegate=DocumentDelegate { [weak self] urls in
        guard let self else { return }
        self.documents=nil
        if urls.isEmpty { promise.resolve(-1); return }
        Task {
          do { let n=try await self.library.documents(urls,folder:folder); promise.resolve(n) }
          catch { promise.reject("FILES",error.localizedDescription) }
        }
      }
      self.documents=delegate
      picker.delegate=delegate
      host.present(picker,animated:true)
    }.runOnQueue(.main)
    AsyncFunction("unshare") { () async throws -> Int in
      try await self.library.documents([],folder:true)
    }
    AsyncFunction("receiveDocuments") { (ok: Bool) async throws -> Int in
      try await self.library.receiveDocuments(ok)
    }
    AsyncFunction("poll") { () async throws -> String in
      try await self.library.poll()
    }
    AsyncFunction("accept") { (allow: Bool) async throws -> Int in
      try await self.library.accept(allow)
    }
    AsyncFunction("disconnect") { () async -> Void in
      await self.library.disconnect()
    }
    AsyncFunction("pick") { (promise: Promise) in
      guard let host = self.appContext?.utilities?.currentViewController(), self.picker == nil else {
        promise.reject("PICKER", "Unable to present Photos.")
        return
      }
      var config = PHPickerConfiguration(photoLibrary: .shared())
      config.selectionLimit = 0
      config.filter = .any(of:[.images,.videos])
      let vc = PHPickerViewController(configuration:config)
      let delegate = PickerDelegate { [weak self] ids in
        self?.picker = nil
        promise.resolve(ids.compactMap(\.assetIdentifier))
      }
      self.picker = delegate
      vc.delegate = delegate
      host.present(vc,animated:true)
    }.runOnQueue(.main)
    AsyncFunction("send") { (ids: [String]) async throws -> Int in
      try await self.library.selected(ids)
    }
  }
}
private final class PickerDelegate: NSObject, PHPickerViewControllerDelegate {
  let callback: ([PHPickerResult]) -> Void
  init(_ callback: @escaping ([PHPickerResult]) -> Void) { self.callback = callback }
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated:true)
    callback(results)
  }
}

private final class DocumentDelegate: NSObject, UIDocumentPickerDelegate {
  let callback: ([URL])->Void
  init(_ callback:@escaping ([URL])->Void){ self.callback=callback }
  func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){callback([])}
  func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){callback(urls)}
}
