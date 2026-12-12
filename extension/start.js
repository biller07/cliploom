async function start(tab) {
  const url = new URL(tab.url || 'about:blank')
  const id = url.origin === 'https://www.douyin.com' && url.pathname.match(/^\/user\/([\w-]+)\/?$/)?.[1]
  if (!id) return chrome.tabs.create({url:chrome.runtime.getURL('help.html')})
  const archive = chrome.runtime.getURL('archive.html') + '#' + id
  const [existing] = await chrome.tabs.query({url: chrome.runtime.getURL('archive.html') + '*'})
    .then(tabs => tabs.filter(t => t.url === archive))
  if (existing) {
    await chrome.tabs.update(existing.id, {active:true})
    await chrome.runtime.sendMessage({action:'resume-author', owner:id}).catch(() => {})
    return
  }
  return chrome.tabs.create({url: archive, openerTabId: tab.id})
}
chrome.action.onClicked.addListener(start)
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg === 'archive-profile' && sender.frameId === 0 && sender.tab) start(sender.tab)
})
