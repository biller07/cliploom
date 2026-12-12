# ClipLoom · 抖音与 B 站作品归档

[English quick start](#english-quick-start) · [隐私与限制](#隐私与限制) · [离线验证](#离线验证)

把获准保存的作品归档到本地。下次运行会检查文件，缺哪一项就补哪一项。无需配置云服务。

![首次选择本地归档目录的扩展页面](docs/preview.png)

| 入口 | 适用内容 | 重跑时检查什么 |
| --- | --- | --- |
| Chrome 扩展 | 抖音作者主页的视频、图集、实况片段 | 作品 ID、类型、图序、字节数及修改时间 |
| Mac 程序 | B 站 UP 主普通公开投稿、单条视频、分 P | UID、视频编号、分 P、文件存在性和音视频开头可解码性 |

**0.2.1 更新**　当详情页返回的媒体项比主页少，或实况序号不同，保留已知项目并标成待补。新增三项合成回归测试，覆盖缺项、错位和完整恢复。

## 抖音 · 装一次，主页点一下

1. 下载本仓库源码并解压。在电脑 Chrome 111 或更新版本中打开 `chrome://extensions`，开启开发者模式，选择“加载已解压的扩展程序”，选 **extension** 文件夹。保持该目录位置不变。已装相近功能的旧扩展时，请先停用旧版。
2. 刷新作者主页，点击右下角“归档这位博主”。首次选一个专用本地目录，之后能否直接复用取决于浏览器的授权状态。
3. 保留采集页和进度页。归档完成后，检查作者目录里的作品归档清单。再次运行同一主页可核对并补缺。暂停会等待当前文件写入结束。扫描时若页面要求验证，程序停止本轮，请在原站自行处理。

目录示例中省略了作者短标识。请勿把真实清单上传为问题附件。

```text
作者名_短标识/
  演示作品_1_图001.jpg
  演示作品_1_实况001.mp4
  作品归档清单.json
```

## B 站 · Mac 程序

在配备 Swift 命令行工具、Python 3.10+ 和 pip 的 Mac 上运行一次构建。脚本从 PyPI 安装锁定版本的依赖到独立的 App 资源目录，调用系统里的 Python。优先寻找 Apple Silicon Homebrew 安装位置，其次是 /usr/local/bin/python3。

```sh
bash mac/build.sh
open build/ClipLoom.app
```

粘贴浏览器地址栏里的完整 HTTPS 空间链接或普通视频链接。空间可选最近 1、5、20 条或全部，默认 5 条。建议初次先试 1 条。视频链接带 `?p=2` 时只取第 2 部分，否则尝试所有分 P。文件存到所选目录的 `UID_数字/` 下，默认从下载目录的 ClipLoom 子文件夹开始。

不识别短链、专享内容、直播或隐藏合集。已有 MP4 的开头音画检测失败会停止，请先把异常文件移到别处，再用同一目录补缺。停止后可以重跑，部分文件能否断点续传取决于上游。程序中的抖音标签提供配套扩展入口。

## 隐私与限制

- 只归档自己拥有或获准保存的内容，尊重创作者和平台规则。无上传、遥测或云端后台。遇认证、限流或访问限制请稍后再试。不要提交 Cookie、登录状态、完整分享参数、个人目录名或真实媒体。
- 扩展使用 scripting 读取指定作品页，storage 保存作者与目录名的对应关系。文件夹句柄只保存在本机 IndexedDB。主世界脚本在匹配的抖音页面观察正常加载的数据。媒体请求省略凭据并拒绝跳转。部分只返回跳转的地址会列为待补。清单会保留作者、作品链接和文案，请妥善保管。
- B 站使用 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 与 [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg)。不导入浏览器 Cookie。仅快速检测 MP4 起始音画，抖音侧检查文件头和传输长度。无法据此保证全片完整或穷尽主页。网站结构变化、区域差异或平台限制可能影响可用性。
- 发布内容为源码，不分发预编译应用。MIT 许可覆盖本项目自有代码。各依赖及 FFmpeg 的许可单独适用。此项目为非官方工具，开发过程中使用了 AI 辅助。

## 离线验证

使用 Node 22+。如需测试完整扩展进度页，另装 Playwright 与 Chrome。浏览器测试只使用拦截的模拟响应及临时目录，未装入日常浏览器。

```sh
node --experimental-vm-modules --test tests/*.test.mjs
node tests/offline.cjs
python3 -m venv .venv
.venv/bin/python -m pip install -r mac/requirements.txt
.venv/bin/python -m unittest discover -s mac -p 'test_*.py' -v
```

在合成测试中，两项首次保存、重复归档、删一项补缺和遇验证暂停的新增请求数依次为 **2、0、1、0**。B 站测试会在本机生成音画，模拟传输并真正合并两段分 P。测试结果只说明本地流程的行为。当前版本没有真实账号全量归档的验证结论。

思路参考 [douyin-dl-user-js](https://github.com/zhzLuke96/douyin-dl-user-js) 的主页入口、[F2](https://github.com/Johnserf-Seed/f2) 的分页处理，以及 [BilibiliDown](https://github.com/nICEnnnnnnnLee/BilibiliDown) 的按作者归档思路。若遇问题，请用虚构数据给出平台、版本、操作和预期结果。

## English quick start

ClipLoom is a local archive tool for media you own or have permission to save. Load `extension/` as an unpacked Chrome extension for Douyin profiles. On macOS, run `bash mac/build.sh` and open `build/ClipLoom.app` for public Bilibili uploads. Paste a full profile or video URL, select the batch size and start. The interface is in Chinese. Tests use synthetic data. Website changes and access restrictions can prevent downloads.
