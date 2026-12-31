//! The generated window.mc contract (scripts/gen-ipc-contract.mjs -> src-tauri/gen/ipc-contract.json), embedded at build time.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChannelKind {
    /// `ipcRenderer.invoke`: request and answer.
    Invoke,
    /// `ipcRenderer.send`: fire-and-forget, delivered in order per window.
    Send,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChannelInfo {
    pub kind: ChannelKind,
    pub domain: String,
    pub methods: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EventInfo {
    pub name: String,
    pub domain: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Contract {
    pub channels: BTreeMap<String, ChannelInfo>,
    pub events: Vec<EventInfo>,
    pub ports: Vec<String>,
}

static EMBEDDED: LazyLock<Contract> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../gen/ipc-contract.json")).expect("src-tauri/gen/ipc-contract.json is valid")
});

impl Contract {
    /// The contract this binary was built with.
    pub fn embedded() -> &'static Contract {
        &EMBEDDED
    }
    pub fn channel(&self, name: &str) -> Option<&ChannelInfo> {
        self.channels.get(name)
    }
    pub fn has_event(&self, name: &str) -> bool {
        self.events.iter().any(|e| e.name == name)
    }
    /// The number of window.mc methods behind the channels (a multiplexed channel such as `db:pg` serves several).
    pub fn method_count(&self) -> usize {
        self.channels.values().map(|c| c.methods.len()).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_contract_has_the_known_size() {
        let c = Contract::embedded();
        // api.d.ts of 1.1.4: 245 methods on 215 channels (177 invoke + 38 send), 43 events + window:maximized; W1 adds the
        // window:* caption members (250 methods + 3 sync members on 220 channels: 178 invoke + 42 send, 45 events); opening
        // files from the OS adds app:takeOpenFiles and the app:open-files event; the menu bar adds dialog:openFile, local:saveAs,
        // window:setZoom and window:toggleFullscreen; 1.2.8's unimux tools for agents add the main window's answers
        // (mcp:app-ready, mcp:app-action:done, mcp:confirm:answer, mcp:secret:answer) and the mcp:app-action, mcp:confirm and
        // mcp:secret events. 1.3.0 adds app:features, the providers, ledger, chat, dashboard, catalog, skills,
        // mcpServers, routines, workflows, desk and behaviour domains and their events, app:takeNotices, cell:draft and cell:signals, makes
        // db:history:record an invoke, and adds the voice and screen domains and dialog:openFiles.
        // 1.3.1 adds the agentFiles domain, the main chat, marks, trace and removal of chats, the calendar and the webhooks of routines,
        // and single steps and retries of workflows, the browser domain, accounts:useGroup and chat:setAccountGroup, desk:displays, the key of a quick question, and the paths and notes of cells.
        assert_eq!(c.channels.len(), 431);
        assert_eq!(c.channels.values().filter(|x| x.kind == ChannelKind::Invoke).count(), 379);
        assert_eq!(c.channels.values().filter(|x| x.kind == ChannelKind::Send).count(), 52);
        assert_eq!(c.method_count(), 462);
        assert_eq!(c.events.len(), 82);
        assert!(c.has_event("app:open-files"));
        assert!(c.has_event("state:changed"));
        assert_eq!(c.channel("db:pg").unwrap().methods.len(), 14);
        assert_eq!(c.channel("db:redis").unwrap().methods.len(), 18);
    }
}
