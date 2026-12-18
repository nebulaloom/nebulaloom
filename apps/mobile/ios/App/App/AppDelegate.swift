import AuthenticationServices
import Capacitor
import UIKit

@objc(NebulaLoomAuthPlugin)
public class NebulaLoomAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "NebulaLoomAuthPlugin"
    public let jsName = "NebulaLoomAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openExternalBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelExternalBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "peekPendingCallbackUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ackPendingCallbackUrl", returnType: CAPPluginReturnPromise),
    ]

    private static let lock = NSLock()
    private static let defaultsUrlKey = "nebulaloom_oauth_pending_url_v1"
    private static let defaultsTsKey = "nebulaloom_oauth_pending_ts_v1"
    private static let pendingTtlSec: TimeInterval = 300
    private static weak var sharedInstance: NebulaLoomAuthPlugin?

    private var activeSession: ASWebAuthenticationSession?
    private var activeSessionID: UUID?

    public override func load() {
        super.load()
        NebulaLoomAuthPlugin.lock.lock()
        NebulaLoomAuthPlugin.sharedInstance = self
        NebulaLoomAuthPlugin.lock.unlock()
    }

    public static func isOAuthCallbackUrl(_ url: URL) -> Bool {
        return url.scheme?.lowercased() == "nebulaloom"
            && url.host?.lowercased() == "oauth"
            && url.path == "/callback"
    }

    public static func dispatchCallbackUrl(_ rawUrl: String) {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let now = Date().timeIntervalSince1970
        lock.lock()
        UserDefaults.standard.set(trimmed, forKey: defaultsUrlKey)
        UserDefaults.standard.set(now, forKey: defaultsTsKey)
        let plugin = sharedInstance
        lock.unlock()

        if let plugin = plugin {
            plugin.notifyListeners("oauthCallback", data: ["url": trimmed], retainUntilConsumed: true)
        }
    }

    private static func loadValidPendingUrl() -> String? {
        let now = Date().timeIntervalSince1970
        lock.lock()
        defer { lock.unlock() }
        guard let stored = UserDefaults.standard.string(forKey: defaultsUrlKey), !stored.isEmpty else {
            return nil
        }
        let ts = UserDefaults.standard.double(forKey: defaultsTsKey)
        if now - ts > pendingTtlSec {
            UserDefaults.standard.removeObject(forKey: defaultsUrlKey)
            UserDefaults.standard.removeObject(forKey: defaultsTsKey)
            return nil
        }
        return stored
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let win = self.bridge?.viewController?.view.window {
            return win
        }
        for scene in UIApplication.shared.connectedScenes {
            if let ws = scene as? UIWindowScene, let keyWin = ws.windows.first(where: { $0.isKeyWindow }) {
                return keyWin
            }
        }
        return ASPresentationAnchor()
    }

    @objc func openExternalBrowser(_ call: CAPPluginCall) {
        guard let rawUrl = call.getString("url"),
              let authUrl = URL(string: rawUrl),
              let scheme = authUrl.scheme?.lowercased(),
              scheme == "https" || scheme == "http"
        else {
            call.reject("Invalid external OAuth URL")
            return
        }
        let handoffId = call.getString("handoffId") ?? ""

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("Auth plugin deallocated")
                return
            }
            // Invalidate prior session ID BEFORE cancelling so its stale completion cannot clobber the new session
            let sessionID = UUID()
            self.activeSessionID = sessionID
            self.activeSession?.cancel()
            self.activeSession = nil

            let session = ASWebAuthenticationSession(
                url: authUrl,
                callbackURLScheme: "nebulaloom"
            ) { [weak self] callbackURL, error in
                DispatchQueue.main.async {
                    guard let self = self, self.activeSessionID == sessionID else {
                        return
                    }
                    self.activeSession = nil
                    self.activeSessionID = nil

                    if let callbackURL = callbackURL, NebulaLoomAuthPlugin.isOAuthCallbackUrl(callbackURL) {
                        NebulaLoomAuthPlugin.dispatchCallbackUrl(callbackURL.absoluteString)
                        return
                    }
                    if let err = error as? ASWebAuthenticationSessionError,
                       err.code == .canceledLogin,
                       !handoffId.isEmpty
                    {
                        let escaped = handoffId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? handoffId
                        NebulaLoomAuthPlugin.dispatchCallbackUrl("nebulaloom://oauth/callback?handoff=\(escaped)&error=cancelled")
                    }
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.activeSession = session

            if session.start() {
                call.resolve(["opened": true, "mode": "as_web_auth"])
            } else {
                if self.activeSessionID == sessionID {
                    self.activeSession = nil
                    self.activeSessionID = nil
                }
                UIApplication.shared.open(authUrl, options: [:]) { opened in
                    if opened {
                        call.resolve(["opened": true, "mode": "safari"])
                    } else {
                        call.reject("Failed to open iOS browser for OAuth")
                    }
                }
            }
        }
    }

    @objc func cancelExternalBrowser(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.activeSessionID = nil
            self?.activeSession?.cancel()
            self?.activeSession = nil
            call.resolve(["ok": true])
        }
    }

    @objc func peekPendingCallbackUrl(_ call: CAPPluginCall) {
        let url = NebulaLoomAuthPlugin.loadValidPendingUrl()
        if let url = url {
            call.resolve(["url": url])
        } else {
            call.resolve(["url": NSNull()])
        }
    }

    @objc func ackPendingCallbackUrl(_ call: CAPPluginCall) {
        guard let target = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !target.isEmpty
        else {
            call.resolve(["ok": false])
            return
        }
        NebulaLoomAuthPlugin.lock.lock()
        let current = UserDefaults.standard.string(forKey: NebulaLoomAuthPlugin.defaultsUrlKey)
        let cleared = (current == target)
        if cleared {
            UserDefaults.standard.removeObject(forKey: NebulaLoomAuthPlugin.defaultsUrlKey)
            UserDefaults.standard.removeObject(forKey: NebulaLoomAuthPlugin.defaultsTsKey)
        }
        NebulaLoomAuthPlugin.lock.unlock()
        call.resolve(["ok": cleared])
    }
}

@objc(NebulaLoomBridgeViewController)
final class NebulaLoomBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(NebulaLoomAuthPlugin())
    }
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        if let launchUrl = launchOptions?[.url] as? URL, NebulaLoomAuthPlugin.isOAuthCallbackUrl(launchUrl) {
            NebulaLoomAuthPlugin.dispatchCallbackUrl(launchUrl.absoluteString)
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
    }

    func applicationWillTerminate(_ application: UIApplication) {
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        if NebulaLoomAuthPlugin.isOAuthCallbackUrl(url) {
            NebulaLoomAuthPlugin.dispatchCallbackUrl(url.absoluteString)
        }
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

}

// UIKit creates the window and existing Capacitor bridge from the Main scene storyboard.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard scene is UIWindowScene else { return }
        (UIApplication.shared.delegate as? AppDelegate)?.window = window
        self.scene(scene, openURLContexts: connectionOptions.urlContexts)
        for activity in connectionOptions.userActivities {
            self.scene(scene, continue: activity)
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        let app = UIApplication.shared
        guard let delegate = app.delegate as? AppDelegate else { return }
        for context in contexts {
            var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
            options[.sourceApplication] = context.options.sourceApplication
            options[.annotation] = context.options.annotation
            _ = delegate.application(app, open: context.url, options: options)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        let app = UIApplication.shared
        guard let delegate = app.delegate as? AppDelegate else { return }
        _ = delegate.application(app, continue: userActivity, restorationHandler: { _ in })
    }
}
