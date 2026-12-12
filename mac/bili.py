"""ClipLoom: archive authorized, public Bilibili uploads on the local Mac."""
from __future__ import annotations

import argparse
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

# Set before importing yt-dlp. No CLI configuration or user plugins are read.
os.environ['YTDLP_NO_PLUGINS'] = '1'
os.environ.pop('FFREPORT', None)
UID = r'[1-9][0-9]{0,19}'
BV = r'BV[A-Za-z0-9]{10}'
PART = r'[1-9][0-9]{0,5}'
BLOCKED = '平台要求验证或限制请求，已停止。请稍后再试。'
PRIVATE = '内容受限、需要登录或仅支持试看，已停止。'
INVALID = '请用完整的 B 站 HTTPS 投稿或视频链接，检查分 P 编号。'


class Stop(Exception):
    """Only fixed, non-sensitive messages may be surfaced to the UI."""


def canonical(raw):
    if not isinstance(raw, str) or len(raw) > 8192 or re.search(r'[\x00-\x20\\]', raw):
        raise Stop(INVALID)
    try:
        url = urlsplit(raw)
        params = parse_qs(url.query, keep_blank_values=True, max_num_fields=100)
    except ValueError:
        raise Stop(INVALID) from None
    if url.scheme == 'https':
        if url.netloc == 'space.bilibili.com':
            m = re.fullmatch(fr'/({UID})(?:/(?:upload/)?video)?/?', url.path)
            if m:
                return f'https://space.bilibili.com/{m[1]}/upload/video', m[1]
        if url.netloc in ('www.bilibili.com', 'bilibili.com'):
            m = re.fullmatch(fr'/video/({BV}|av{UID})/?', url.path)
            pages = params.get('p', [])
            if m and (not pages or len(pages) == 1 and re.fullmatch(PART, pages[0])):
                return 'https://www.bilibili.com/video/' + m[1] + (
                    '?p=' + pages[0] if pages else ''), None
    raise Stop(INVALID)


def restriction(text):
    msg = str(text).lower()
    if any(token in msg for token in ('captcha', '验证', '风控', 'rate limit', 'too many requests',
                                      'blocked by server', 'rejected by server', '401', '403', '412', '429', '352')):
        return BLOCKED
    if any(token in msg for token in ('supporter-only', 'preview will', '试看', 'login required',
                                      'sign in to', 'geo-restricted', 'private video')):
        return PRIVATE


class Quiet:
    def debug(self, _message):
        pass

    error = debug

    def warning(self, message):
        problem = restriction(message)
        if problem:
            raise Stop(problem)
        if 'anthology' in message.lower():
            raise Stop('分 P 清单读取失败，暂不将首段当成完整投稿。')


def environment():
    try:
        import imageio_ffmpeg
        from yt_dlp import YoutubeDL
        from yt_dlp.postprocessor.ffmpeg import FFmpegMergerPP
        binary_dir = Path(imageio_ffmpeg.__file__).resolve().parent / 'binaries'
        ffmpeg = next(f for f in binary_dir.glob('ffmpeg-*') if f.is_file() and os.access(f, os.X_OK))
        with YoutubeDL(options(ffmpeg)) as ydl:
            if not FFmpegMergerPP(ydl).available:
                raise Stop('FFmpeg 无法运行，请检查应用安装。')
            for url, name in [('https://space.bilibili.com/1/upload/video', 'BilibiliSpaceVideo'),
                              ('https://www.bilibili.com/video/BV1234567890', 'BiliBili')]:
                if not ydl.get_info_extractor(name).suitable(url):
                    raise Stop('当前解析器不支持投稿与视频，请更新应用。')
    except (ImportError, StopIteration, OSError):
        raise Stop('请检查 Python、yt-dlp 和随附的 FFmpeg 是否完整。') from None
    return YoutubeDL, ffmpeg


def options(ffmpeg):
    return dict(quiet=True, noprogress=True, logger=Quiet(), cachedir=False,
                allowed_extractors=['BiliBili', 'BilibiliSpaceVideo'],
                geo_bypass=False, proxy='', socket_timeout=25, retries=0,
                extractor_retries=0, fragment_retries=0, skip_unavailable_fragments=False,
                ffmpeg_location=str(ffmpeg), continuedl=True, overwrites=False,
                format='bv[ext=mp4]+ba[ext=m4a]/bv[ext=mp4]+ba[ext=mp4]/b[ext=mp4]',
                merge_output_format='mp4', sleep_interval_requests=.7)


def extract(client, url, key='BiliBili'):
    info = client.extract_info(url, ie_key=key, download=False, process=False)
    if not isinstance(info, dict):
        raise Stop('无法读取公开投稿，请检查链接。')
    return info


def uploads(client, url, uid, limit):
    if uid is None:
        yield url
        return
    listing = extract(client, url, 'BilibiliSpaceVideo')
    if listing.get('id') != uid or listing.get('_type') != 'playlist':
        raise Stop('空间与投稿列表不匹配。')
    seen = set()
    for entry in listing['entries']:
        if entry.get('ie_key') != 'BiliBili':
            print('略过非直接投稿的合集。')
            continue
        item, owner = canonical(entry.get('url'))
        if owner or '?' in item:
            raise Stop('空间返回了非单片链接，已停止。')
        if item in seen:
            continue
        seen.add(item)
        yield item
        if limit and len(seen) >= limit:
            break


def parts(client, url):
    info = extract(client, url)
    if info.get('_type') != 'playlist':
        yield url, info
        return
    vid = str(info.get('id'))
    if '?' in url or not re.fullmatch(BV, vid):
        raise Stop('无法识别该投稿的分 P 清单。')
    if '/video/BV' in url and not url.endswith('/' + vid):
        raise Stop('分 P 清单与投稿不匹配。')
    found = False
    for i, entry in enumerate(info['entries'], 1):
        target, owner = canonical(entry.get('url'))
        if owner or target != f'https://www.bilibili.com/video/{vid}?p={i}':
            raise Stop('分 P 不连续或非普通视频，已停止。')
        found = True
        yield target, extract(client, target)
    if not found:
        raise Stop('分 P 清单为空。')


def validate(info, url, owner):
    if info.get('_type', 'video') != 'video' or info.get('extractor_key') != 'BiliBili':
        raise Stop('仅支持普通公开视频，不跟随其他类型的跳转。')
    if info.get('availability') not in (None, 'public') or info.get('is_live'):
        raise Stop(PRIVATE)
    uid, vid = str(info.get('uploader_id')), str(info.get('id'))
    if not re.fullmatch(UID, uid) or owner and owner != uid:
        raise Stop('作者 UID 失效或与指定空间不匹配。')
    source, _, part = url.rpartition('/')[2].partition('?p=')
    suffix = '_p' + part if part else ''
    if not re.fullmatch(BV + suffix, vid) or source.startswith('BV') and vid != source + suffix:
        raise Stop('视频编号或分 P 不匹配。')
    allowed = []
    for fmt in info.get('formats') or []:
        media = urlsplit(fmt.get('url') or '')
        if (media.scheme == 'https' and media.username is None and media.password is None
                and media.port in (None, 443) and media.hostname
                and media.hostname.endswith(('.bilivideo.com', '.bilivideo.cn', '.bilibili.com', '.hdslb.com'))
                and not fmt.get('fragments') and not fmt.get('has_drm')
                and fmt.get('protocol') in (None, 'https')
                and fmt.get('ext') in ('m4a', 'mp4', None)
                and re.fullmatch('[0-9A-Za-z_-]{1,48}', str(fmt.get('format_id', 'auto')))):
            allowed.append(fmt)
    if not allowed:
        raise Stop('未找到支持的公开音视频流，已停止。')
    info['formats'] = allowed
    return uid, vid


def verify(ffmpeg, path):
    """Quick decode test of both streams, not a full playback validation."""
    if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
        raise Stop('没有完整的本地 MP4 文件。')
    result = subprocess.run(
        [str(ffmpeg), '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
         '-f', 'mov', '-i', str(path), '-map', '0:v:0', '-map', '0:a:0',
         '-t', '0.2', '-f', 'null', '-'],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        timeout=40, check=False)
    if result.returncode:
        raise Stop('音画验证失败，文件保留。请检查后移走异常文件再重试。')


RECEIPTS = 'ClipLoom-回执'
CHUNK = 1024 * 1024
CHANGED = '本次选择的文件已更改或不可用，未确认本次回执。请检查后重试。'


def signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def media_stamp(path):
    """Local identity only. Never serialize the stamp or the parent path."""
    try:
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and not path.parent.is_symlink():
            return signature(info)
    except OSError:
        pass
    raise Stop(CHANGED)


def file_record(path, expected=None):
    """Hash the final MP4 in bounded chunks, including on a local rerun."""
    if expected is None:
        expected = media_stamp(path)
    digest = hashlib.sha256()
    size = 0
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        if signature(os.fstat(stream.fileno())) != expected:
            raise Stop(CHANGED)
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
            size += len(chunk)
        end = os.fstat(stream.fileno())
    if not size or size != end.st_size or not expected == signature(end) == media_stamp(path):
        raise Stop(CHANGED)
    return {'name': path.name, 'bytes': size, 'sha256': digest.hexdigest()}


def save_receipt(root, uid, records, *, recheck=None):
    """Publish only a complete selection. Caller holds the archive lock."""
    if not records or not re.fullmatch(UID, uid):
        raise Stop('没有可生成回执的已验证文件。')
    ordered = [records[key] for key in sorted(records)]
    data = (json.dumps({'version': 1, 'files': ordered}, indent=2) + '\n').encode('utf-8')
    suffix = hashlib.sha256(data).hexdigest()[:20]
    folder = root / RECEIPTS
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
        raise Stop('回执目录不可用，媒体已保留。')
    folder.mkdir(mode=0o700, exist_ok=True)
    output = folder / f'UID_{uid}-{suffix}.json'
    if output.is_symlink() or output.exists():
        if (not output.is_symlink() and output.is_file() and output.stat().st_size == len(data)
                and output.read_bytes() == data):
            if recheck is not None:
                recheck()
            return output
        raise Stop('回执文件存在冲突，原件和媒体均已保留。')
    # Keep a partial write out of the set of readable JSON snapshots.
    pending = None
    try:
        with tempfile.NamedTemporaryFile(dir=folder, prefix='.pending-', delete=False) as stream:
            pending = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if recheck is not None:
            recheck()
        os.replace(pending, output)
    finally:
        if pending:
            pending.unlink(missing_ok=True)
    return output


def inspect_receipt(receipt, *, preview=False):
    """Check exactly one native receipt against its adjacent UID directory offline."""
    invalid = '请选择原始 ClipLoom-回执目录中未经改名或修改的 B 站回执。'
    receipt = Path(receipt).absolute()
    match = re.fullmatch(fr'UID_({UID})-([0-9a-f]{{20}})\.json', receipt.name)
    if not match or receipt.parent.name != RECEIPTS or receipt.parent.is_symlink():
        raise Stop(invalid)
    limit = 32 * 1024 * 1024
    original = media_stamp(receipt)
    with os.fdopen(os.open(receipt, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        if signature(os.fstat(source.fileno())) != original:
            raise Stop(CHANGED)
        raw = source.read(limit + 1)
    if len(raw) > limit or hashlib.sha256(raw).hexdigest()[:20] != match[2]:
        raise Stop(invalid)
    try:
        payload = json.loads(raw.decode('utf-8'))
        # Native snapshots use one deterministic layout, with no repeated keys.
        if (type(payload) is not dict or set(payload) != {'version', 'files'}
                or type(payload['version']) is not int or payload['version'] != 1
                or type(payload['files']) is not list or not payload['files']
                or raw != (json.dumps(payload, indent=2) + '\n').encode()):
            raise Stop(invalid)
        names = set()
        for item in payload['files']:
            if (type(item) is not dict or set(item) != {'name', 'bytes', 'sha256'}
                    or type(item['name']) is not str
                    or not re.fullmatch(fr'{BV}(?:_p{PART})?\.mp4', item['name'])
                    or item['name'].casefold() in names
                    or type(item['bytes']) is not int or item['bytes'] <= 0
                    or type(item['sha256']) is not str or not re.fullmatch('[0-9a-f]{64}', item['sha256'])):
                raise Stop(invalid)
            names.add(item['name'].casefold())
    except (ValueError, RecursionError):
        raise Stop(invalid) from None
    folder = receipt.parent.parent / ('UID_' + match[1])
    if folder.is_symlink() or not folder.is_dir():
        raise Stop('找不到对应的普通 UID 目录，请检查归档位置。')
    directory_stamp = signature(folder.lstat())[:2]
    rows, stamps = {}, {}
    for number, item in enumerate(payload['files'], 1):
        name = item['name']
        path = folder / name
        print(f'只读核对 · {number} / {len(names)}' + (f' · {name}' if preview else ''))
        try:
            info = path.lstat()
        except FileNotFoundError:
            rows[name] = '缺失'
            stamps[path] = None
            continue
        except OSError:
            rows[name] = '未确认'
            continue
        if not stat.S_ISREG(info.st_mode) or folder.is_symlink():
            rows[name] = '未确认'
            continue
        try:
            stamps[path] = signature(info)
            if info.st_size != item['bytes']:
                rows[name] = '不符'
            else:
                rows[name] = '一致' if file_record(path, stamps[path]) == item else '不符'
        except (OSError, Stop):
            rows[name] = '未确认'
    for path, stamp in stamps.items():
        try:
            if signature(path.lstat()) != stamp:
                rows[path.name] = '未确认'
        except FileNotFoundError:
            if stamp is not None:
                rows[path.name] = '未确认'
        except OSError:
            rows[path.name] = '未确认'
    if media_stamp(receipt) != original or signature(folder.lstat())[:2] != directory_stamp:
        raise Stop('核对期间回执或目录已变化，请等待文件稳定后重试。')
    return rows


def check_local(receipt, *, preview=False):
    rows = inspect_receipt(receipt, preview=preview)
    for name, result in rows.items():
        if result != '一致':
            print(f'{result} · {name}')
    totals = {label: 0 for label in ('一致', '不符', '缺失', '未确认')}
    for result in rows.values():
        totals[result] += 1
    print('仅限此回执 · ' + '，'.join(f'{key} {count}' for key, count in totals.items()))
    return 0 if totals['一致'] == len(rows) else 2


class Downloads:
    def __init__(self, root, ffmpeg, driver):
        self.root = root
        self.ffmpeg = ffmpeg
        self.driver = driver
        self.client = None
        self.added = self.skipped = 0
        self.records = {}
        self.stamps = {}
        self.last = 0

    def progress(self, data):
        if data['status'] == 'finished':
            print('媒体流已接收，正在处理。')
        elif data['status'] == 'downloading' and time.monotonic() - self.last >= 2:
            self.last = time.monotonic()
            done = data.get('downloaded_bytes') or 0
            total = data.get('total_bytes') or data.get('total_bytes_estimate')
            label = f'{min(100, done*100/total):.0f}%' if total else f'{done/1048576:.1f} MiB'
            print('接收中 ' + label)

    def check_file(self, filename):
        if Path(filename) != self.target:
            raise Stop('输出路径异常，已停止。')
        stamp = media_stamp(self.target)
        verify(self.ffmpeg, self.target)
        if stamp != media_stamp(self.target):
            raise Stop(CHANGED)
        self.checked = stamp

    def recheck_selection(self):
        # Earlier parts may change while a later upload is being processed.
        for path, stamp in self.stamps.items():
            if media_stamp(path) != stamp:
                raise Stop(CHANGED)

    def save(self, info, uid, vid):
        folder = self.root / ('UID_' + uid)
        if self.client is None:
            folder.mkdir(exist_ok=True)
            if folder.is_symlink() or any(p.is_symlink() for p in folder.iterdir()):
                raise Stop('归档目录含链接，请改选普通文件夹。')
            opts = options(self.ffmpeg)
            opts.update(paths={'home': str(folder)}, outtmpl='%(id)s.%(ext)s',
                        download_archive=str(folder / '.cliploom-archive'),
                        progress_hooks=[self.progress], post_hooks=[self.check_file])
            self.client = self.driver(opts)
        self.target = folder / (vid + '.mp4')
        self.checked = None
        if self.target.exists():
            self.check_file(self.target)
            if not self.client.in_download_archive(info):
                self.client.record_download_archive(info)
            self.skipped += 1
            print(f'已存在，音画初检通过 · {vid}')
        else:
            # A receipt alone is not proof that the local file still exists.
            from yt_dlp.utils import make_archive_id
            self.client.archive.discard(make_archive_id('BiliBili', vid))
            self.client.process_ie_result(info, download=True)
            if not self.checked or not self.client.in_download_archive(info):
                raise Stop('未确认合并和归档记录，已停止。')
            self.added += 1
            print(f'音画初检通过 · {vid}')
        print('正在计算本地文件 SHA-256。')
        self.records[self.target.name] = file_record(self.target, self.checked)
        self.stamps[self.target] = self.checked

    def close(self):
        if self.client is not None:
            self.client.close()


def archive(raw, output, limit, driver, ffmpeg):
    url, uid = canonical(raw)
    root = Path(output).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(root / '.cliploom.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'rb+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Stop('该目录正在归档，请等待当前任务结束。') from None
        batch = Downloads(root, ffmpeg, driver)
        try:
            with driver(options(ffmpeg)) as client:
                owner = uid
                for i, upload in enumerate(uploads(client, url, uid, limit), 1):
                    print(f'正在读取第 {i} 条投稿。')
                    for target, info in parts(client, upload):
                        owner, vid = validate(info, target, owner)
                        batch.save(info, owner, vid)
            if not batch.added + batch.skipped:
                raise Stop('未找到可归档的普通公开投稿。')
        finally:
            batch.close()
        saved = save_receipt(root, owner, batch.records, recheck=batch.recheck_selection)
        print(f'本次回执 · {RECEIPTS}/{saved.name}')
        print(f'完成 · 新增 {batch.added} 个，已有 {batch.skipped} 个。')


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Stop('参数错误。核对时只传入回执，归档时提供链接、目录及非负整数数量。')


def main(argv=None):
    verifying = False
    try:
        parser = Parser(allow_abbrev=False)
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument('--check', action='store_true')
        mode.add_argument('--url')
        mode.add_argument('--verify-receipt')
        mode.add_argument('--preview-receipt')
        parser.add_argument('--output')
        parser.add_argument('--limit', type=int)
        args = parser.parse_args(argv)
        preview = args.preview_receipt is not None
        receipt = args.preview_receipt if preview else args.verify_receipt
        verifying = receipt is not None
        if verifying:
            if args.output is not None or args.limit is not None or not receipt:
                raise Stop('只读核对只需选择一份回执。')
            return check_local(receipt, preview=preview)
        if args.check:
            environment()
            print('环境正常 · 投稿、视频解析器和 FFmpeg 均可用。')
            return 0
        limit = 5 if args.limit is None else args.limit
        if not args.output or not args.url or limit < 0:
            parser.error('')
        canonical(args.url)
        archive(args.url, args.output, limit, *environment())
        return 0
    except Stop as exc:
        print(str(exc))
    except KeyboardInterrupt:
        print('已取消核对，未生成最终结果。' if verifying else '已停止，可使用相同目录及链接继续。')
        return 130
    except OSError as exc:
        print('磁盘空间不足。' if exc.errno == errno.ENOSPC else '无法访问文件，请检查保存位置和权限。')
    except Exception as exc:
        print(restriction(exc) or '公开内容解析或合并失败。请检查网络、公开状态和应用版本。')
    return 1


if __name__ == '__main__':
    sys.exit(main())
