(() => {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;right:22px;bottom:82px;z-index:2147483646'
  const root = host.attachShadow({mode:'closed'})
  const button = document.createElement('button')
  button.textContent = '归档这位博主'
  button.style.cssText = 'border:1px solid #ffffff55;border-radius:12px;background:#20212a;color:white;padding:11px 16px;font:600 14px system-ui;cursor:pointer;box-shadow:0 2px 8px #0004'
  button.addEventListener('click', event => {
    if (event.isTrusted) chrome.runtime.sendMessage('archive-profile')
  })
  root.append(button)
  function update() {
    if (/^\/user\/[\w-]+\/?$/.test(location.pathname)) {
      if (!host.isConnected) document.body.append(host)
    } else host.remove()
  }
  update()
  setInterval(update, 1200)
})()
