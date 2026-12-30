//! "This computer" and nothing else, for the localhost view.
use crate::error::{Error, Result};
use std::{net::Ipv4Addr, time::Duration};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::{TcpListener, TcpStream}, time::timeout};
use url::{Host, Url};

/// Names that merely look local, such as localhost.example.com, are refused.
pub fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Reads what the owner typed: "3000", "localhost:3000/shop" or a full address.
pub fn address(typed: &str) -> Result<Url> {
    let typed = typed.trim();
    let full = if !typed.is_empty() && typed.bytes().all(|b| b.is_ascii_digit()) {
        format!("http://localhost:{typed}")
    } else if typed.contains("://") {
        typed.into()
    } else {
        format!("http://{typed}")
    };
    let url = Url::parse(&full).map_err(|_| Error::refused("That address does not look right. Try localhost:3000."))?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() || !is_loopback(&url) {
        return Err(Error::refused("Only sites running on this computer open here, such as localhost:3000."));
    }
    Ok(url)
}

const PORTS: &[u16] = &[3000, 3001, 3333, 4000, 4173, 4200, 4321, 5000, 5173, 5174, 8000, 8080, 8081, 8787, 8888];

async fn dial(host: &str, port: u16) -> Option<TcpStream> {
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    let named = host == "localhost" || host.ends_with(".localhost");
    let v4 = host.parse::<Ipv4Addr>().ok().filter(|ip| ip.is_loopback());
    if !named && v4.is_none() && host != "::1" { return None; }
    if let Some(ip) = v4.or(named.then_some(Ipv4Addr::LOCALHOST)) {
        if let Ok(Ok(line)) = timeout(Duration::from_secs(5), TcpStream::connect((ip, port))).await { return Some(line); }
    }
    if v4.is_some() { return None; }
    timeout(Duration::from_secs(5), TcpStream::connect(("::1", port))).await.ok()?.ok()
}

/// Ports where a development server is answering right now.
pub async fn running() -> Vec<u16> {
    let found = futures_util::future::join_all(PORTS.iter().map(|port| async move {
        timeout(Duration::from_millis(300), dial("localhost", *port)).await.ok().flatten().map(|_| *port)
    })).await;
    found.into_iter().flatten().collect()
}

/// A proxy that only reaches this computer. The localhost view sends all of its
/// traffic here, so a page in it cannot load from or report to anywhere else.
pub async fn fence() -> std::io::Result<u16> {
    let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let port = door.local_addr()?.port();
    tokio::spawn(async move {
        while let Ok((line, _)) = door.accept().await {
            tokio::spawn(async move { let _ = pass(line).await; });
        }
    });
    Ok(port)
}

async fn pass(mut client: TcpStream) -> std::io::Result<()> {
    const NO: &[u8] = b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 48\r\nConnection: close\r\n\r\nOnly sites running on this computer open in here";
    let mut head = Vec::with_capacity(2048);
    let end = loop {
        if let Some(at) = head.windows(4).position(|w| w == b"\r\n\r\n") { break at + 4; }
        let mut piece = [0u8; 2048];
        let count = timeout(Duration::from_secs(15), client.read(&mut piece)).await??;
        if count == 0 || head.len() > 64 * 1024 { return Ok(()); }
        head.extend_from_slice(&piece[..count]);
    };
    let text = String::from_utf8_lossy(&head[..end]).into_owned();
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (method, target) = (first.next().unwrap_or_default(), first.next().unwrap_or_default());
    if method == "CONNECT" {
        let Some((host, port)) = target.rsplit_once(':') else { return client.write_all(NO).await };
        let Some(mut server) = dial(host, port.parse().unwrap_or(0)).await else { return client.write_all(NO).await };
        client.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await?;
        server.write_all(&head[end..]).await?;
        tokio::io::copy_bidirectional(&mut client, &mut server).await?;
        return Ok(());
    }
    let Some(url) = Url::parse(target).ok().filter(|url| url.scheme() == "http" && is_loopback(url)) else { return client.write_all(NO).await };
    let Some(mut server) = dial(url.host_str().unwrap_or_default(), url.port_or_known_default().unwrap_or(80)).await else {
        return client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: 25\r\nConnection: close\r\n\r\nNothing is answering here").await;
    };
    // One request per line: the next one may be for somewhere else.
    let query = url.query().map(|q| format!("?{q}")).unwrap_or_default();
    let upgrade = lines.clone().any(|line| line.to_ascii_lowercase().starts_with("upgrade:"));
    let mut out = format!("{method} {}{query} HTTP/1.1\r\n", url.path());
    for line in lines.filter(|line| !line.is_empty()) {
        let name = line.split(':').next().unwrap_or_default().to_ascii_lowercase();
        if name == "proxy-connection" || name == "proxy-authorization" || (name == "connection" && !upgrade) { continue; }
        out.push_str(line);
        out.push_str("\r\n");
    }
    if !upgrade { out.push_str("Connection: close\r\n"); }
    out.push_str("\r\n");
    server.write_all(out.as_bytes()).await?;
    server.write_all(&head[end..]).await?;
    tokio::io::copy_bidirectional(&mut client, &mut server).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_computer() {
        for (typed, want) in [("3000", "http://localhost:3000/"), (" localhost:5173/shop ", "http://localhost:5173/shop"), ("http://127.0.0.1:8080", "http://127.0.0.1:8080/"), ("http://[::1]:80/", "http://[::1]/"), ("shop.localhost:3000", "http://shop.localhost:3000/"), ("127.1:9000", "http://127.0.0.1:9000/")] {
            assert_eq!(address(typed).unwrap().as_str(), want);
        }
        for typed in ["example.com", "localhost.example.com", "https://127.0.0.1.example.com", "192.168.1.4:3000", "0.0.0.0:3000", "http://me@localhost", "file:///etc/passwd", "javascript:alert(1)", "http://[::ffff:8.8.8.8]", "", "10.0.0.1"] {
            assert!(address(typed).is_err(), "{typed}");
        }
    }

    async fn ask(port: u16, text: &str) -> String {
        let mut line = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        line.write_all(text.as_bytes()).await.unwrap();
        let mut out = String::new();
        let _ = timeout(Duration::from_secs(3), line.read_to_string(&mut out)).await;
        out
    }

    #[tokio::test]
    async fn the_fence_reaches_nothing_else() {
        let site = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let here = site.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut line, _)) = site.accept().await {
                let mut got = [0u8; 1024];
                let count = line.read(&mut got).await.unwrap();
                let body = String::from_utf8_lossy(&got[..count]).lines().next().unwrap().to_string();
                let _ = line.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
            }
        });
        let port = fence().await.unwrap();
        assert!(ask(port, &format!("GET http://localhost:{here}/a?b=1 HTTP/1.1\r\nHost: localhost\r\n\r\n")).await.ends_with("GET /a?b=1 HTTP/1.1"));
        for target in ["http://example.com/", "http://192.168.0.1/", "http://localhost.example.com/"] {
            assert!(ask(port, &format!("GET {target} HTTP/1.1\r\n\r\n")).await.starts_with("HTTP/1.1 403"), "{target}");
        }
        assert!(ask(port, "CONNECT example.com:443 HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 403"));
    }
}
