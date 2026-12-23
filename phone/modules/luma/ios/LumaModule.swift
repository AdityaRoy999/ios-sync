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
    AsyncFunction("connect") { (qr: String, files: Bool) async throws -> Int in
      try await self.library.connect(qr,files:files)
    }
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
        promise.resolve(ids)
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
  let callback: ([String]) -> Void
  init(_ callback: @escaping ([String]) -> Void) { self.callback = callback }
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated:true)
    callback(results.compactMap(\.assetIdentifier))
  }
}

private final class DocumentDelegate: NSObject, UIDocumentPickerDelegate {
  let callback: ([URL])->Void
  init(_ callback:@escaping ([URL])->Void){ self.callback=callback }
  func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){callback([])}
  func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){callback(urls)}
}
