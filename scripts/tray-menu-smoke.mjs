// Windows: node scripts/tray-menu-smoke.mjs [path-to-ccg.exe] [--events-only]
// --events-only skips Win32 and checks the WebView's tray-action handlers.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { desktopSmoke } from './desktop-smoke.mjs'

const eventsOnly = process.argv.includes('--events-only')
if (process.argv[2] === '--events-only') process.argv.splice(2, 1)
const executable = realpathSync.native(process.argv[2] || 'src-tauri/target/release/ccg.exe')

// Only inspect the popup belonging to this WebView's nonce-tagged window.
// Post to individual HWNDs. Never synthesize a global mouse or keyboard event.
const inspect = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class TrayProbe {
    delegate bool Visit(IntPtr hwnd, IntPtr data);
    [DllImport("user32")] static extern IntPtr FindWindowW(IntPtr cls, [MarshalAs(UnmanagedType.LPWStr)] string title);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32")] static extern bool EnumThreadWindows(uint thread, Visit visit, IntPtr data);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32")] static extern bool PostMessageW(IntPtr hwnd, uint msg, int w, int l);
    [DllImport("user32")] static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint msg, int w, int l, uint flags, uint timeout, out IntPtr value);
    [DllImport("user32")] static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32")] static extern uint GetMenuItemID(IntPtr menu, int index);
    [DllImport("user32")] static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu, uint item, StringBuilder text, int length, uint flags);

    static uint pid, thread;
    static bool Owns(IntPtr hwnd) {
        uint id;
        return hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out id) == thread && id == pid;
    }
    static IntPtr Popup() {
        IntPtr popup = IntPtr.Zero;
        EnumThreadWindows(thread, (hwnd, data) => {
            var name = new StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            if (Owns(hwnd) && name.ToString() == "#32768") popup = hwnd;
            return popup == IntPtr.Zero;
        }, IntPtr.Zero);
        return popup;
    }
    static void Post(IntPtr hwnd, uint msg, int w, int l) {
        if (!Owns(hwnd) || !PostMessageW(hwnd, msg, w, l))
            throw new Exception("Isolated window unavailable before message " + msg + "/" + w + " for window " + hwnd);
    }
    public static object Run(string nonce, string exe, int target) {
        IntPtr owner = FindWindowW(IntPtr.Zero, nonce);
        thread = GetWindowThreadProcessId(owner, out pid);
        if (thread == 0 || pid == 0 || !String.Equals(
            Process.GetProcessById((int)pid).MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase))
            throw new Exception("No matching test process");
        if (Popup() != IntPtr.Zero) throw new Exception("A popup is already open");
        Post(owner, 0x8434, 0, 0x1007b); // tray.rs CALLBACK, icon 1 + WM_CONTEXTMENU
        try {
            IntPtr popup = IntPtr.Zero, menu = IntPtr.Zero;
            for (int i=0; i<100; ++i) {
                popup = Popup();
                if (Owns(popup) && SendMessageTimeoutW(popup, 0x01e1, 0, 0, 2, 200, out menu) != IntPtr.Zero
                    && GetMenuItemCount(menu) > 0) break; // MN_GETHMENU
                Thread.Sleep(15);
            }
            if (!Owns(popup) || GetMenuItemCount(menu) < 8) throw new Exception("No native CCG menu");
            var rows = new List<object>();
            var items = new List<int>();
            bool selectable = false;
            for (int i=0; i<GetMenuItemCount(menu); ++i) {
                uint state = GetMenuState(menu, (uint)i, 0x400); // MF_BYPOSITION
                if ((state & 0x800) != 0) continue; // separator
                int id = (int)GetMenuItemID(menu, i);
                var label = new StringBuilder(256);
                if (GetMenuString(menu, (uint)i, label, label.Capacity, 0x400) == 0)
                    throw new Exception("Unreadable menu label");
                bool disabled = (state & 3) != 0;
                rows.Add(new { id, text = label.ToString(), marked = (state & 8) != 0, disabled });
                items.Add(id);
                if (!disabled && id == target) selectable = true;
            }
            if (target == 2 || !selectable) throw new Exception("Refusing unavailable action");
            // Windows may highlight disabled items. Follow the actual highlight.
            int current = -1;
            for (int i=0; i<items.Count && current != target; ++i) {
                Post(popup, 0x100, i == 0 ? 0x24 : 0x28, 1);
                int previous = current;
                for (int j=0; j<50 && current == previous; ++j) {
                    Thread.Sleep(10);
                    foreach (int id in items) {
                        uint state = GetMenuState(menu, (uint)id, 0);
                        if (state != UInt32.MaxValue && (state & 0x80) != 0) current = id;
                    }
                }
            }
            if (current != target || (GetMenuState(menu, (uint)target, 0) & 0x83) != 0x80)
                throw new Exception("Wrong menu highlight");
            Post(popup, 0x100, 0x0d, 1);
            for (int i=0; i<100 && Owns(popup); ++i) Thread.Sleep(10);
            if (Owns(popup)) throw new Exception("Tray selection did not close the popup");
            return new { pid, window = owner.ToInt64(), rows };
        } finally {
            if (Owns(owner) && Popup() != IntPtr.Zero) Post(owner, 0x1f, 0, 0); // WM_CANCELMODE
        }
    }
}
'@
[TrayProbe]::Run($env:CCG_TEST_TITLE, $env:CCG_TEST_EXE, [int]$env:CCG_TEST_ITEM) | ConvertTo-Json -Depth 4 -Compress
`

await desktopSmoke(async ({ page, cwd, profile, env }) => {
  assert.equal(dirname(dirname(cwd)), realpathSync.native(profile))
  assert.equal(env.CCG_TEST_DISABLE_NOTIFICATIONS, '1')
  const input = page.locator('.composer textarea')
  const native = (name, value) =>
    page.evaluate(
      ([name, value]) =>
        window.__TAURI_INTERNALS__.invoke('plugin:window|' + name, { label: 'main', value }),
      [name, value],
    )
  const emit = (payload) =>
    page.evaluate(
      (payload) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'tray-action', payload }),
      payload,
    )
  let identity
  async function select(action, marked = true, blocked = false, attempt = 0) {
    if (eventsOnly) return emit(action)
    if (action !== 'show') {
      await page.bringToFront()
      await native('set_focus')
      await page.waitForTimeout(230)
    }
    const title = 'CCG-tray-' + randomUUID()
    await native('set_title', title)
    assert.equal(await native('title'), title)
    const id = { show: 1, new: 3, search: 4, settings: 5, notifications: 6, session: 10 }[action]
    let stdout
    try {
      const result = await promisify(execFile)(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', inspect],
        {
          env: {
            ...process.env,
            CCG_TEST_TITLE: title,
            CCG_TEST_EXE: executable,
            CCG_TEST_ITEM: String(id),
          },
          windowsHide: true,
          timeout: 15000,
        },
      )
      stdout = result.stdout
    } catch (error) {
      // A focus change during restoration can dismiss a popup before the
      // probe reaches its item. Never retry after the Enter key was posted.
      if (
        attempt < 2 &&
        /Isolated window unavailable before message 256\/(?:36|40) for window \d+/.test(
          error.stderr || '',
        )
      )
        return select(action, marked, blocked, attempt + 1)
      throw error
    }
    const { pid, window, rows } = JSON.parse(stdout)
    identity ??= [pid, window]
    assert.deepEqual([pid, window], identity)
    const primary = rows.filter((r) => r.id < 10)
    assert.deepEqual(
      primary.map((r) => r.id),
      [1, 3, 4, 6, 5, 2],
    )
    assert.deepEqual(
      primary.map((r) => r.text),
      [
        '显示 CCG',
        '新建会话\tCtrl+N',
        '搜索会话\tCtrl+K',
        marked ? '系统通知\t开' : '系统通知\t关',
        '设置\tCtrl+,',
        '完全退出\tCtrl+Q',
      ],
    )
    assert.equal(primary[3].marked, marked)
    assert.deepEqual(
      primary.filter((r) => r.disabled).map((r) => r.id),
      blocked ? [3, 4, 5] : [],
    )
    console.log(action, pid, window, primary[3])
    return rows
  }
  await page.locator('.bar .model .effort').waitFor({ timeout: 25000 })
  const settings = page.locator('.settings')
  await page.keyboard.press('Control+,')
  await settings.getByText('简体中文', { exact: true }).click()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  const draft = '托盘菜单测试 ' + randomUUID()
  await input.fill(draft)
  const start = await page.evaluate(() => performance.timeOrigin)
  if (!eventsOnly) {
    await page.locator('header .sys .close').click()
    for (let i = 0; i < 60 && (await native('is_visible')); ++i) await page.waitForTimeout(50)
    assert.equal(await native('is_visible'), false)
    await select('show')
    assert.equal(await native('is_visible'), true)
    assert.equal(await input.inputValue(), draft)
  }
  await select('new')
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === '')
  await select('search')
  await page.locator('.history .searchbox input:focus').waitFor()
  await page.locator('.history .searchbox input').fill('托盘菜单测试')
  await page.locator('.history .session .main').filter({ hasText: '托盘菜单测试' }).click()
  await page.waitForFunction(
    (text) => document.querySelector('.composer textarea')?.value === text,
    draft,
  )
  await select('settings')
  await settings.locator('[data-page="general"][aria-current="page"]').waitFor()
  const notifications = settings.locator('.notifications [role=switch]')
  await notifications.waitFor()
  assert.equal(await notifications.getAttribute('aria-checked'), 'true')
  await select('notifications', true, true)
  await settings.locator('.notifications [aria-checked=false]').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:notifications')), '0')
  await select('notifications', false, true)
  await settings.locator('.notifications [aria-checked=true]').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('cf:notifications')), '1')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), draft)
  if (!eventsOnly) {
    const search = page.locator('.history .searchbox input')
    if (await search.isVisible()) await search.fill('')
    const prompt = 'CCG_TEST 请创建一个示例文件。'
    await input.fill(prompt)
    await input.press('Enter')
    await page.locator('.thread .prompt').filter({ hasText: prompt }).waitFor()
    await page.keyboard.press('Control+n')
    await page.locator('.center').waitFor()
    if (!(await page.locator('.history').isVisible())) await page.keyboard.press('Control+h')
    await page.locator('.history .state.attention').first().waitFor({ timeout: 25000 })
    const rows = await select('session')
    assert.equal(rows.find((row) => row.id === 10)?.text, prompt + '\t需要操作')
    await page.getByRole('button', { name: '允许一次', exact: true }).waitFor()
    assert.equal(await page.locator('header .caption').innerText(), prompt)
  }
  assert.equal(await page.evaluate(() => performance.timeOrigin), start)
  assert.equal(await page.locator('.toast').count(), 0)
})
