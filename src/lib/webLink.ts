import { invoke } from '@tauri-apps/api/core'

// Keep the desktop WebView on the app, including on auxiliary clicks.
export async function openWebLink(event: MouseEvent, link: HTMLAnchorElement) {
  event.preventDefault()
  if (event.type === 'click' && /^https?:\/\//i.test(link.href)) {
    await invoke('open_link', { url: link.href })
  }
}
