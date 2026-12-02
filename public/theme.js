// Run before styles load so the first paint uses the user's preferred theme.
;(() => {
  const key = 'trackline.theme'
  const modes = ['system', 'light', 'dark']
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  let preference = 'system'
  const readPreference = () => {
    try { return modes.includes(localStorage.getItem(key)) ? localStorage.getItem(key) : 'system' }
    catch { return 'system' }
  }
  const icons = {
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    dark: '<path d="M20.5 13A9 9 0 0 1 11 3.5 9 9 0 1 0 20.5 13Z"/>',
  }
  const apply = () => {
    const resolved = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#12131e' : '#f7f7fc')
    const toggle = document.getElementById('theme-toggle')
    if (toggle) {
      toggle.querySelector('svg').innerHTML = icons[resolved === 'dark' ? 'light' : 'dark']
      toggle.setAttribute('aria-checked', String(resolved === 'dark'))
      toggle.title = `Switch to ${resolved === 'dark' ? 'light' : 'dark'} theme`
    }
  }
  preference = readPreference()
  apply()
  media.addEventListener('change', () => { if (preference === 'system') apply() })
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) { preference = readPreference(); apply() }
  })
  document.addEventListener('DOMContentLoaded', () => {
    apply()
    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
      try { localStorage.setItem(key, preference) } catch { /* Still works for this visit when storage is unavailable. */ }
      apply()
    })
  }, { once: true })
})()
