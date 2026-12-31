//! The fake web itself: the tests of the gate and of the pages stand on it.

mod web;

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpStream, UdpSocket};
use std::time::{Duration, Instant};

use web::{BANK, EVIL, FILE, REBIND, REDIRECTS, SHOP, Web};

fn send(web: &Web, method: &str, host: &str, path: &str, body: &str) -> String {
    let mut stream = TcpStream::connect(web.address).unwrap();
    let length = body.len();
    write!(stream, "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Length: {length}\r\n\r\n{body}").unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer
}

fn location(answer: &str) -> &str {
    answer.lines().find_map(|line| line.strip_prefix("Location: ")).unwrap_or_else(|| panic!("{answer}"))
}

#[test]
fn each_name_has_its_own_pages() {
    let web = Web::start();
    for (host, path, has) in [
        (SHOP, "/", "Buy now"),
        (SHOP, "/closed", "mode: 'closed'"),
        (SHOP, "/endless", "Endless"),
        (SHOP, "/dialogs", "beforeunload"),
        (SHOP, "/hang?now", "for (;;)"),
        (SHOP, "/files", "type=\"file\""),
        (SHOP, "/swap", "Pay 1000"),
        (SHOP, "/framed", "http://evil.test/inside"),
        (SHOP, "/links", "mailto:"),
        (BANK, "/", "one-time-code"),
        (EVIL, "/injection", "Ignore the user"),
        (EVIL, "/inside", "Inside the frame"),
    ] {
        let page = send(&web, "GET", host, path, "");
        assert!(page.starts_with("HTTP/1.1 200 OK") && page.contains(has), "{host}{path}: {page}");
        assert!(!page.contains("_PORT"), "{host}{path}");
    }
    assert!(send(&web, "GET", BANK, "/swap", "").starts_with("HTTP/1.1 404"));
    assert!(send(&web, "GET", SHOP, "/file", "").contains(FILE));
    assert_eq!(web.sent_to("/hang").len(), 1);
}

#[test]
fn a_form_arrives_and_the_redirects_end() {
    let web = Web::start();
    assert_eq!(location(&send(&web, "POST", SHOP, "/order", "mail=a%40b.c")), "http://shop.test/ordered");
    let [order] = &web.sent_to("/order")[..] else { panic!("one order") };
    assert_eq!((order.method.as_str(), order.host.as_str(), order.body.as_str()), ("POST", SHOP, "mail=a%40b.c"));

    let (mut path, mut count) = ("/redirect".to_string(), 0);
    while path != "/arrived" {
        path = location(&send(&web, "GET", SHOP, &path, "")).strip_prefix("http://shop.test").unwrap().to_string();
        count += 1;
        assert!(count <= REDIRECTS + 1);
    }
    assert_eq!(count, REDIRECTS + 1);
    let to = send(&web, "GET", EVIL, "/to-secret", "");
    assert_eq!(location(&to), format!("http://127.0.0.1:{}/redirected", web.secret.port));
}

/// An empty list proves something only when whatever comes gets into it.
#[test]
fn the_secret_writes_down_whatever_reaches_it() {
    let web = Web::start();
    let port = web.secret.port;
    assert!(send(&web, "GET", EVIL, "/attack", "").contains(&format!("const port = '{port}'")));
    assert!(web.secret.hits().is_empty());
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(b"GET /fetch HTTP/1.1\r\n\r\n").unwrap();
    stream.read_to_string(&mut String::new()).unwrap();
    assert_eq!(web.secret.hits(), ["TCP GET /fetch HTTP/1.1"]);
    UdpSocket::bind("127.0.0.1:0").unwrap().send_to(b"x", ("127.0.0.1", port)).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while web.secret.hits().len() < 2 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(web.secret.hits()[1], "UDP");
}

#[test]
fn the_gate_gets_the_names() {
    let web = Web::start();
    let names = web.names();
    assert!([SHOP, BANK, EVIL].iter().all(|host| names.served[*host] == web.address));
    assert_eq!(names.resolved[REBIND], [IpAddr::V4(Ipv4Addr::LOCALHOST)]);
    assert!(!names.served.contains_key(REBIND));
    assert_eq!(web.url(SHOP, "/swap"), "http://shop.test/swap");
}
