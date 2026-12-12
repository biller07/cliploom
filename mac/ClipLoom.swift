import SwiftUI
import AppKit

private let resources = Bundle.main.resourceURL!
private let authorPath = "^https://space[.]bilibili[.]com/[0-9]+(/(upload/)?video)?/?([?#].*)?$"
private let videoPath = "^https://www[.]bilibili[.]com/video/(BV[A-Za-z0-9]{10}|av[0-9]+)/?([?#].*)?$"
func allowed(_ value: String) -> Bool {
    [authorPath, videoPath].contains { value.range(of:$0, options:.regularExpression) != nil }
}

func validReceiptName(_ name: String) -> Bool {
    name.range(of:#"\AUID_[1-9][0-9]{0,19}-[0-9a-f]{20}[.]json\z"#,
               options:.regularExpression) != nil
}

func receiptName(_ line: String) -> String? {
    let prefix = "本次回执 · ClipLoom-回执/"
    guard line.hasPrefix(prefix) else { return nil }
    let name = String(line.dropFirst(prefix.count))
    return validReceiptName(name) ? name : nil
}

func receiptTarget(in folder: URL, name: String?) -> URL? {
    guard let name, validReceiptName(name) else { return nil }
    let path = folder.appendingPathComponent(name, isDirectory:false)
    guard let props = try? path.resourceValues(forKeys:[.isRegularFileKey, .isSymbolicLinkKey]),
          props.isRegularFile == true, props.isSymbolicLink == false else { return nil }
    return path
}

final class Job: ObservableObject {
    @Published var address = ""
    @Published var limit = 5
    @Published var directory = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0].appendingPathComponent("ClipLoom")
    @Published var lines = ["准备好了。请只保存自己拥有或获准归档的作品。"]
    @Published var busy = false
    @Published var stopping = false
    @Published private(set) var lastReceipt: String?
    @Published private(set) var checkedReceipt: URL?
    var receiptFolder: URL {
        checkedReceipt?.deletingLastPathComponent() ?? directory.appendingPathComponent("ClipLoom-回执",isDirectory:true)
    }
    var receiptToReveal: String? { checkedReceipt?.lastPathComponent ?? lastReceipt }
    @Published private(set) var issues: [String] = []
    private var pendingReceipt: String?
    var process: Process?
    var url: String { address.trimmingCharacters(in:.whitespacesAndNewlines) }
    func choose() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.prompt = "保存到这里"
        if panel.runModal() == .OK, let folder = panel.url, directory != folder {
            lastReceipt = nil
            checkedReceipt = nil
            issues = []
            lines = ["已切换归档目录。请选择回执或输入链接。"]
            directory = folder
        }
    }
    func stop() {
        guard let p = process, p.isRunning else { return }
        stopping = true
        p.interrupt()
        DispatchQueue.main.asyncAfter(deadline: .now()+4) {
            if p.isRunning { p.terminate() }
        }
    }
    func start() {
        guard !busy && allowed(url) else { return }
        lastReceipt = nil
        run(nil)
    }
    func verifyReceipt() {
        guard !busy else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = false
        panel.canCreateDirectories = false
        panel.directoryURL = receiptFolder
        panel.message = "选择原始 B 站 JSON 回执。仅检查列出的 MP4，不下载、不改写。"
        panel.prompt = "只读核对"
        guard panel.runModal() == .OK, let file = panel.url else { return }
        verifySelection(file)
    }
    func verifySelection(_ file: URL) {
        guard !busy else { return }
        guard file.isFileURL, validReceiptName(file.lastPathComponent),
              file.deletingLastPathComponent().lastPathComponent == "ClipLoom-回执" else {
            issues = []
            checkedReceipt = nil
            lines = ["请选择 ClipLoom-回执目录中的原始 JSON 文件。"]
            return
        }
        run(file)
    }
    private func run(_ receipt: URL?) {
        let checking = receipt != nil
        checkedReceipt = receipt
        issues = []
        pendingReceipt = nil
        let p = Process(), pipe = Pipe()
        guard let python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first(where: {
            FileManager.default.isExecutableFile(atPath:$0)
        }) else { lines = ["缺少 Python 3.10+，请按 README 重新构建。"]; return }
        p.executableURL = URL(fileURLWithPath:python)
        let args = receipt.map { ["--verify-receipt",$0.path] } ??
            ["--url",url,"--output",directory.path,"--limit",String(limit)]
        let launcher = checking ? ["-S",resources.appendingPathComponent("bili.py").path]
                                : [resources.appendingPathComponent("launch.py").path]
        p.arguments = ["-I","-B","-u"] + launcher + args
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        do {
            if !checking { try FileManager.default.createDirectory(at:directory, withIntermediateDirectories:true) }
            try p.run()
        } catch { lines = ["启动失败。请检查保存权限和运行环境。"]; return }
        process = p
        busy = true
        stopping = false
        lines = [checking ? "正在只读核对所选回执…" : "正在读取公开投稿…"]
        DispatchQueue.global(qos:.userInitiated).async {
            var pending = Data()
            var findings = [String]()
            var lastProgress = -1.0
            func show(_ line:String) {
                let clean = String(line.trimmingCharacters(in:.whitespacesAndNewlines).prefix(220))
                if !clean.isEmpty {
                    if checking {
                        if ["不符 · ","缺失 · ","未确认 · "].contains(where: { clean.hasPrefix($0) }) {
                            findings.append(clean)
                            return
                        }
                        if clean.hasPrefix("只读核对 · ") {
                            let now = ProcessInfo.processInfo.systemUptime
                            guard now - lastProgress >= 0.1 else { return }
                            lastProgress = now
                        }
                    }
                    DispatchQueue.main.async {
                        if let name = receiptName(clean) { self.pendingReceipt = name }
                        self.lines = Array((self.lines + [clean]).suffix(6))
                    }
                }
            }
            while true {
                let chunk = pipe.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                pending.append(chunk)
                while let end = pending.firstIndex(of:10) {
                    show(String(decoding:pending[..<end],as:UTF8.self))
                    pending.removeSubrange(...end)
                }
            }
            show(String(decoding:pending,as:UTF8.self))
            p.waitUntilExit()
            let completed = findings
            DispatchQueue.main.async {
                let state: String
                if checking {
                    let summary = self.lines.last?.hasPrefix("仅限此回执 · ") == true
                    let consistent = (p.terminationStatus == 0 && completed.isEmpty) ||
                        (p.terminationStatus == 2 && !completed.isEmpty)
                    if self.stopping || p.terminationReason != .exit || !consistent || !summary {
                        self.issues = []
                        if self.stopping { self.lines = [] }
                        state = self.stopping ? "已取消核对。" : "核对未完成，请查看上方提示。"
                    } else {
                        self.issues = completed
                        state = p.terminationStatus == 0 ? "回执内所有文件均一致。" : "请查看异常列表。本次未写入文件。"
                    }
                } else {
                    state = self.stopping ? "已停止，可用相同链接和目录继续。" :
                        (p.terminationStatus == 0 ? "本次任务已结束。" : "任务未完成，请查看上方提示。")
                }
                self.lines = Array((self.lines + [state]).suffix(6))
                if !checking && !self.stopping && p.terminationStatus == 0 { self.lastReceipt = self.pendingReceipt }
                self.pendingReceipt = nil
                self.busy = false
                self.stopping = false
                self.process = nil
            }
        }
    }
}

struct Desk: View {
    @ObservedObject var job: Job
    private var receipts: URL? {
        let folder = job.receiptFolder
        guard let props = try? folder.resourceValues(forKeys:[.isDirectoryKey, .isSymbolicLinkKey]),
              props.isDirectory == true, props.isSymbolicLink == false else { return nil }
        return folder
    }
    @State var mode = 0
    @State var copied = false
    @State private var showIssues = false
    private let mint = Color(red:0.04,green:0.42,blue:0.36)
    var body: some View {
        VStack(alignment:.leading,spacing:19) {
            HStack(spacing:10) {
                Image(systemName:"square.stack.3d.up.fill").font(.title).foregroundColor(mint)
                Text("ClipLoom").font(.system(size:25,weight:.bold,design:.rounded))
                Spacer()
                Text("本地归档  /  0.5").font(.caption).foregroundColor(.secondary)
            }
            Picker("平台",selection:$mode) {
                Text("B 站  ·  投稿与单片").tag(0)
                Text("抖音  ·  主页扩展").tag(1)
            }.labelsHidden().pickerStyle(.segmented).disabled(job.busy)
            if mode == 0 {
                VStack(alignment:.leading,spacing:8) {
                    Text("UP 主空间或视频链接").font(.headline)
                    HStack {
                        TextField("https://space.bilibili.com/…", text:$job.address)
                            .textFieldStyle(.roundedBorder).onSubmit { job.start() }
                        Button("粘贴"){ job.address = NSPasteboard.general.string(forType:.string) ?? "" }
                    }
                    Text(!job.url.isEmpty && !allowed(job.url) ? "请用浏览器地址栏的完整 HTTPS 链接，短链请先展开。" : "支持公开投稿。数量仅限主页。单片链接带 p 参数时只保存指定分 P。")
                        .font(.caption).foregroundColor(.secondary)
                }.disabled(job.busy)
                HStack {
                    Text("数量").font(.headline)
                    Picker("数量",selection:$job.limit) {
                        Text("1 条").tag(1)
                        Text("5 条").tag(5)
                        Text("20 条").tag(20)
                        Text("全部").tag(0)
                    }.labelsHidden().frame(width:104)
                    Spacer()
                    Button("核对回执…"){ job.verifyReceipt() }
                        .help("在本机只读核对指定回执中的 MP4，无需视频链接")
                    Button("更换目录…"){ job.choose() }
                }.disabled(job.busy)
                VStack(alignment:.leading,spacing:4) {
                    Text("归档目录 · " + job.directory.path)
                    if let file = job.checkedReceipt { Text("所选回执 · " + file.path).help(file.path) }
                }.font(.caption).lineLimit(1).truncationMode(.middle).foregroundColor(.secondary)
                VStack(alignment:.leading,spacing:5) {
                    ForEach(job.lines.indices, id: \.self) { i in
                        Text(job.lines[i]).lineLimit(1).font(.system(size:12,design:.monospaced)).textSelection(.enabled)
                    }
                }.frame(maxWidth:.infinity,minHeight:118,alignment:.topLeading).padding(14)
                    .background(Color.secondary.opacity(0.08)).cornerRadius(12)
                HStack {
                    if job.busy { ProgressView().controlSize(.small) }
                    Button("归档目录") { NSWorkspace.shared.open(job.directory) }
                        .disabled(!FileManager.default.fileExists(atPath:job.directory.path))
                    Button(job.receiptToReveal == nil ? "历史回执" : "定位回执") {
                        guard let folder = receipts else { return }
                        if let file = receiptTarget(in:folder, name:job.receiptToReveal) {
                            NSWorkspace.shared.activateFileViewerSelecting([file])
                        } else {
                            NSWorkspace.shared.open(folder)
                        }
                    }.disabled(job.busy || receipts == nil)
                     .help("在访达中选中核对或归档的回执，找不到文件时打开对应目录")
                    if !job.busy && !job.issues.isEmpty {
                        Button("异常列表"){ showIssues = true }
                            .sheet(isPresented:$showIssues) {
                                VStack(alignment:.leading,spacing:12) {
                                    Text("本次核对 · 需复查 \(job.issues.count) 项").font(.headline)
                                    List(job.issues,id:\.self) { line in
                                        Text(line).font(.body.monospaced()).textSelection(.enabled)
                                    }
                                    Text("仅限所选回执中的文件。未自动下载、修改或删除。").font(.caption)
                                    Button("关闭"){ showIssues = false }.keyboardShortcut(.cancelAction)
                                }.padding().frame(width:465,height:360)
                            }
                    }
                    Spacer()
                    if job.busy {
                        Button(job.stopping ? "正在停止…" : "停止"){ job.stop() }.disabled(job.stopping)
                    } else {
                        Button("开始归档"){ job.start() }.disabled(!allowed(job.url)).buttonStyle(.borderedProminent).tint(mint)
                    }
                }
            } else {
                Text("在作者主页点一下，即可归档作品").font(.title2.bold())
                Text("第一次使用，在 Chrome 地址栏粘贴下面的地址，开启开发者模式。选择「加载已解压的扩展程序」，把下方打开的 extension 文件夹拖进选择窗口。").lineSpacing(5)
                HStack {
                    Text("chrome://extensions").font(.body.monospaced()).textSelection(.enabled)
                    Spacer()
                    Button(copied ? "已复制" : "复制地址") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString("chrome://extensions",forType:.string)
                        copied = true
                    }
                }
                Button("打开扩展所在位置") {
                    NSWorkspace.shared.activateFileViewerSelecting([resources.appendingPathComponent("extension")])
                }.buttonStyle(.borderedProminent).tint(mint)
                Divider()
                Text("打开抖音作者主页，刷新后点右下角「归档这位博主」。首次选择保存目录，保留清单即可补缺。不要同时启用旧版扩展。").lineSpacing(4)
                Text("扩展只在电脑 Chrome 中工作，移动或替换 App 后请重新加载。").font(.caption).foregroundColor(.secondary)
            }
            Spacer(minLength:0)
        }.padding(26).frame(width:565,height:566)
    }
}
final class AppDelegate: NSObject, NSApplicationDelegate {
    let job = Job()
    var window: NSWindow!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let view = NSHostingController(rootView:Desk(job:job))
        window = NSWindow(contentViewController:view)
        window.styleMask = [.titled,.closable,.miniaturizable]
        window.isReleasedWhenClosed = false
        window.title = "ClipLoom  ·  作品归档"
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps:true)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { job.stop() }
}
@main struct Launcher {
    static func main() {
        if CommandLine.arguments.contains("--check") {
            precondition(allowed("https://space.bilibili.com/123/upload/video"))
            precondition(allowed("https://www.bilibili.com/video/BV1234567890/?p=2"))
            precondition(!allowed("https://space.bilibili.com.invalid/123"))
            precondition(!allowed("https://www.bilibili.com/video/../"))
            let prefix = "本次回执 · ClipLoom-回执/"
            let name = "UID_42-0123456789abcdef0123.json"
            precondition(receiptName(prefix + name) == name)
            for invalid in [name, prefix + "../" + name, prefix + name + ".bak",
                            prefix + name + "\n", prefix + "UID_42-short.json"] {
                precondition(receiptName(invalid) == nil)
            }
            print("URL and receipt name checks OK")
            return
        }
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        let menu = NSMenu()
        let file = NSMenu()
        file.addItem(withTitle:"退出",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let fileItem = NSMenuItem()
        menu.addItem(fileItem)
        fileItem.submenu = file
        let edit = NSMenu(title:"编辑")
        for (name,action,key) in [("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        let editItem = NSMenuItem()
        menu.addItem(editItem)
        editItem.submenu = edit
        app.mainMenu = menu
        withExtendedLifetime(delegate) { app.run() }
    }
}
