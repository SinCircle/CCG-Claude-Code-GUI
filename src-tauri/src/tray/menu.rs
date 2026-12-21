use serde::Deserialize;
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const SHOW: i32 = 1;
const QUIT: i32 = 2;
const NEW: i32 = 3;
const SEARCH: i32 = 4;
const SETTINGS: i32 = 5;
const NOTIFICATIONS: i32 = 6;
const SESSION: i32 = 10;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Action,
    Done,
    Running,
}

#[derive(Clone, Deserialize)]
struct Session {
    key: String,
    title: String,
    state: State,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Menu {
    zh: bool,
    blocked: bool,
    notifications: bool,
    sessions: Vec<Session>,
}

impl Default for Menu {
    fn default() -> Self {
        Self {
            zh: true,
            blocked: true,
            notifications: true,
            sessions: vec![],
        }
    }
}

// Do not let a CLI title create extra menu columns or mnemonic shortcuts.
fn caption(title: &str) -> String {
    let mut result = String::new();
    let mut width = 0;
    for ch in title
        .chars()
        .filter(|c| !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        width += if ch.is_ascii() { 1 } else { 2 };
        if width > 46 {
            result.push('…');
            break;
        }
        match ch {
            '&' => result.push_str("&&"),
            c if c.is_control() || c.is_whitespace() => result.push(' '),
            c => result.push(c),
        }
    }
    result
}

impl Menu {
    pub(super) unsafe fn populate(&self, menu: HMENU) {
        // One toggle should not reserve a checkmark gutter on every row.
        // Keep the checked state for accessibility and use the shortcut
        // column for its visible value.
        let compact = SetMenuInfo(
            menu,
            &MENUINFO {
                cbSize: std::mem::size_of::<MENUINFO>() as u32,
                fMask: MIM_STYLE,
                dwStyle: MNS_NOCHECK,
                ..Default::default()
            },
        ) != 0;
        let add = |id: i32, flags, text: &str| {
            let label: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
            AppendMenuW(menu, MF_STRING | flags, id as usize, label.as_ptr());
        };
        let separator = || add(0, MF_SEPARATOR, "");
        let enabled = if self.blocked { MF_GRAYED } else { MF_ENABLED };
        let zh = self.zh;
        add(SHOW, MF_ENABLED, if zh { "显示 CCG" } else { "Show CCG" });
        SetMenuDefaultItem(menu, SHOW as u32, 0);
        add(
            NEW,
            enabled,
            if zh {
                "新建会话\tCtrl+N"
            } else {
                "New chat\tCtrl+N"
            },
        );
        add(
            SEARCH,
            enabled,
            if zh {
                "搜索会话\tCtrl+K"
            } else {
                "Search chats\tCtrl+K"
            },
        );
        if !self.sessions.is_empty() {
            separator();
            for (index, session) in self.sessions.iter().take(5).enumerate() {
                let status = match (&session.state, zh) {
                    (State::Action, true) => "需要操作",
                    (State::Action, false) => "Needs attention",
                    (State::Done, true) => "已完成",
                    (State::Done, false) => "Completed",
                    (State::Running, true) => "运行中",
                    (State::Running, false) => "Running",
                };
                add(
                    SESSION + index as i32,
                    enabled,
                    &format!("{}\t{status}", caption(&session.title)),
                );
            }
        }
        separator();
        add(
            NOTIFICATIONS,
            if self.notifications {
                MF_CHECKED
            } else {
                MF_UNCHECKED
            },
            match (compact, zh, self.notifications) {
                (true, true, true) => "系统通知\t开",
                (true, true, false) => "系统通知\t关",
                (true, false, true) => "System notifications\tOn",
                (true, false, false) => "System notifications\tOff",
                (false, true, _) => "系统通知",
                (false, false, _) => "System notifications",
            },
        );
        add(
            SETTINGS,
            enabled,
            if zh {
                "设置\tCtrl+,"
            } else {
                "Settings\tCtrl+,"
            },
        );
        separator();
        add(
            QUIT,
            MF_ENABLED,
            if zh {
                "完全退出\tCtrl+Q"
            } else {
                "Quit CCG\tCtrl+Q"
            },
        );
    }

    pub(super) fn select(&self, choice: i32, app: &AppHandle) {
        match choice {
            SHOW => super::show(app),
            QUIT => {
                // The frontend still confirms running tasks and unsent drafts.
                let _ = app.emit("ccg-exit", ());
            }
            NOTIFICATIONS => {
                let _ = app.emit("tray-action", "notifications");
            }
            NEW | SEARCH | SETTINGS => {
                super::show(app);
                let action = match choice {
                    NEW => "new",
                    SEARCH => "search",
                    _ => "settings",
                };
                let _ = app.emit("tray-action", action);
            }
            index if index >= SESSION => {
                // Resolve against the snapshot from before the nested menu loop.
                if let Some(session) = self.sessions.get((index - SESSION) as usize) {
                    let _ = app.emit("notification-open", &session.key);
                    super::show(app);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_cannot_add_mnemonics_or_columns() {
        assert_eq!(caption("A&B\tC\u{202e}\0D"), "A&&B C D");
        assert_eq!(caption(&"图".repeat(30)), "图".repeat(23) + "…");
    }

    #[test]
    fn shell_menu_contains_only_live_entries_and_respects_the_notification_setting() {
        let mut snapshot = Menu {
            blocked: false,
            notifications: false,
            zh: false,
            sessions: vec![],
        };
        unsafe {
            for count in [0, 1, 8] {
                snapshot.notifications = count == 1;
                snapshot.sessions = vec![
                    Session {
                        key: "7".into(),
                        title: "Build".into(),
                        state: State::Running
                    };
                    count
                ];
                let menu = CreatePopupMenu();
                assert!(!menu.is_null());
                snapshot.populate(menu);
                let mut info = MENUINFO {
                    cbSize: std::mem::size_of::<MENUINFO>() as u32,
                    fMask: MIM_STYLE,
                    ..Default::default()
                };
                assert_ne!(GetMenuInfo(menu, &mut info), 0);
                assert_ne!(info.dwStyle & MNS_NOCHECK, 0);
                assert_eq!(
                    GetMenuItemCount(menu),
                    8 + count.min(5) as i32 + i32::from(count > 0)
                );
                assert_eq!(
                    GetMenuState(menu, NOTIFICATIONS as u32, MF_BYCOMMAND) & MF_CHECKED != 0,
                    snapshot.notifications
                );
                assert_eq!(
                    GetMenuItemID(menu, 4),
                    if count > 0 { SESSION } else { NOTIFICATIONS } as u32
                );
                assert_ne!(DestroyMenu(menu), 0);
            }
        }
    }
}
