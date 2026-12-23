import FirebaseCore
import SwiftUI

@main
struct i2iApp: App {
    @StateObject private var env = AppEnvironment()

    init() {
        FirebaseApp.configure()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(env)
        }
    }
}
