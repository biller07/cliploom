# ClipLoom · 抖音与 B 站作品归档

[English quick start](#english-quick-start) · [隐私与限制](#隐私与限制) · [离线验证](#离线验证)

把获准保存的作品归档到本地。下次运行会检查文件，缺哪一项就补哪一项。无需配置云服务。

![首次选择本地归档目录的扩展页面](docs/preview.png)

| 入口 | 适用内容 | 重跑时检查什么 |
| --- | --- | --- |
| Chrome 扩展 | 抖音作者主页的视频、图集、实况片段 | 作品 ID、类型、图序、字节数及修改时间 |
| Mac 程序 | B 站 UP 主普通公开投稿、单条视频、分 P | UID、视频编号、分 P、文件存在性和音视频开头可解码性 |

**0.8.0 更新**　Mac 版新增「补缺预览」。核对 B 站回执后，按投稿和分 P 查看每项结果。点「只看缺失」就能把找不到的文件与内容变化、无法读取的文件分开。预览不会重新下载或覆盖原件。抖音扩展仅同步版本号，独立核对页功能不变。

**0.7.0 更新**　抖音扩展增加[中断后的单项核对](#文件已保存清单却没写完怎么办)。三篇合成作品中，第二个文件保存后清单写入失败。旧版重启后留下四份媒体，新版经确认后只保留三份。第二项仍需再次接收。扩展权限、B 站归档流程与独立核对页保持不变。

**0.6.0 更新**　Mac 版新增「离线示例」。只查 P2 得到一致，能说明其他分 P 也完好吗？用四步演示自己验证。抖音扩展功能和独立核对页保持不变。

**0.5.0 更新**　Mac 版可以用已有的 B 站回执在本地核对分 P，列出所有异常。支持 0.4.0 生成的原始回执。抖音扩展功能与独立核对页沿用上一版。

**0.4.0 更新**　抖音扩展增加旧文件只读核对。Mac 程序在生成或复用回执前复查整批文件，成功后可在访达定位该次回执。

[下载独立核对页](https://github.com/biller07/cliploom/releases/download/v0.8.0/ClipLoom-Verify-0.8.0.html) · 用桌面 Chrome 打开，直接体验合成示例，无需登录或安装扩展。

**0.3.0 更新**　抖音扩展为新写入的文件计算 SHA-256，Mac 程序在 B 站归档结束后生成本地 SHA-256 回执。两种清单均可用本机 Receipt Lens 检查。

**0.2.1 更新**　当详情页返回的媒体项比主页少，或实况序号不同，保留已知项目并标成待补。新增三项合成回归测试，覆盖缺项、错位和完整恢复。

## 抖音 · 装一次，主页点一下

1. 下载本仓库源码并解压。在电脑 Chrome 111 或更新版本中打开 `chrome://extensions`，开启开发者模式，选择“加载已解压的扩展程序”，选 **extension** 文件夹。保持该目录位置不变。已装相近功能的旧扩展时，请先停用旧版。
2. 刷新作者主页，点击右下角“归档这位博主”。首次选一个专用本地目录，之后能否直接复用取决于浏览器的授权状态。
3. 保留采集页和进度页。归档完成后，检查作者目录里的作品归档清单。再次运行同一主页可核对并补缺。暂停会等待当前文件写入结束。扫描时若页面要求验证，程序停止本轮，请在原站自行处理。

扩展每次最多向文件写入 512 KiB，分块计算传入的字节摘要。在文件成功关闭且复核长度后才记录完成摘要。日常重跑仍按文件大小和修改时间快速判断，已跳过的旧文件不会补算摘要。若有人改动文件并保留相同长度和时间，重跑可能沿用旧摘要。请对照实际目录校验，单看两次清单无法发现这类改动。若媒体已保存而清单未能提交，请保留清单和同名文件，按下方提示核对。

目录示例中省略了作者短标识。请勿把真实清单上传为问题附件。

```text
作者名_短标识/
  演示作品_1_图001.jpg
  演示作品_1_实况001.mp4
  作品归档清单.json
```

### 文件已保存，清单却没写完怎么办？

![合成色卡在第二项中断后，页面显示核对这一项并继续](docs/recovery.png)

1. 重新打开同一作者的归档。若第 1 版清单中已有待确认的文件，先核对页面上的目录和文件名。点「再次归档」会重新扫描，遇到这个待确认文件仍会停下。
2. 确认有权重新接收这份作品后，点「核对这一项并继续」。扩展会重新检查作者、目录、作品和媒体序号，接收当前这一项，再分块读取本地文件两遍。大小及完整 SHA-256 相同才补写完成记录，随后继续归档。下一项如需确认，会单独提示。
3. 内容不符、待确认文件为空、授权失效或需要验证时，先检查原文件和清单。请勿删除清单或在核对时编辑目录。确认是无用的空占位文件后，可自行先将它移到别处再试。若标题、目录或来源已变，需手动核对。

这一步会用到网络。大小为 N 的待确认文件，成功时需要重新接收约 N 字节、在本机读取约 2N 字节。只能证明文件与本次来源一致。清单丢失或损坏、已有的重复副本均需另行处理。程序会在补记提交前复查清单和文件状态，但不能锁定外部程序，最后检查之后仍可能发生改动。下方的只读核对页不联网，也不会补记。

### 旧文件只读核对

在 Chrome 的扩展管理页打开 ClipLoom 的「扩展程序选项」，也可从进度页的「只读核对已归档文件」进入。已安装的用户替换文件后请重新加载扩展。核对页只在本机运行，不会下载媒体、修复文件或写回清单。

1. 先用内置示例点「开始核对」。展开「雾中灯塔」的实况片段。文件大小和修改时间都没变，完整摘要能发现内容差异。再点「重试所选异常」，观察「潮汐日记」和缺失项有何不同。
2. 核对自己的文件时，点「选择作者目录」，选择直接包含 `作品归档清单.json` 的文件夹。页面先读取清单。本机文件默认都不选，勾选后才会在核对时读取。待写项会跳过，未列入清单的文件不在检查范围内。
3. 只有清单原本有可信 SHA-256 且本次内容和大小都吻合，才显示「历史一致」。没有历史摘要时，新算的摘要只代表本次读取。取消会丢弃本轮结果，重试时只复查仍勾选的异常项。

核对每个稳定文件会读取两遍，每次处理至多 512 KiB。仅支持第 1 版、至多 32 MiB 的清单以及同层文件。核对期间请勿编辑文件。两遍间被改动又恢复、第二遍后才被替换且属性未变的文件仍可能漏检。浏览器仅在选择目录时请求读取授权，单文件工具需要支持目录选择的浏览器。

## B 站 · Mac 程序

在配备 Swift 命令行工具、Python 3.10+ 和 pip 的 Mac 上运行一次构建。脚本从 PyPI 安装锁定版本的依赖到独立的 App 资源目录，调用系统里的 Python。优先寻找 Apple Silicon Homebrew 安装位置，其次是 /usr/local/bin/python3。

```sh
bash mac/build.sh
open build/ClipLoom.app
```

粘贴浏览器地址栏里的完整 HTTPS 空间链接或普通视频链接。空间可选最近 1、5、20 条或全部，默认 5 条。建议初次先试 1 条。视频链接带 `?p=2` 时只取第 2 部分，否则尝试所有分 P。文件存到所选目录的 `UID_数字/` 下，默认从下载目录的 ClipLoom 子文件夹开始。

不识别短链、专享内容、直播或隐藏合集。已有 MP4 的开头音画检测失败会停止，请先把异常文件移到别处，再用同一目录补缺。停止后可以重跑，部分文件能否断点续传取决于上游。程序中的抖音标签提供配套扩展入口。

### 四步体验回执核对

打开 Mac 程序的「离线示例」，点「开始核对」，再点「下一步」。也可以直接选其中一步。无需输入网址、选择文件或登录。

| 操作 | P1 | P2 | P3 |
| --- | --- | --- | --- |
| 完整回执 | 一致 | 一致 | 一致 |
| 只查 P2 | 未检查 | 一致 | 未检查 |
| 核对全部 | 缺失 | 一致 | 不符 |
| 恢复重试 | 一致 | 一致 | 一致 |

| 第 2 步 · 只查 P2 | 第 3 步 · 核对全部 |
| --- | --- |
| ![P2 一致，其余未检查](docs/demo-single.png) | ![P1 缺失，P2 一致，P3 不符](docs/demo-all.png) |

第二步和第三步的样本完全相同。P1 已缺失，P3 改了一个字节，大小和修改时间没变。单选回执只含 P2，切换到完整回执才会发现另外两个问题。最后一步重新生成正确的样本，演示重新核对的结果。

第三步完成后点「补缺预览」，再点「只看缺失」。列表只剩 P1。关闭预览，点「试试同名文件夹」，再开预览。此时 P2 的位置被文件夹占用，结果变成「无法确认」。P1 仍是唯一的缺失项。

每一步都在独立的临时目录里放入合成字节，调用与真实回执相同的核对程序。样本不可播放。示例不读取保存目录，也不会修复真实文件。正常结束或取消时清理临时样本，强制退出可能留下临时目录。构建后可用命令行依次检查四步示例和同名文件夹分支，并验证每一步「只看缺失」的结果。

```sh
build/ClipLoom.app/Contents/MacOS/ClipLoom --check-demo
```

### 不联网复查一份 B 站回执

在 B 站面板点「核对回执…」，选择 `ClipLoom-回执` 中原始的 `UID_数字-摘要前缀.json`。不需要视频链接。程序只核对该回执列出的 MP4，内容在旁边对应的 UID 目录。若回执只列第 1 个分 P，第 2 个分 P 是否还在不影响结论。点「异常列表」查看与回执不符、找不到或不能确认的项目。核对不会发起下载、改写清单或补齐文件。即使在另一个文件夹选择回执，「定位回执」也会指向所选文件，归档目录保持原样。

打开「补缺预览」可逐项查看结果，每页六项。同一投稿的 P2 排在 P10 前。没有分 P 后缀的文件单独标为「无分 P 标记」。普通回执只列本次选中的文件，无从得知完整分 P 数目。只有离线示例知道全部三项，能明确标出「未选择」。

- **缺失** 表示核对时未在指定位置找到文件。确认文件是否移位，以及是否仍有权重新获取。
- **内容不符** 表示大小或摘要发生变化。保留原件再排查。
- **无法确认** 包括同名文件夹、符号链接、读取失败或核对中发生变化。检查文件类型、权限和读写状态后再试。

命令行可运行 `python3 -I -S -B mac/bili.py --verify-receipt "回执文件路径"`。把参数改成 `--preview-receipt` 可在每一行进度中查看本次核对的文件名。两种模式都只需标准库，退出码 0 表示所列文件都匹配，2 表示存在异常，1 表示无法完成核对，130 表示手动中断。保留原始目录关系、文件名和 JSON 格式，仅使用可信的本机回执。摘要前缀用于检查意外改动，无法证明回执来源。上限为 32 MiB。核对无法锁定文件，发现变化请等待文件稳定后重试。

### 如何确认两次保存的内容一致

任务成功结束后点「定位回执」，访达会选中本次 JSON。更换目录、重新启动或任务未完成时，点「历史回执」查看已有记录。若刚生成的文件已移走，按钮只打开所在目录。所选目录中的 `ClipLoom-回执` 保存本次选择范围内的文件名、字节数和 SHA-256，文件名包含作者 UID 与摘要前缀。已存在的 MP4 也会在本地重新读取，每次最多读 1 MiB。对相同文件集合和内容复用旧回执，文件内容或选择范围变化时另存新回执。

生成或复用回执前，程序会再次检查本批每个 MP4 的文件标识、大小和时间戳。如果先完成的分 P 在处理后续分 P 时被替换、移走或修改，检测到变化后会停止，保留已有媒体和历史回执。检查文件后可重跑。这一步只读取文件属性，不会再读一遍全部视频。检查无法锁定整个目录或阻止后续编辑，请尽量避免在归档过程中修改这些文件。

用 [Receipt Lens](https://github.com/biller07/astra-project-lab/tree/main/receipt-lens) 的本地「回执对比」打开两份 JSON。请选同一作者、同一范围。只下载某个分 P 时，未列出的其他分 P 可能只是未选中。两次摘要相同只能证明两次读取的内容一致，不能判断第一次下载是否完整。回执包含本地作品标识，妥善保管，不要公开。

## 隐私与限制

- 只归档自己拥有或获准保存的内容，尊重创作者和平台规则。无上传、遥测或云端后台。遇认证、限流或访问限制请稍后再试。不要提交 Cookie、登录状态、完整分享参数、个人目录名或真实媒体。
- 扩展使用 scripting 读取指定作品页，storage 保存作者与目录名的对应关系。文件夹句柄只保存在本机 IndexedDB。主世界脚本在匹配的抖音页面观察正常加载的数据。媒体请求省略凭据并拒绝跳转。部分只返回跳转的地址会列为待补。清单会保留作者、作品链接和文案，请妥善保管。
- B 站使用 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 与 [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg)。不导入浏览器 Cookie。仅快速检测 MP4 起始音画，抖音侧检查文件头和传输长度。无法据此保证全片完整或穷尽主页。网站结构变化、区域差异或平台限制可能影响可用性。
- 发布内容为源码，不分发预编译应用。MIT 许可覆盖本项目自有代码。各依赖及 FFmpeg 的许可单独适用。此项目为非官方工具，开发过程中使用了 AI 辅助。

## 离线验证

使用 Node 22+。如需测试完整扩展进度页，另装 Playwright 与 Chrome。浏览器测试只使用拦截的模拟响应及临时目录，未装入日常浏览器。

```sh
V4_WIDE=1 node --experimental-vm-modules --test tests/*.test.mjs
node tests/offline.cjs
node tests/recovery-browser.cjs
node tests/build-verify.mjs --build
node tests/verify-browser.cjs
python3 -m venv .venv
.venv/bin/python -m pip install -r mac/requirements.txt
.venv/bin/python -m unittest discover -s mac -p 'test_*.py' -v
```

独立核对页可从已审核的扩展源码重建。执行 `node tests/build-verify.mjs --build`会在 `build/` 生成 `ClipLoom-Verify-0.8.0.html`。仅运行 `node tests/build-verify.mjs` 可核对该文件是否与当前源码一致。

运行 `node tests/recovery-browser.cjs` 可复验三项合成归档。它在两个独立的 Chrome 临时存储区中测试，第一次在补记后检查只有三次媒体写入，第二次在补记过程中改写清单，检查外部修改是否保留。不会打开系统目录选择器。

在合成测试中，两项首次保存、重复归档、删一项补缺和遇验证暂停的新增请求数依次为 **2、0、1、0**。Chrome 将实际写入的两份样本回读并用 Web Crypto 核对摘要。设置 `V4_WIDE=1` 可运行 512 MiB 加 61 字节的长度进位测试。B 站测试会在本机生成音画，模拟传输并真正合并两段分 P。测试结果只说明本地流程的行为。当前版本没有真实账号全量归档的验证结论。

思路参考 [douyin-dl-user-js](https://github.com/zhzLuke96/douyin-dl-user-js) 的主页入口、[F2](https://github.com/Johnserf-Seed/f2) 的分页处理，以及 [BilibiliDown](https://github.com/nICEnnnnnnnLee/BilibiliDown) 的按作者归档思路。若遇问题，请用虚构数据给出平台、版本、操作和预期结果。

## English quick start

ClipLoom is a local archive tool for media you own or have permission to save. Load `extension/` as an unpacked Chrome extension for Douyin profiles. If a local media file was saved but its pending entry never committed, choose 核对这一项并继续 to compare that item with a fresh transfer before updating the receipt. This costs another transfer but avoids writing a second copy when both digests match. On macOS, run `bash mac/build.sh` and open `build/ClipLoom.app` for public Bilibili uploads. Choose 离线示例 for a four-step offline demonstration with synthetic files. To archive your own media, paste a full profile or video URL, select the batch size and start. To check a previous Bilibili batch offline, choose 核对回执… and select its original JSON file. Only the listed files are checked. Choose 补缺预览 and then 只看缺失 to isolate missing files. Mismatches and uncertain results are kept separate. The preview never starts a download or overwrites a file. Open the extension options to verify selected existing files without editing them. The standalone HTML release includes a synthetic demo. Matching the original content requires a trusted historical digest. The interface is in Chinese. Tests use synthetic data. Website changes and access restrictions can prevent downloads.
