//! The ports of unimux itself: no page gets to them, whatever the user allowed.

use unimux_browser::gate::LocalPorts;

/// Every port at which this process listens: the tools of the agents, the hooks, the gate, and whatever comes later. Asked of the
/// system, so that nobody has to remember to name a new one. With them the ones for developers, which are of other processes.
pub struct OwnPorts {
    pub others: Vec<u16>,
}

impl LocalPorts for OwnPorts {
    fn all(&self) -> Vec<u16> {
        all_of(of_process(std::process::id()), &self.others)
    }
}

/// `None`: nobody knows which ones are ours. Then all are, and no page of this computer is let through.
fn all_of(ours: Option<Vec<u16>>, others: &[u16]) -> Vec<u16> {
    let Some(mut ports) = ours else { return (0..=u16::MAX).collect() };
    ports.extend(others);
    ports
}

/// `None`: Windows does not say.
fn of_process(process: u32) -> Option<Vec<u16>> {
    use windows::Win32::NetworkManagement::IpHelper::{MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID};
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6};

    let port = |raw: u32| u16::from_be(raw as u16);
    let four = rows::<MIB_TCPROW_OWNER_PID>(AF_INET.0.into())?;
    let six = rows::<MIB_TCP6ROW_OWNER_PID>(AF_INET6.0.into())?;
    let four = four.iter().filter(|row| row.dwOwningPid == process).map(|row| port(row.dwLocalPort));
    Some(four.chain(six.iter().filter(|row| row.dwOwningPid == process).map(|row| port(row.dwLocalPort))).collect())
}

/// Everybody who listens, as rows of the table of `family`.
fn rows<Row: Copy>(family: u32) -> Option<Vec<Row>> {
    use windows::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER};

    const NO_ROOM: u32 = 122;
    let mut size = 16 * 1024;
    for _ in 0..5 {
        let mut room = vec![0u32; size as usize / 4 + 1];
        // SAFETY: the room is at least as large as `size` says.
        let code = unsafe {
            GetExtendedTcpTable(Some(room.as_mut_ptr().cast()), &mut size, false, family, TCP_TABLE_OWNER_PID_LISTENER, 0)
        };
        match code {
            0 => {
                // The number of rows, then the rows: both kinds are made of whole u32 only.
                let count = (room[0] as usize).min((room.len() - 1) * 4 / size_of::<Row>());
                // SAFETY: `count` rows lie in the room behind the first number, and any bits are a row.
                return Some(unsafe { std::slice::from_raw_parts(room.as_ptr().add(1).cast::<Row>(), count) }.to_vec());
            }
            // More came meanwhile.
            NO_ROOM => size += 8 * 1024,
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;

    use super::*;

    #[test]
    fn when_windows_does_not_say_which_ports_are_ours_all_are() {
        let all = all_of(None, &[]);
        assert!([1, 80, 3000, u16::MAX].iter().all(|port| all.contains(port)));
        assert_eq!(all_of(Some(vec![1]), &[2]), [1, 2]);
    }

    #[test]
    fn every_port_of_this_process_is_ours_and_no_other() {
        let four = TcpListener::bind("127.0.0.1:0").unwrap();
        let six = TcpListener::bind("[::1]:0").unwrap();
        let (four_port, six_port) = (four.local_addr().unwrap().port(), six.local_addr().unwrap().port());
        let ports = OwnPorts { others: vec![9333] };
        let all = ports.all();
        assert!([four_port, six_port, 9333].iter().all(|port| all.contains(port)), "{all:?}");
        drop(four);
        assert!(!ports.all().contains(&four_port));
        // Of another process, the one that cannot end.
        assert!(!of_process(std::process::id()).unwrap().contains(&135));
        assert!(of_process(0).is_some());
    }
}
