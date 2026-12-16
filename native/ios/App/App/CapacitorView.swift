import SwiftUI
import Capacitor

/// Hosts the Capacitor bridge in the SwiftUI window. It creates MainViewController rather than a plain
/// CAPBridgeViewController, because MainViewController registers the app's own StickerBridgePlugin.
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
