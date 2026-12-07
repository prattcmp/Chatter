import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    /// The site's theme setting, mirrored by AppearancePlugin (CapacitorView.swift).
    @AppStorage(AppearancePlugin.key) private var theme = "system"

    private var colorScheme: ColorScheme? {
        theme == "light" ? .light : theme == "dark" ? .dark : nil
    }

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                // While a page loads the WebView is transparent, so this shows:
                // the page's --paper color, the same as the launch screen.
                .background(Color("LaunchBackground"))
                .ignoresSafeArea()
                .preferredColorScheme(colorScheme)
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
