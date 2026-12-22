//! Per-command progress. An unavailable webview must not interrupt an update.
use serde::Serialize;
use tauri::ipc::Channel;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Checking,
    Downloading,
    Verifying,
    Installing,
    Updating,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct Progress {
    pub stage: Stage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<u8>,
}

impl Stage {
    pub fn progress(self) -> Progress {
        Progress {
            stage: self,
            received: None,
            total: None,
            percent: None,
        }
    }

    pub fn report(self, channel: &Channel<Progress>) {
        let _ = channel.send(self.progress());
    }
}
