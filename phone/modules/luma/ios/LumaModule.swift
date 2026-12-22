import ExpoModulesCore
import PhotosUI
import Photos

public final class LumaModule: Module {
  private let library = Library()
  private var picker: PickerDelegate?

  public func definition() -> ModuleDefinition {
    Name("LumaBridge")
    AsyncFunction("connect") { (qr: String) async throws -> Int in
      try await self.library.connect(qr)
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
