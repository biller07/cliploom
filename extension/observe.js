// Retain only the current profile's published pages or the exact open post.
(() => {
  const route = location.pathname.match(/^\/(user|video|note)\/([\w-]+)\/?$/)
  if (!route) return
  const [, kind, target] = route
  const pages = new Map()
  const posts = new Map()
  let detail = null
  let rejected = 0
  function addresses(obj) {
    const values = Array.isArray(obj) ? obj : obj?.url_list || obj?.urlList || []
    return values.map(v => typeof v === 'string' ? v : v?.src || v?.url).filter(s => typeof s === 'string')
      .map(s => s.startsWith('//') ? 'https:' + s : s)
  }
  function item(type, index, ...objects) {
    return {type, index, urls: [...new Set(objects.flatMap(addresses))]}
  }
  function normalize(p) {
    const id = p?.aweme_id ?? p?.awemeId
    if (typeof id !== 'string' || !/^\d+$/.test(id)) return null
    const author = p.author || p.authorInfo
    const owner = author?.sec_uid || author?.secUid || author?.secUserId
    const imgs = p.images || p.image_post_info?.images || p.imagePostInfo?.images
    const media = []
    const play = v => v?.play_addr || v?.playAddr
    if (Array.isArray(imgs) && imgs.length) {
      imgs.forEach((img, n) => {
        media.push(item('photo', n + 1, img?.origin_image, img, img?.display_image, img?.displayImage))
        if ((img?.video && Object.keys(img.video).length) || Number(img?.is_live_photo || img?.isLivePhoto) === 1)
          media.push(item('live', n + 1, play(img?.video), img?.video?.download_addr))
      })
    } else if (![2, 68].includes(Number(p.aweme_type ?? p.awemeType))) {
      media.push(item('video', 1, play(p.video), p.video?.download_addr, p.video?.downloadAddr))
    }
    return {id, owner, nickname: author?.nickname, title: p.desc || '', media}
  }
  function endpoint(raw) {
    try {
      const u = new URL(raw, location.href)
      if (u.origin !== location.origin) return null
      if (kind === 'user' && u.pathname === '/aweme/v1/web/aweme/post/' && u.searchParams.get('sec_user_id') === target) return u
      if (kind !== 'user' && u.pathname === '/aweme/v1/web/aweme/detail/' && u.searchParams.get('aweme_id') === target) return u
    } catch {}
    return null
  }
  function ingest(u, d) {
    if (!d || Number(d.status_code) !== 0) return
    if (kind !== 'user') {
      const p = normalize(d.aweme_detail)
      if (p?.id === target) detail = p
      return
    }
    if (!Array.isArray(d.aweme_list)) return
    for (const raw of d.aweme_list) {
      const p = normalize(raw)
      if (p && p.owner === target) posts.set(p.id, p)
      else rejected++
    }
    const cursor = u.searchParams.get('max_cursor') || '0'
    pages.set(cursor, {next: String(d.max_cursor), last: [0,false,'0'].includes(d.has_more)})
  }
  const nativeFetch = window.fetch
  window.fetch = function(input, ...options) {
    const pending = nativeFetch.call(this, input, ...options)
    const u = endpoint(input?.url || input)
    if (u) pending.then(r => r.clone().json()).then(d => ingest(u,d)).catch(() => {})
    return pending
  }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    const u = endpoint(url)
    if (u) this.addEventListener('load', () => {
      try { ingest(u, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)) } catch {}
    }, {once:true})
    return open.call(this, method, url, ...args)
  }
  function chainEnded() {
    const seen = new Set()
    let cursor = '0'
    while (pages.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor)
      const p = pages.get(cursor)
      if (p.last) return true
      cursor = p.next
    }
    return false
  }
  function embeddedDetail() {
    const stack = [window._ROUTER_DATA, window.__INITIAL_STATE__]
    for (const el of document.querySelectorAll('script#RENDER_DATA, script[type="application/json"]')) {
      try {
        const s = el.textContent.trim()
        stack.push(JSON.parse(s.startsWith('%') ? decodeURIComponent(s) : s))
      } catch {}
    }
    const seen = new WeakSet()
    while (stack.length) {
      const p = stack.pop()
      if (!p || typeof p !== 'object' || seen.has(p)) continue
      seen.add(p)
      if ((p.aweme_id || p.awemeId) === target && p.author) {
        const result = normalize(p)
        if (result?.owner && result.media.some(m => m.urls.length)) return result
      }
      for (const [key, v] of Object.entries(p)) {
        if (typeof v === 'object' && !/comment|recommend|related/i.test(key)) stack.push(v)
      }
    }
    return null
  }
  // A server-rendered first page can predate the first pagination response.
  // Read the exact linked post from its rendered card's component properties.
  function cardRecord(node, id) {
    const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
    let fiber = node[key]
    for (let level=0; fiber && level<18; level++, fiber=fiber.return) {
      const props = fiber.memoizedProps
      if (!props || typeof props !== 'object') continue
      const queue = [props]
      for (let i=0; i<queue.length && i<60; i++) {
        const v = queue[i]
        if ((v.awemeId || v.aweme_id) === id) {
          const p = normalize(v)
          if (p?.owner && p.media.some(m => m.urls.length)) return p
        }
        for (const [k,x] of Object.entries(v))
          if (x && typeof x === 'object' && !Array.isArray(x) && !x.nodeType &&
            /^(?:item|data|info|record|aweme|videoInfo|videoData|awemeInfo|awemeDetail|awemeData|itemData|itemInfo|note|post|detail)$/i.test(k)) queue.push(x)
      }
    }
    return null
  }
  const cards = new Map()
  function snapshot(command) {
    if (location.pathname !== route.input) return {changed:true}
    const blocked = /安全验证|验证码中间页/.test(document.title) ||
      [...document.querySelectorAll('iframe[src*="captcha"], #captcha_container')].some(el => {
        const box = el.getBoundingClientRect()
        if (box.width < 140 || box.height < 75) return false
        const x = box.x + box.width/2, y = box.y + box.height/2
        const top = document.elementFromPoint(x,y)
        return top && (top === el || el.contains(top))
      }) ||
      /请完成下列验证后继续|请完成安全验证/.test(document.body?.innerText?.slice(0,1800) || '')
    if (kind !== 'user') return {blocked, detail: detail || embeddedDetail()}
    const feed = document.querySelector('[data-e2e="user-post-list"]')
    let end = false
    if (feed) {
      for (const a of feed.querySelectorAll('a[href]')) {
        const u = new URL(a.href, location.href)
        const m = u.pathname.match(/^\/(video|note)\/(\d+)\/?$/)
        if (u.origin === location.origin && m) {
          cards.set(m[2], m[1])
          if (!posts.has(m[2])) {
            const p = cardRecord(a,m[2])
            if (p?.owner === target) posts.set(p.id,p)
          }
        }
      }
      end = /^(?:暂时没有更多了|没有更多(?:作品)?了|没有更多内容了)$/m.test(feed.innerText.trim())
    }
    let scrollTop = 0
    if (command === 'scroll' && !blocked) {
      let scroller = feed
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 6 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
      scroller ||= document.scrollingElement
      scrollTop = scroller?.scrollTop || 0
      scroller?.scrollBy(0, Math.max(500, scroller.clientHeight * 0.9))
    }
    const count = document.querySelector('#semiTabpost [data-e2e="user-tab-count"]')?.textContent ||
      document.querySelector('#semiTabpost')?.textContent.match(/作品\s*(\d+)\s*$/)?.[1]
    return {blocked, scrollTop, end: chainEnded() || end, rejected, pages: pages.size, count,
      size: posts.size, cardCount: cards.size, nickname: document.querySelector('[data-e2e="user-info"] h1, [data-e2e="user-title"]')?.innerText,
      ...(command === 'collect' ? {posts:[...posts.values()], cards:[...cards]} : {})}
  }
  Object.defineProperty(window, '__dyLocalArchiveRead', {value: snapshot})
})()
