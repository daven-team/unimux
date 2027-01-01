//! Which addresses are of the internet. Everything else is this computer, the network at home or nobody, and no page gets there.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// A network: its address and how many bits of it count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Net(pub IpAddr, pub u8);

impl Net {
    fn holds(&self, address: IpAddr) -> bool {
        match (self.0, address) {
            (IpAddr::V4(net), IpAddr::V4(address)) => {
                same(u128::from(net.to_bits()) << 96, u128::from(address.to_bits()) << 96, self.1)
            }
            (IpAddr::V6(net), IpAddr::V6(address)) => same(net.to_bits(), address.to_bits(), self.1),
            _ => false,
        }
    }
}

/// Whether the first `bits` are the same.
fn same(a: u128, b: u128, bits: u8) -> bool {
    bits == 0 || (a ^ b) >> (128 - u32::from(bits.min(128))) == 0
}

/// The parts of IPv4 that are not the internet (the special-purpose registry of IANA).
const NOT_PUBLIC: &[([u8; 4], u8)] = &[
    ([0, 0, 0, 0], 8),
    ([10, 0, 0, 0], 8),
    ([100, 64, 0, 0], 10),
    ([127, 0, 0, 0], 8),
    ([169, 254, 0, 0], 16),
    ([172, 16, 0, 0], 12),
    ([192, 0, 0, 0], 24),
    ([192, 0, 2, 0], 24),
    ([192, 88, 99, 0], 24),
    ([192, 168, 0, 0], 16),
    ([198, 18, 0, 0], 15),
    ([198, 51, 100, 0], 24),
    ([203, 0, 113, 0], 24),
    ([224, 0, 0, 0], 4),
    ([240, 0, 0, 0], 4),
];

pub fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => is_public_v4(address),
        IpAddr::V6(address) => is_public_v6(address),
    }
}

fn is_public_v4(address: Ipv4Addr) -> bool {
    !NOT_PUBLIC.iter().any(|(net, bits)| Net(Ipv4Addr::from(*net).into(), *bits).holds(address.into()))
}

/// Of IPv6 only what is given to the internet counts (2000::/3), without its special parts. An IPv4 address inside of one that
/// is translated on the way is the address that is reached.
fn is_public_v6(address: Ipv6Addr) -> bool {
    let s = address.segments();
    let inner = |high: u16, low: u16| is_public_v4(Ipv4Addr::from(u32::from(high) << 16 | u32::from(low)));
    match s {
        // ::ffff:a.b.c.d and NAT64.
        [0, 0, 0, 0, 0, 0xffff, high, low] | [0x64, 0xff9b, 0, 0, 0, 0, high, low] => inner(high, low),
        // 6to4.
        [0x2002, high, low, ..] => inner(high, low),
        // ISATAP: a computer behind a router of the network at home.
        [.., 0 | 0x200, 0x5efe, _, _] => false,
        // Teredo, benchmarks and the like; examples in documents.
        [0x2001, 0..=0x01ff, ..] | [0x2001, 0xdb8, ..] | [0x3fff, 0..=0x0fff, ..] => false,
        [first, ..] => first & 0xe000 == 0x2000,
    }
}

/// Whether a name can be one of the internet. The others mean something in the network at home, or nothing.
pub fn is_public_name(name: &str) -> bool {
    const INSIDE: &[&str] =
        &["localhost", "local", "internal", "intranet", "private", "corp", "home", "lan", "arpa", "test", "invalid", "onion"];
    name.rsplit_once('.').is_some_and(|(before, last)| !before.is_empty() && !INSIDE.contains(&last))
}

/// Ports that browsers do not use for pages, because another protocol could take a request for one of its own (the list of the
/// standard `fetch`).
pub fn is_page_port(port: u16) -> bool {
    !matches!(
        port,
        0 | 1
            | 7
            | 9
            | 11
            | 13
            | 15
            | 17
            | 19
            | 20
            | 21
            | 22
            | 23
            | 25
            | 37
            | 42
            | 43
            | 53
            | 69
            | 77
            | 79
            | 87
            | 95
            | 101
            | 102
            | 103
            | 104
            | 109
            | 110
            | 111
            | 113
            | 115
            | 117
            | 119
            | 123
            | 135
            | 137
            | 139
            | 143
            | 161
            | 179
            | 389
            | 427
            | 465
            | 512
            | 513
            | 514
            | 515
            | 526
            | 530
            | 531
            | 532
            | 540
            | 548
            | 554
            | 556
            | 563
            | 587
            | 601
            | 636
            | 989
            | 990
            | 993
            | 995
            | 1719
            | 1720
            | 1723
            | 2049
            | 3659
            | 4045
            | 4190
            | 5060
            | 5061
            | 6000
            | 6566
            | 6665..=6669 | 6679 | 6697 | 10080
    )
}

/// Whether the address is of this computer or of a computer beside it: the devices at home have public addresses too with IPv6.
pub fn is_near(address: IpAddr, own: &[Net]) -> bool {
    let address = address.to_canonical();
    own.iter().any(|net| net.holds(address))
}

/// The networks this computer is in, as far as their addresses are public.
#[cfg(windows)]
pub fn own_networks() -> Vec<Net> {
    use windows::Win32::NetworkManagement::IpHelper::{
        GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6};

    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size = 16 * 1024;
    let mut found = Vec::new();
    for _ in 0..4 {
        let mut room = vec![0u64; size as usize / 8 + 1];
        let first = room.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: the room is as large as `size` says and aligned for the list.
        let code = unsafe { GetAdaptersAddresses(AF_UNSPEC.0.into(), flags, None, Some(first), &mut size) };
        if code == 111 {
            // ERROR_BUFFER_OVERFLOW: `size` is what it needs now.
            continue;
        }
        if code != 0 {
            break;
        }
        // SAFETY: the list that was just written; it points only into `room`.
        unsafe {
            let mut adapter = first.cast_const();
            while let Some(one) = adapter.as_ref() {
                let mut unicast = one.FirstUnicastAddress.cast_const();
                while let Some(entry) = unicast.as_ref() {
                    if let Some(address) = entry.Address.lpSockaddr.as_ref() {
                        let address = match address.sa_family {
                            AF_INET => {
                                let raw = &*entry.Address.lpSockaddr.cast::<SOCKADDR_IN>();
                                Some(IpAddr::V4(Ipv4Addr::from(raw.sin_addr.S_un.S_addr.to_ne_bytes())))
                            }
                            AF_INET6 => {
                                let raw = &*entry.Address.lpSockaddr.cast::<SOCKADDR_IN6>();
                                Some(IpAddr::V6(Ipv6Addr::from(raw.sin6_addr.u.Byte)))
                            }
                            _ => None,
                        };
                        found.extend(address.and_then(|address| around(address, entry.OnLinkPrefixLength)));
                    }
                    unicast = entry.Next;
                }
                adapter = one.Next;
            }
        }
        break;
    }
    found
}

/// What lies around one of our own addresses. A home gets a whole block of IPv6 and splits it: 56 bits is what providers give.
#[cfg_attr(not(windows), allow(dead_code))]
fn around(address: IpAddr, on_link: u8) -> Option<Net> {
    is_public(address).then(|| Net(address, if address.is_ipv6() { on_link.min(56) } else { on_link }))
}

#[cfg(not(windows))]
pub fn own_networks() -> Vec<Net> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn only_addresses_of_the_internet_are_public() {
        for no in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.255",
            "100.64.0.1",
            "100.127.255.255",
            "127.0.0.1",
            "127.255.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.1",
            "192.0.2.1",
            "192.88.99.1",
            "192.168.0.1",
            "192.168.255.255",
            "198.18.0.1",
            "198.19.255.255",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.251",
            "239.255.255.250",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::127.0.0.1",
            "::8.8.8.8",
            "::ffff:127.0.0.1",
            "::ffff:192.168.1.1",
            "::ffff:0:127.0.0.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::10.0.0.1",
            "64:ff9b:1::8.8.8.8",
            "100::1",
            "2001::1",
            "2001:0:7f00:1::",
            "2001:2::1",
            "2001:10::1",
            "2001:db8::1",
            "2002:7f00:1::",
            "2002:c0a8:101::1",
            "3fff::1",
            "2a00:1450::5efe:192.168.1.1",
            "2a00:1450::200:5efe:8.8.8.8",
            "4000::1",
            "5f00::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "ff02::1",
            "ff0e::1",
        ] {
            assert!(!is_public(ip(no)), "{no}");
        }
        for yes in [
            "1.1.1.1",
            "8.8.8.8",
            "9.255.255.255",
            "11.0.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "126.0.0.1",
            "128.0.0.1",
            "169.253.0.1",
            "172.15.0.1",
            "172.32.0.1",
            "192.0.1.1",
            "192.167.0.1",
            "192.169.0.1",
            "198.17.0.1",
            "198.20.0.1",
            "223.255.255.255",
            "2606:4700:4700::1111",
            "2a00:1450:401b:80e::200e",
            "2001:4860:4860::8888",
            "::ffff:8.8.8.8",
            "64:ff9b::8.8.8.8",
            "2002:808:808::1",
        ] {
            assert!(is_public(ip(yes)), "{yes}");
        }
    }

    #[test]
    fn names_of_the_network_at_home_are_not_public() {
        for no in [
            "localhost",
            "router",
            "nas.local",
            "a.localhost",
            "fritz.box.lan",
            "x.internal",
            "1.168.192.in-addr.arpa",
            ".com",
            "",
        ] {
            assert!(!is_public_name(no), "{no}");
        }
        for yes in ["example.com", "a.b.c.dev", "xn--e1afmkfd.xn--p1ai", "local.example.com"] {
            assert!(is_public_name(yes), "{yes}");
        }
    }

    #[test]
    fn ports_of_other_protocols_are_refused() {
        for no in [0, 21, 22, 25, 53, 110, 139, 143, 465, 587, 2049, 5060, 6000, 6667, 10080] {
            assert!(!is_page_port(no), "{no}");
        }
        for yes in [80, 443, 445 + 1, 3000, 5173, 8080, 8443, 65535] {
            assert!(is_page_port(yes), "{yes}");
        }
    }

    #[test]
    fn a_device_beside_this_computer_is_near_though_its_address_is_public() {
        let own = [
            around(ip("2a02:a310:1234:5601:aaaa:bbbb:cccc:dddd"), 64).unwrap(),
            around(ip("150.254.10.20"), 24).unwrap(),
            Net(ip("8.8.8.8"), 32),
        ];
        for near in [
            "2a02:a310:1234:5601::1",
            "2a02:a310:1234:56ff::1",
            "150.254.10.1",
            "150.254.10.20",
            "::ffff:150.254.10.1",
            "8.8.8.8",
        ] {
            assert!(is_near(ip(near), &own), "{near}");
        }
        for far in ["2a02:a310:1234:5700::1", "150.254.11.1", "8.8.8.9", "1.1.1.1"] {
            assert!(!is_near(ip(far), &own), "{far}");
        }
        assert_eq!(around(ip("192.168.1.2"), 24), None);
        assert_eq!(around(ip("fe80::1"), 64), None);
        assert!(is_near(ip("1.2.3.4"), &[Net(ip("0.0.0.0"), 0)]));
    }

    #[cfg(windows)]
    #[test]
    fn this_computer_tells_its_networks() {
        // Whatever they are, only public ones are listed: the others are refused anyway.
        assert!(own_networks().iter().all(|net| is_public(net.0)));
    }
}
