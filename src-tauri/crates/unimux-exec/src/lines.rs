//! A line reader for the stdout of a provider CLI: CRLF-tolerant (npm `.cmd` shims on Windows), lossy UTF-8 (a CLI printing
//! in the console code page) and capped, so one enormous line (a 50 MB tool result) or a line that never ends is skipped and
//! counted instead of growing without bound.

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

/// The longest line kept (16 MiB); a longer one is skipped and counted in [`LineReader::skipped`].
pub const MAX_LINE: usize = 16 * 1024 * 1024;
/// The read buffer of a reader.
const READ_BUFFER: usize = 8 * 1024;

/// Reads `\n`-terminated lines from `R`. One trailing `\r` is trimmed, invalid UTF-8 is replaced with U+FFFD, a last line
/// without `\n` is returned at the end of the stream. [`LineReader::next_line`] is cancel safe: a partial line stays in the
/// reader when the future is dropped (a `select!` branch).
pub struct LineReader<R> {
    inner: BufReader<R>,
    max_line: usize,
    /// The bytes of the current line so far.
    buf: Vec<u8>,
    /// The current line went over `max_line`: its bytes are dropped up to the next `\n`.
    discarding: bool,
    skipped: u64,
    /// What [`LineReader::buffered_bytes`] says, for others to read while a line is still coming.
    gauge: Arc<AtomicUsize>,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    pub fn new(r: R, max_line: usize) -> Self {
        Self::with_gauge(r, max_line, Arc::default())
    }

    /// A reader that keeps `gauge` at its [`LineReader::buffered_bytes`].
    pub fn with_gauge(r: R, max_line: usize, gauge: Arc<AtomicUsize>) -> Self {
        gauge.store(READ_BUFFER, Ordering::Relaxed);
        let inner = BufReader::with_capacity(READ_BUFFER, r);
        Self { inner, max_line, buf: Vec::new(), discarding: false, skipped: 0, gauge }
    }

    /// Lines skipped because they were longer than the cap.
    pub fn skipped(&self) -> u64 {
        self.skipped
    }

    /// The bytes the read buffer and the current line hold in memory.
    pub fn buffered_bytes(&self) -> usize {
        READ_BUFFER + self.buf.capacity()
    }

    /// The next line, None at the end of the stream.
    pub async fn next_line(&mut self) -> Option<io::Result<String>> {
        loop {
            let available = match self.inner.fill_buf().await {
                Ok(b) => b,
                Err(e) => return Some(Err(e)),
            };
            if available.is_empty() {
                if self.discarding {
                    self.discarding = false;
                    self.skipped += 1;
                }
                if self.buf.is_empty() {
                    return None;
                }
                return Some(Ok(self.take_line()));
            }
            let (chunk, end) = match available.iter().position(|&b| b == b'\n') {
                Some(i) => (i, Some(i + 1)),
                None => (available.len(), None),
            };
            if !self.discarding {
                if self.buf.len() + chunk > self.max_line {
                    self.discarding = true;
                    self.buf = Vec::new();
                } else {
                    self.buf.extend_from_slice(&available[..chunk]);
                }
                self.gauge.store(READ_BUFFER + self.buf.capacity(), Ordering::Relaxed);
            }
            self.inner.consume(end.unwrap_or(chunk));
            if end.is_some() {
                if self.discarding {
                    self.discarding = false;
                    self.skipped += 1;
                    continue;
                }
                // The caller owns the line: no buffer of a long line stays behind in the reader.
                return Some(Ok(self.take_line()));
            }
        }
    }

    fn take_line(&mut self) -> String {
        self.gauge.store(READ_BUFFER, Ordering::Relaxed);
        decode(std::mem::take(&mut self.buf))
    }
}

fn decode(mut line: Vec<u8>) -> String {
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    match String::from_utf8(line) {
        Ok(s) => s,
        Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn oversized_line_is_skipped_and_counted() {
        let mut data = vec![b'a'; 2_000];
        data.extend_from_slice(b"\nok\n");
        let mut r = LineReader::new(&data[..], 1_024);
        assert_eq!(r.next_line().await.unwrap().unwrap(), "ok");
        assert_eq!(r.skipped(), 1);
        assert!(r.next_line().await.is_none());
    }

    #[tokio::test]
    async fn a_line_that_never_ends_is_skipped_without_growing() {
        let mut data = b"first\n".to_vec();
        data.extend(std::iter::repeat_n(b'x', 10_000));
        let mut r = LineReader::new(&data[..], 1_024);
        assert_eq!(r.next_line().await.unwrap().unwrap(), "first");
        assert!(r.next_line().await.is_none());
        assert_eq!(r.skipped(), 1);
        assert!(r.buf.capacity() <= 1_024, "{}", r.buf.capacity());
        assert_eq!(r.buffered_bytes(), READ_BUFFER + r.buf.capacity());
    }

    #[tokio::test]
    async fn the_gauge_counts_a_line_that_is_still_coming() {
        use tokio::io::AsyncWriteExt;

        let gauge = Arc::new(AtomicUsize::new(0));
        let (mut w, r) = tokio::io::duplex(64 * 1024);
        let mut r = LineReader::with_gauge(r, MAX_LINE, gauge.clone());
        w.write_all(&[b'x'; 50_000]).await.unwrap();
        assert!(tokio::time::timeout(std::time::Duration::from_millis(50), r.next_line()).await.is_err());
        assert_eq!(gauge.load(Ordering::Relaxed), r.buffered_bytes());
        assert!(r.buffered_bytes() >= 50_000);
        w.write_all(b"\n").await.unwrap();
        assert_eq!(r.next_line().await.unwrap().unwrap().len(), 50_000);
        assert_eq!(gauge.load(Ordering::Relaxed), READ_BUFFER);
    }

    #[tokio::test]
    async fn crlf_and_invalid_utf8_lines_parse() {
        let data: &[u8] = b"{\"a\":1}\r\n\xff\xfeok\r\nlast-without-newline";
        let mut r = LineReader::new(data, 1_024);
        assert_eq!(r.next_line().await.unwrap().unwrap(), "{\"a\":1}");
        assert_eq!(r.next_line().await.unwrap().unwrap(), "\u{fffd}\u{fffd}ok");
        assert_eq!(r.next_line().await.unwrap().unwrap(), "last-without-newline");
    }
}
