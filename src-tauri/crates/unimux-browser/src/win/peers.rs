//! Who knocks at the gate (rule G4): the process at the other end of a connection, and whether it is one of this browser.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::time::Instant;
use windows::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL};
use windows::Win32::Networking::WinSock::AF_INET;

use super::{Ui, engine, on_ui};
use crate::gate::Peers;

/// The browser knocks before anybody could be told its processes.
const STARTS: Duration = Duration::from_secs(10);
/// A process that was just started may not be in the list yet.
const JOINS: Duration = Duration::from_secs(2);
const AGAIN: Duration = Duration::from_millis(50);

pub struct BrowserPeers {
    pub ui: Ui,
    pub engine: u64,
    pub known: Arc<Mutex<HashSet<u32>>>,
}

impl Peers for BrowserPeers {
    fn are_ours(&self, peer: SocketAddr, gate: SocketAddr) -> BoxFuture<'static, bool> {
        let (ui, engine, known) = (self.ui.clone(), self.engine, self.known.clone());
        async move {
            let Ok(Some(id)) = tokio::task::spawn_blocking(move || owner(peer.port(), gate.port())).await else { return false };
            let start = Instant::now();
            loop {
                if known.lock().contains(&id) {
                    return true;
                }
                let listed = on_ui(&ui, move |tell| _ = tell.send(engine::processes(engine))).await.flatten();
                let is_running = listed.is_some();
                if let Some(listed) = listed {
                    // The ones that ended are out of it: their numbers may be given to somebody else.
                    *known.lock() = listed;
                    if known.lock().contains(&id) {
                        return true;
                    }
                }
                if start.elapsed() > if is_running { JOINS } else { STARTS } {
                    return false;
                }
                tokio::time::sleep(AGAIN).await;
            }
        }
        .boxed()
    }
}

/// The process that has the end `peer` of the connection to `gate`.
fn owner(peer: u16, gate: u16) -> Option<u32> {
    let mut size = 32 * 1024;
    for _ in 0..5 {
        let mut room = vec![0u32; size as usize / 4 + 1];
        // SAFETY: the room is as large as `size` says and aligned for the table.
        let code = unsafe {
            GetExtendedTcpTable(Some(room.as_mut_ptr().cast()), &mut size, false, AF_INET.0.into(), TCP_TABLE_OWNER_PID_ALL, 0)
        };
        match code {
            0 => {
                // SAFETY: the table that was just written, with as many rows as it says.
                let rows = unsafe {
                    let table = room.as_ptr().cast::<MIB_TCPTABLE_OWNER_PID>();
                    std::slice::from_raw_parts((&raw const (*table).table).cast(), (*table).dwNumEntries as usize)
                };
                let port = |raw: u32| u16::from_be(raw as u16);
                let ours = |row: &&windows::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID| {
                    port(row.dwLocalPort) == peer && port(row.dwRemotePort) == gate && row.dwRemoteAddr == row.dwLocalAddr
                };
                return rows.iter().find(ours).map(|row| row.dwOwningPid);
            }
            // ERROR_INSUFFICIENT_BUFFER: more connections came meanwhile.
            122 => size += 8 * 1024,
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_other_end_of_a_connection_has_a_process() {
        let gate = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = gate.local_addr().unwrap().port();
        let peer = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let from = peer.local_addr().unwrap().port();
        assert_eq!(owner(from, port), Some(std::process::id()));
        assert_eq!(owner(from, port ^ 1), None);
    }
}
