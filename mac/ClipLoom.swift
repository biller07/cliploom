import SwiftUI
import AppKit
import CryptoKit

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

// MARK: - Read-only preview
struct ReceiptPreview {
    struct Row: Identifiable {
        let id: String // Exact native file identity inside this one receipt.
        let status: String
        var bv: String { String(id.prefix(12)) }
        var number: Int? { Int(id.dropLast(4).dropFirst(14)) }
        var part: String { number.map { "P\($0)" } ?? "无分 P 标记" }
        var label: String { ["不符":"内容不符", "未确认":"无法确认"][status] ?? status }
        var advice: String {
            switch status {
            case "缺失": return "可补缺，先核实位置和授权"
            case "不符": return "保留原件，复查大小与内容"
            case "未确认": return "检查文件类型和权限后重试"
            case "一致": return "无需补缺"
            default: return "未核对，文件现状未知"
            }
        }
    }
    let rows: [Row]
    var selected: Int { rows.filter { $0.status != "未选择" }.count }
    var missing: [Row] { rows.filter { $0.status == "缺失" } }
    var review: Int { rows.filter { ["不符","未确认"].contains($0.status) }.count }
    func page(_ index:Int, missingOnly:Bool) -> (rows:ArraySlice<Row>, count:Int) {
        let visible = missingOnly ? missing : rows
        let count = max(1, (visible.count + 5) / 6)
        return (visible.dropFirst(6 * min(max(0,index),count-1)).prefix(6), count)
    }

    // Only the synthetic example has a known catalogue outside the receipt.
    init?(example: [Int:String], step: DemoStep) {
        guard Set(example.keys) == Set(step.selection),
              example.values.allSatisfy({ ["一致","不符","缺失","未确认"].contains($0) }) else { return nil }
        rows = (1...3).map { Row(id:DemoStep.name($0),status:example[$0] ?? "未选择") }
    }

    // Names come from this verification pass. Never reopen a different snapshot,
    // infer a range from the largest suffix, or use the P number alone as a key.
    init?(log: [String], exit: Int32) {
        guard let summary = log.last else { return nil }
        let labels = ["一致","不符","缺失","未确认"]
        let progress = log.dropLast().prefix { $0.hasPrefix("只读核对 · ") }
        var names = Set<String>(), states = [String:String]()
        for (i,line) in progress.enumerated() {
            let prefix = "只读核对 · \(i+1) / \(progress.count) · "
            let file = String(line.dropFirst(prefix.count))
            guard line.hasPrefix(prefix),
                  file.range(of:#"\ABV[A-Za-z0-9]{10}(_p[1-9][0-9]{0,5})?[.]mp4\z"#,options:.regularExpression) != nil,
                  names.insert(file.lowercased()).inserted else { return nil }
            states[file] = "一致"
        }
        guard !states.isEmpty else { return nil }
        for line in log.dropFirst(progress.count).dropLast() {
            let fields = line.components(separatedBy:" · ")
            guard fields.count == 2, labels.dropFirst().contains(fields[0]),
                  states[fields[1]] == "一致" else { return nil }
            states[fields[1]] = fields[0]
        }
        let counts = labels.map { label in "\(label) " + String(states.values.filter { $0 == label }.count) }
        guard summary == "仅限此回执 · " + counts.joined(separator:"，"),
              exit == (log.count == progress.count + 1 ? 0 : 2) else { return nil }
        rows = states.map { Row(id:$0.key,status:$0.value) }.sorted {
            $0.bv == $1.bv ? ($0.number ?? 0) < ($1.number ?? 0) : $0.bv < $1.bv
        }
    }
}

struct PreviewPanel: View {
    let preview: ReceiptPreview
    @Environment(\.dismiss) private var dismiss
    @State private var missingOnly = false
    @State private var index = 0
    @Environment(\.colorScheme) private var scheme
    private func ink(_ status: String) -> Color {
        switch status {
        case "一致": return scheme == .dark ? .mint : Color(red:0.04,green:0.42,blue:0.36)
        case "缺失": return scheme == .dark ? .pink : Color(red:0.68,green:0.12,blue:0.15)
        case "不符","未确认": return scheme == .dark ? .orange : Color(red:0.62,green:0.29,blue:0.03)
        default: return .secondary
        }
    }
    var body: some View {
        let page = preview.page(index, missingOnly:missingOnly)
        VStack(alignment:.leading,spacing:13) {
            HStack {
                Label("补缺预览",systemImage:"list.bullet.rectangle").font(.title2.bold())
                Spacer()
                Text("只读 · 不下载、不覆盖").foregroundColor(.secondary)
            }
            Text("核对范围 \(preview.selected) 项　·　缺失 \(preview.missing.count) 项　·　另需复查 \(preview.review) 项")
                .font(.headline)
            Text(preview.selected == preview.rows.count
                 ? "仅核对此回执列出的文件。未列出的分 P 没有检查，无法推断它们是否存在。"
                 : "合成示例有 3 个分 P。未选择的项目不在核对范围内，不计入缺失。")
                .foregroundColor(.secondary).fixedSize(horizontal:false,vertical:true)
            Divider()
            VStack(spacing:5) {
                ForEach(page.rows) { row in
                    HStack(spacing:8) {
                        VStack(alignment:.leading,spacing:3) {
                            Text(row.part).font(.body.bold())
                            Text(row.bv).font(.caption.monospaced()).foregroundColor(.secondary)
                        }.frame(width:114,alignment:.leading)
                        Text(row.label).font(.callout.weight(.semibold)).foregroundColor(ink(row.status))
                            .frame(width:82).padding(.vertical,5)
                            .background(ink(row.status).opacity(0.09)).cornerRadius(6)
                        Spacer()
                        Text(row.advice).font(.callout)
                    }.accessibilityElement(children:.combine)
                    Divider()
                }
            }
            Spacer(minLength:0)
            HStack {
                Button(missingOnly ? "显示全部" : "只看缺失") { index = 0; missingOnly.toggle() }
                    .disabled(preview.missing.isEmpty)
                Spacer()
                if page.count > 1 {
                    Button("上一页") { index -= 1 }.disabled(index == 0)
                    Text("\(index+1) / \(page.count)").monospacedDigit()
                    Button("下一页") { index += 1 }.disabled(index+1 == page.count)
                    Spacer()
                }
                Button("关闭"){ dismiss() }.keyboardShortcut(.cancelAction)
            }
        }.padding(21).frame(width:524,height:CGFloat(220 + 45 * min(6,max(2,preview.rows.count))))
    }
}

final class Job: ObservableObject {
    @Published var address = ""
    @Published var limit = 5
    @Published private var selectedDirectory: URL?
    var directory: URL {
        get { selectedDirectory ?? FileManager.default.urls(for:.downloadsDirectory,in:.userDomainMask)[0].appendingPathComponent("ClipLoom",isDirectory:true) }
        set { selectedDirectory = newValue }
    }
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
    @Published private(set) var preview: ReceiptPreview?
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
            preview = nil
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
            preview = nil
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
        preview = nil
        pendingReceipt = nil
        let p = Process(), pipe = Pipe()
        guard let python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first(where: {
            FileManager.default.isExecutableFile(atPath:$0)
        }) else { lines = ["缺少 Python 3.10+，请按 README 重新构建。"]; return }
        p.executableURL = URL(fileURLWithPath:python)
        let args = receipt.map { ["--preview-receipt",$0.path] } ??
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
            var findings = [String](), log = [String]()
            var lastProgress = -1.0
            func show(_ line:String) {
                let clean = String(line.trimmingCharacters(in:.whitespacesAndNewlines).prefix(220))
                if !clean.isEmpty {
                    if checking {
                        log.append(line)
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
            let report = checking ? ReceiptPreview(log:log,exit:p.terminationStatus) : nil
            DispatchQueue.main.async {
                let state: String
                if checking {
                    if self.stopping || p.terminationReason != .exit || report == nil {
                        self.issues = []
                        if self.stopping { self.lines = [] }
                        state = self.stopping ? "已取消核对。" : "核对未完成，请查看上方提示。"
                    } else {
                        self.preview = report
                        self.issues = completed
                        state = p.terminationStatus == 0 ? "回执内所有文件均一致。" : "请查看补缺预览或异常列表。本次未写入文件。"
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

// MARK: - Offline example
enum DemoStep: Int, CaseIterable {
    case complete, single, rescan, retry
    var title: String { ["完整回执", "只查 P2", "核对全部", "恢复重试"][rawValue] }
    var detail: String {
        ["三个样本共 198 字节。核对器会逐项比较文件大小和 SHA-256。",
         "P1 缺失，P3 已改动。这份回执只列 P2，其他项会怎样？",
         "P1 缺失，P3 改了一个字节，大小和修改时间不变。这次核对全部三项。",
         "用原始字节重建样本，再按内容相同的全选回执核对。"][rawValue]
    }
    var selection: [Int] { self == .single ? [2] : [1,2,3] }
    static func name(_ part: Int) -> String { "BVDEMO000001_p\(part).mp4" }

    // Construct the canonical v1 snapshot from independent, known-good bytes.
    // No link, selected directory, saved receipt or network client is involved.
    func prepare(in root: URL, conflict: Bool = false) throws -> URL {
        let folder = root.appendingPathComponent("UID_42", isDirectory:true)
        let receipts = root.appendingPathComponent("ClipLoom-回执", isDirectory:true)
        for path in [folder, receipts] {
            try FileManager.default.createDirectory(at:path, withIntermediateDirectories:false)
        }
        func bytes(_ part: Int) -> Data { Data(repeating:UInt8(64 + part), count:64 + part) }
        func digest(_ data: Data) -> String {
            SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined()
        }
        let records = selection.map { part in
            let data = bytes(part)
            return """
                {
                  "name": "\(Self.name(part))",
                  "bytes": \(data.count),
                  "sha256": "\(digest(data))"
                }
            """
        }
        let body = Data(("{\n  \"version\": 1,\n  \"files\": [\n" +
            records.joined(separator:",\n") + "\n  ]\n}\n").utf8)
        let receipt = receipts.appendingPathComponent("UID_42-\(digest(body).prefix(20)).json", isDirectory:false)
        try body.write(to:receipt, options:.withoutOverwriting)
        for part in 1...3 {
            let altered = self == .single || self == .rescan
            if altered && part == 1 { continue }
            var data = bytes(part)
            if altered && part == 3 { data[0] ^= 1 }
            let path = folder.appendingPathComponent(Self.name(part), isDirectory:false)
            if conflict && part == 2 {
                try FileManager.default.createDirectory(at:path,withIntermediateDirectories:false)
                continue
            }
            try data.write(to:path, options:.withoutOverwriting)
            try FileManager.default.setAttributes([.modificationDate:Date(timeIntervalSince1970:1704067200)], ofItemAtPath:path.path)
        }
        return receipt
    }

    // A final verdict needs every progress line, valid findings, matching totals and exit status.
    func verdict(_ output: String, exit: Int32) -> [Int:String]? {
        var lines = output.split(separator:"\n").map(String.init)
        guard let summary = lines.popLast() else { return nil }
        var results = [Int:String]()
        for (i,part) in selection.enumerated() {
            guard lines.first == "只读核对 · \(i+1) / \(selection.count)" else { return nil }
            lines.removeFirst()
            results[part] = "一致"
        }
        let labels = ["一致","不符","缺失","未确认"]
        for line in lines {
            let fields = line.components(separatedBy:" · ")
            guard fields.count == 2, labels.dropFirst().contains(fields[0]),
                  let part = selection.first(where:{ Self.name($0) == fields[1] }),
                  results[part] == "一致" else { return nil }
            results[part] = fields[0]
        }
        let counts = labels.map { label in "\(label) " + String(results.values.filter { $0 == label }.count) }
        guard summary == "仅限此回执 · " + counts.joined(separator:"，"),
              exit == (lines.isEmpty ? 0 : 2) else { return nil }
        return results
    }
}

final class ReceiptDemo: ObservableObject {
    @Published private(set) var step = DemoStep.complete
    @Published private(set) var results = [Int:String]()
    @Published private(set) var status = "无需网址或个人文件。"
    @Published private(set) var busy = false
    private var process: Process?
    private var scratch: URL?
    private let temporaryParent: () throws -> URL

    // Ignore TMPDIR and the archive destination. The parent is supplied by macOS.
    static func systemTemp() throws -> URL {
        var buffer = [CChar](repeating:0,count:Int(PATH_MAX))
        let size = confstr(Int32(_CS_DARWIN_USER_TEMP_DIR), &buffer, buffer.count)
        guard size > 1 && size <= buffer.count else { throw CocoaError(.fileWriteUnknown) }
        return URL(fileURLWithPath:String(cString:buffer), isDirectory:true)
    }
    init(temporaryParent: @escaping () throws -> URL = ReceiptDemo.systemTemp) {
        self.temporaryParent = temporaryParent
    }

    private func finish(_ message: String, confirmed: [Int:String] = [:]) {
        process = nil
        busy = false
        results = [:]
        if let scratch {
            do { try FileManager.default.removeItem(at:scratch); self.scratch = nil }
            catch { status = "临时样本未清理完成，请重试。"; return }
        }
        results = confirmed
        status = message
    }
    func cancel() {
        if process?.isRunning == true { process?.terminate() }
        if busy || scratch != nil { finish("核对已取消，可重新运行。") }
    }
    @Published private(set) var conflict = false
    func run(_ next: DemoStep, conflict: Bool = false) {
        guard !busy else { return }
        if scratch != nil { cancel(); guard scratch == nil else { return } }
        step = next
        self.conflict = conflict
        results = [:]
        let task = Process(), pipe = Pipe()
        do {
            guard let python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first(where: {
                FileManager.default.isExecutableFile(atPath:$0)
            }) else { status = "需要 Python 3.10+，请查看安装说明。"; return }
            let root = try temporaryParent().appendingPathComponent("ClipLoom-Demo-" + UUID().uuidString, isDirectory:true)
            try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            scratch = root
            let receipt = try next.prepare(in:root,conflict:conflict)
            task.executableURL = URL(fileURLWithPath:python)
            task.currentDirectoryURL = root
            task.environment = ["HOME":root.path, "TMPDIR":root.path, "PATH":"/usr/bin:/bin"]
            task.arguments = ["-I","-B","-u","-S",resources.appendingPathComponent("bili.py").path,
                              "--verify-receipt",receipt.path]
            task.standardInput = FileHandle.nullDevice
            task.standardOutput = pipe
            task.standardError = FileHandle.nullDevice
            try task.run()
        } catch { finish("无法准备示例或启动核对器，请重试。"); return }
        process = task
        busy = true
        status = "正在读取回执中的 \(next.selection.count) 项…"
        DispatchQueue.global(qos:.userInitiated).async {
            let text = String(decoding:pipe.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self)
            task.waitUntilExit()
            DispatchQueue.main.async {
                guard self.process === task else { return }
                guard task.terminationReason == .exit, let rows = next.verdict(text,exit:task.terminationStatus) else {
                    self.finish("核对未完成，未保留部分结果。")
                    return
                }
                let matched = rows.values.filter { $0 == "一致" }.count
                self.finish("一致 \(matched) / \(rows.count) 项 · 临时样本已清理",confirmed:rows)
            }
        }
    }
}

struct DemoPanel: View {
    @State private var showPreview = false
    @ObservedObject var demo: ReceiptDemo
    @Environment(\.colorScheme) private var scheme
    private let mint = Color(red:0.04,green:0.42,blue:0.36)
    private func color(_ status: String?) -> Color {
        guard let status else { return .secondary }
        if status == "一致" { return scheme == .dark ? .mint : mint }
        return scheme == .dark ? .orange : Color(red:0.68,green:0.24,blue:0.06)
    }
    private var next: DemoStep {
        demo.results.isEmpty ? demo.step : DemoStep(rawValue:demo.step.rawValue + 1) ?? .complete
    }
    var body: some View {
        VStack(alignment:.leading,spacing:15) {
            HStack {
                Label("试一次回执核对", systemImage:"checkmark.seal").font(.title2.bold())
                Spacer()
                Text("合成样本 · 本机运行").font(.caption).foregroundColor(.secondary)
            }
            HStack(spacing:6) {
                ForEach(DemoStep.allCases,id:\.rawValue) { choice in
                    Button { demo.run(choice) } label: {
                        Text("\(choice.rawValue + 1)  " + choice.title).font(.callout.weight(.medium))
                            .frame(maxWidth:.infinity).padding(.vertical,8)
                            .background(choice == demo.step ? mint : Color.secondary.opacity(0.09))
                            .foregroundColor(choice == demo.step ? .white : .primary).cornerRadius(8)
                    }.buttonStyle(.plain)
                }
            }.disabled(demo.busy)
            Text(demo.conflict ? "P2 的位置是同名文件夹。试试看，核对器会把它算成缺失吗？" : demo.step.detail).font(.callout).lineSpacing(3).frame(minHeight:36,alignment:.topLeading)
            VStack(spacing:11) {
                ForEach(1...3,id:\.self) { part in
                    let listed = demo.step.selection.contains(part)
                    let value = demo.results[part]
                    HStack(spacing:12) {
                        Image(systemName:"film").foregroundColor(mint)
                        Text("P\(part)").font(.body.bold())
                        Text(listed ? "回执记录  \(64 + part) B" : "未列入回执").foregroundColor(.secondary)
                        Spacer()
                        Text(value ?? (listed ? (demo.busy ? "核对中" : "待核对") : "未检查"))
                            .font(.callout.weight(.semibold)).foregroundColor(color(value))
                            .padding(.vertical,3).padding(.horizontal,9)
                            .background(color(value).opacity(0.09)).cornerRadius(6)
                    }
                    if part != 3 { Divider() }
                }
            }.padding(15).background(Color.secondary.opacity(0.07)).cornerRadius(12)
            HStack {
                if demo.busy { ProgressView().controlSize(.small) }
                Text(demo.status).font(.callout)
                Spacer()
                if demo.busy {
                    Button("取消核对"){ demo.cancel() }
                } else {
                    Button(demo.results.isEmpty ? "开始核对" : next == .complete ? "再来一次" : "下一步 · " + next.title) {
                        demo.run(next)
                    }.buttonStyle(.borderedProminent).tint(mint)
                }
            }
            HStack {
                Text("临时样本 · 不访问归档目录，不修复原件。").font(.caption).foregroundColor(.secondary)
                Spacer()
                if let report = ReceiptPreview(example:demo.results,step:demo.step) {
                    if demo.step == .rescan && !demo.conflict {
                        Button("试试同名文件夹"){ demo.run(.rescan,conflict:true) }
                    }
                    Button("补缺预览"){ showPreview = true }
                        .sheet(isPresented:$showPreview) { PreviewPanel(preview:report) }
                }
            }
        }.onDisappear { demo.cancel() }
    }
}
// MARK: - Archive desk
struct Desk: View {
    @ObservedObject var demo: ReceiptDemo
    @ObservedObject var job: Job
    private var receipts: URL? {
        let folder = job.receiptFolder
        guard let props = try? folder.resourceValues(forKeys:[.isDirectoryKey, .isSymbolicLinkKey]),
              props.isDirectory == true, props.isSymbolicLink == false else { return nil }
        return folder
    }
    @State var mode = CommandLine.arguments.contains("--demo") ? 2 : 0
    @State var copied = false
    @State private var showIssues = false
    @State private var showPreview = false
    private let mint = Color(red:0.04,green:0.42,blue:0.36)
    var body: some View {
        VStack(alignment:.leading,spacing:19) {
            HStack(spacing:10) {
                Image(systemName:"square.stack.3d.up.fill").font(.title).foregroundColor(mint)
                Text("ClipLoom").font(.system(size:25,weight:.bold,design:.rounded))
                Spacer()
                Text("本地归档  /  0.8").font(.caption).foregroundColor(.secondary)
            }
            Picker("平台",selection:$mode) {
                Text("B 站  ·  投稿与单片").tag(0)
                Text("抖音  ·  主页扩展").tag(1)
                Text("离线示例").tag(2)
            }.labelsHidden().pickerStyle(.segmented).disabled(job.busy || demo.busy)
            if mode == 2 {
                DemoPanel(demo:demo)
            } else if mode == 0 {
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
                    if !job.busy, let report = job.preview {
                        Button("补缺预览"){ showPreview = true }
                            .sheet(isPresented:$showPreview) { PreviewPanel(preview:report) }
                    }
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
    let demo = ReceiptDemo()
    var window: NSWindow!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let view = NSHostingController(rootView:Desk(demo:demo,job:job))
        window = NSWindow(contentViewController:view)
        window.styleMask = [.titled,.closable,.miniaturizable]
        window.isReleasedWhenClosed = false
        window.title = "ClipLoom  ·  作品归档"
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps:true)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { demo.cancel(); job.stop() }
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
            let progress = "只读核对 · 1 / 1\n"
            let clean = progress + "仅限此回执 · 一致 1，不符 0，缺失 0，未确认 0"
            let missing = "缺失 · " + DemoStep.name(2) + "\n"
            let summary = "仅限此回执 · 一致 0，不符 0，缺失 1，未确认 0"
            let single = DemoStep.single
            precondition(single.verdict(clean,exit:0) == [2:"一致"])
            precondition(single.verdict(progress + missing + summary,exit:2) == [2:"缺失"])
            precondition(single.verdict(clean,exit:2) == nil)
            precondition(single.verdict(progress,exit:0) == nil)
            precondition(single.verdict(progress + summary,exit:2) == nil)
            precondition(single.verdict(progress + missing + missing + summary,exit:2) == nil)
            precondition(single.verdict(progress + "缺失 · " + DemoStep.name(3) + "\n" + summary,exit:2) == nil)
            precondition(DemoStep.complete.verdict(clean,exit:0) == nil)
            let progressRow = "只读核对 · 1 / 1 · " + DemoStep.name(2)
            let issueRow = "缺失 · " + DemoStep.name(2)
            let oneMissing = [progressRow,issueRow,summary]
            let report = ReceiptPreview(log:oneMissing,exit:2)
            precondition(report?.selected == 1 && report?.review == 0)
            precondition(report?.missing.map { $0.part } == ["P2"])
            precondition(ReceiptPreview(log:oneMissing,exit:0) == nil)
            precondition(ReceiptPreview(log:[progressRow,summary],exit:2) == nil)
            precondition(ReceiptPreview(log:[progressRow,"缺失 · " + DemoStep.name(1),summary],exit:2) == nil)
            print("URL, receipt name, preview and demo verdict checks OK")
            return
        }
        if CommandLine.arguments.contains("--check-demo") {
            let demo = ReceiptDemo()
            defer { demo.cancel() }
            let expected = [[1:"一致",2:"一致",3:"一致"],[2:"一致"],
                            [1:"缺失",2:"一致",3:"不符"],[1:"一致",2:"一致",3:"一致"]]
            for (step, conflict) in DemoStep.allCases.flatMap({ step in
                step == .rescan ? [(step,false),(step,true)] : [(step,false)]
            }) {
                demo.run(step,conflict:conflict)
                let deadline = Date().addingTimeInterval(15)
                while demo.busy && Date() < deadline {
                    RunLoop.current.run(until:Date().addingTimeInterval(0.01))
                }
                var wanted = expected[step.rawValue]
                if conflict { wanted[2] = "未确认" }
                let title = conflict ? "同名文件夹" : step.title
                guard !demo.busy, demo.results == wanted,
                      let report = ReceiptPreview(example:demo.results,step:step),
                      report.selected == wanted.count,
                      report.review == (conflict ? 2 : step == .rescan ? 1 : 0),
                      report.page(0,missingOnly:true).rows.map({ $0.part }) == (step == .rescan ? ["P1"] : []) else {
                    demo.cancel()
                    FileHandle.standardError.write(Data("未通过 · \(title)\n".utf8))
                    exit(1)
                }
                let rows = (1...3).map { "P\($0) " + (demo.results[$0] ?? "未检查") }
                print(title + " · " + rows.joined(separator:" / "))
            }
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
