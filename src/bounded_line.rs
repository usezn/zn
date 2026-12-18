//! A line reader with a size limit, for the JSON-RPC lines the gateway reads from stdin.
//!
//! `AsyncBufReadExt::lines` keeps reading until it finds a newline, so a peer that never sends one makes
//! the process buffer without a bound. `read_line_bounded` keeps at most `max` bytes: a longer line is
//! skipped as it streams past (nothing beyond the limit is stored, except its first `HEAD_BYTES`, which
//! are kept so the request id can still be answered) and reported as `TooLong`.

use tokio::io::{self, AsyncBufRead, AsyncBufReadExt};

/// Default for the largest stdin JSON-RPC line the gateway accepts, in bytes (`server.stdin_max_line_bytes`
/// and `ZN_STDIN_MAX_LINE_BYTES` change it). A frame may carry a base64 image, so the limit is well above
/// the 1 MiB WebSocket message limit.
pub const MAX_STDIN_LINE_BYTES: usize = 16 * 1024 * 1024;

/// How many leading bytes of an oversized line are kept. The same window the Node gateway reads for the
/// id of a message it refuses (`headBytes` in its line reader).
pub const HEAD_BYTES: usize = 4096;

/// What `read_line_bounded` found.
#[derive(Debug, PartialEq, Eq)]
pub enum BoundedLine {
    /// A complete line, without its line ending.
    Line(String),
    /// The line was longer than the limit. It has been read to its end and dropped; the field holds its
    /// first `HEAD_BYTES` bytes (fewer if the line is shorter), for `oversize_reply`.
    TooLong(Vec<u8>),
    /// The input ended before any byte of a new line.
    Eof,
}

/// Read one line of at most `max` bytes (the line ending not counted).
pub async fn read_line_bounded<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max: usize,
) -> io::Result<BoundedLine> {
    // One byte past the limit is kept while reading: it may be the CR of a CRLF ending, which is not
    // content. The limit is applied to the content once the line ending is removed.
    let cap = max.saturating_add(1);
    let mut line: Vec<u8> = Vec::new();
    let mut head: Vec<u8> = Vec::new();
    let mut too_long = false;
    let mut any = false;
    loop {
        let chunk = reader.fill_buf().await?;
        if chunk.is_empty() {
            break;
        }
        any = true;
        let (take, done) = match chunk.iter().position(|b| *b == b'\n') {
            Some(i) => (i, true),
            None => (chunk.len(), false),
        };
        let body = &chunk[..take];
        if head.len() < HEAD_BYTES {
            let room = HEAD_BYTES - head.len();
            head.extend_from_slice(&body[..body.len().min(room)]);
        }
        if !too_long {
            if line.len() + take > cap {
                too_long = true;
                line = Vec::new();
            } else {
                line.extend_from_slice(body);
            }
        }
        reader.consume(if done { take + 1 } else { take });
        if done {
            break;
        }
    }
    if !any {
        return Ok(BoundedLine::Eof);
    }
    if too_long {
        return Ok(BoundedLine::TooLong(head));
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    if line.len() > max {
        return Ok(BoundedLine::TooLong(head));
    }
    Ok(BoundedLine::Line(
        String::from_utf8_lossy(&line).into_owned(),
    ))
}

/// The JSON-RPC error line for a request line over the limit. `head` is the start of that line (the
/// `TooLong` field). Like the Node gateway, the reply carries the request's top-level `id` when it can be
/// read from `head` (a string or a number) and `null` when it cannot. Code and text match the Node
/// gateway's refusal of an oversized client message.
pub fn oversize_reply(head: &[u8], max: usize) -> String {
    let id = top_level_id(head).unwrap_or(serde_json::Value::Null);
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": -32600,
            "message": format!(
                "[zn-gate] Invalid request: the message is larger than {}.",
                size_label(max)
            ),
        },
    })
    .to_string()
}

/// A size for a message: whole MiB, else whole KiB, else bytes.
fn size_label(bytes: usize) -> String {
    const MIB: usize = 1024 * 1024;
    if bytes >= MIB && bytes / MIB * MIB == bytes {
        format!("{} MiB", bytes / MIB)
    } else if bytes >= 1024 && bytes / 1024 * 1024 == bytes {
        format!("{} KiB", bytes / 1024)
    } else {
        format!("{bytes} bytes")
    }
}

/// The first top-level `"id"` member of a JSON object text that is cut off after `head`, when its value is
/// a string or a number. Keys and values inside nested objects and arrays are skipped. A value that runs
/// to the end of `head` is not trusted (it may be cut), so it gives None.
fn top_level_id(head: &[u8]) -> Option<serde_json::Value> {
    let n = head.len();
    let mut depth: i32 = 0;
    let mut i = 0;
    while i < n {
        match head[i] {
            b'"' => {
                let end = string_end(head, i)?;
                if depth == 1 && &head[i + 1..end] == b"id" {
                    let k = skip_ws(head, end + 1);
                    if head.get(k) == Some(&b':') {
                        if let Some(v) = id_value(head, skip_ws(head, k + 1)) {
                            return Some(v);
                        }
                    }
                }
                i = end + 1;
                continue;
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth -= 1,
            _ => {}
        }
        i += 1;
    }
    None
}

/// The value at `k` when it is a complete string or number. None for anything else.
fn id_value(head: &[u8], k: usize) -> Option<serde_json::Value> {
    if head.get(k) == Some(&b'"') {
        let end = string_end(head, k)?;
        return serde_json::from_slice::<String>(&head[k..=end])
            .ok()
            .map(serde_json::Value::String);
    }
    let mut e = k;
    while e < head.len() && matches!(head[e], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E') {
        e += 1;
    }
    if e == head.len() {
        // The number may run on past the head.
        return None;
    }
    match serde_json::from_slice::<serde_json::Value>(&head[k..e]) {
        Ok(v) if v.is_number() => Some(v),
        _ => None,
    }
}

/// Index of the closing quote of the string that opens at `start`, or None when the text ends first.
fn string_end(buf: &[u8], start: usize) -> Option<usize> {
    let mut j = start + 1;
    while j < buf.len() && buf[j] != b'"' {
        if buf[j] == b'\\' {
            j += 1;
        }
        j += 1;
    }
    (j < buf.len()).then_some(j)
}

fn skip_ws(buf: &[u8], mut k: usize) -> usize {
    while k < buf.len() && matches!(buf[k], b' ' | b'\t' | b'\n' | b'\r') {
        k += 1;
    }
    k
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, BufReader};

    fn reply_of(head: &[u8]) -> serde_json::Value {
        serde_json::from_str(&oversize_reply(head, MAX_STDIN_LINE_BYTES)).unwrap()
    }

    #[test]
    fn the_reply_names_a_configured_limit() {
        for (max, label) in [
            (16 * 1024 * 1024, "16 MiB"),
            (4 * 1024 * 1024, "4 MiB"),
            (512 * 1024, "512 KiB"),
            (1000, "1000 bytes"),
        ] {
            let reply: serde_json::Value =
                serde_json::from_str(&oversize_reply(b"{\"id\":1,", max)).unwrap();
            assert_eq!(
                reply["error"]["message"],
                format!("[zn-gate] Invalid request: the message is larger than {label}.")
            );
        }
    }

    #[tokio::test]
    async fn reads_lines_and_eof() {
        let mut r = BufReader::new(&b"one\r\ntwo\nlast"[..]);
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Line("one".into())
        );
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Line("two".into())
        );
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Line("last".into())
        );
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn a_line_at_the_limit_is_kept_and_one_byte_over_is_not() {
        let mut r = BufReader::new(&b"abcd\nabcde\nok\n"[..]);
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Line("abcd".into())
        );
        assert!(matches!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Line("ok".into())
        );
    }

    /// 64 MiB with no newline until the end, read through a 4 KiB buffer: the line is dropped as it
    /// streams, the next line is still read, and the reader never held more than the buffer.
    #[tokio::test]
    async fn an_oversized_line_is_skipped_without_buffering_it() {
        let huge = tokio::io::repeat(b'a').take(64 * 1024 * 1024);
        let stream = huge.chain(&b"\n{\"id\":1}\n"[..]);
        let mut r = BufReader::with_capacity(4096, stream);
        assert!(matches!(
            read_line_bounded(&mut r, 1024).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 1024).await.unwrap(),
            BoundedLine::Line("{\"id\":1}".into())
        );
        assert_eq!(
            read_line_bounded(&mut r, 1024).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn an_oversized_last_line_without_newline_is_too_long() {
        let mut r = BufReader::new(&b"abcdefgh"[..]);
        assert!(matches!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Eof
        );
    }

    /// An oversized tools/call with an id gets an error reply carrying that id, and the next request on
    /// the same stream is still read.
    #[tokio::test]
    async fn oversized_request_gets_an_error_reply_with_its_id() {
        let text = "a".repeat(64 * 1024);
        let frame = format!(
            "{{\"jsonrpc\":\"2.0\",\"id\":\"req-42\",\"method\":\"tools/call\",\"params\":{{\"name\":\"analyze_prompt\",\"arguments\":{{\"text\":\"{text}\"}}}}}}\n{{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}}\n"
        );
        let mut r = BufReader::new(frame.as_bytes());
        let head = match read_line_bounded(&mut r, 1024).await.unwrap() {
            BoundedLine::TooLong(head) => head,
            other => panic!("expected TooLong, got {other:?}"),
        };
        let reply = reply_of(&head);
        assert_eq!(reply["id"], "req-42");
        assert_eq!(reply["error"]["code"], -32600);
        assert_eq!(
            reply["error"]["message"],
            "[zn-gate] Invalid request: the message is larger than 16 MiB."
        );
        assert_eq!(
            read_line_bounded(&mut r, 1024).await.unwrap(),
            BoundedLine::Line("{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}".into())
        );
    }

    #[tokio::test]
    async fn numeric_id_is_echoed() {
        let frame = format!(
            "{{\"id\": 15, \"method\":\"tools/call\",\"params\":{{\"x\":\"{}\"}}}}",
            "b".repeat(300)
        );
        let mut r = BufReader::new(frame.as_bytes());
        let head = match read_line_bounded(&mut r, 100).await.unwrap() {
            BoundedLine::TooLong(head) => head,
            other => panic!("expected TooLong, got {other:?}"),
        };
        assert_eq!(reply_of(&head)["id"], 15);
    }

    #[test]
    fn id_inside_a_nested_object_is_not_used() {
        let head = br#"{"method":"tools/call","params":{"id":"nested"},"id":3,"x":"yyyy"#;
        assert_eq!(reply_of(head)["id"], 3);
        let nested_only = br#"{"params":{"id":"nested"},"x":"yyyy"#;
        assert_eq!(reply_of(nested_only)["id"], serde_json::Value::Null);
    }

    #[test]
    fn id_that_is_not_a_string_or_number_or_is_cut_off_gives_null() {
        assert_eq!(
            reply_of(br#"{"id":null,"method":"x"#)["id"],
            serde_json::Value::Null
        );
        assert_eq!(
            reply_of(br#"{"id":{"a":1},"method":"x"#)["id"],
            serde_json::Value::Null
        );
        assert_eq!(
            reply_of(br#"{"method":"tools/call","id":"abc"#)["id"],
            serde_json::Value::Null
        );
        assert_eq!(
            reply_of(br#"{"method":"tools/call","id":12"#)["id"],
            serde_json::Value::Null
        );
        assert_eq!(reply_of(b"not json at all")["id"], serde_json::Value::Null);
    }

    #[test]
    fn reply_is_a_json_rpc_error_without_id_for_a_frame_with_no_id() {
        let reply = reply_of(br#"{"jsonrpc":"2.0","method":"notifications/x"#);
        assert_eq!(reply["jsonrpc"], "2.0");
        assert_eq!(reply["id"], serde_json::Value::Null);
        assert_eq!(reply["error"]["code"], -32600);
    }

    /// Yields its parts one `poll_read` at a time, so each part reaches the reader as its own chunk.
    struct Chunks(std::collections::VecDeque<Vec<u8>>);

    impl tokio::io::AsyncRead for Chunks {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<io::Result<()>> {
            if let Some(mut chunk) = self.0.pop_front() {
                let n = chunk.len().min(buf.remaining());
                buf.put_slice(&chunk[..n]);
                if n < chunk.len() {
                    self.0.push_front(chunk.split_off(n));
                }
            }
            std::task::Poll::Ready(Ok(()))
        }
    }

    fn chunked(parts: &[&[u8]]) -> BufReader<Chunks> {
        let parts = parts.iter().map(|p| p.to_vec()).collect();
        BufReader::with_capacity(8192, Chunks(parts))
    }

    fn line(s: &str) -> BoundedLine {
        BoundedLine::Line(s.into())
    }

    #[tokio::test]
    async fn a_line_exactly_at_the_limit_split_across_chunks_without_a_final_newline() {
        let mut r = chunked(&[b"ab", b"cd"]);
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("abcd"));
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn a_line_exactly_at_the_limit_split_across_chunks_with_a_newline() {
        let mut r = chunked(&[b"ab", b"cd\n", b"ef\n"]);
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("abcd"));
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("ef"));
    }

    #[tokio::test]
    async fn one_byte_over_the_limit_split_across_chunks_is_too_long_without_a_newline() {
        let mut r = chunked(&[b"ab", b"cde"]);
        assert!(matches!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn crlf_split_between_chunks_is_a_line_ending() {
        let mut r = chunked(&[b"abc\r", b"\nnext\r\n"]);
        assert_eq!(read_line_bounded(&mut r, 16).await.unwrap(), line("abc"));
        assert_eq!(read_line_bounded(&mut r, 16).await.unwrap(), line("next"));
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn a_lone_cr_inside_a_line_is_content() {
        let mut r = chunked(&[b"ab\r", b"cd\n"]);
        assert_eq!(read_line_bounded(&mut r, 16).await.unwrap(), line("ab\rcd"));
    }

    #[tokio::test]
    async fn a_cr_at_the_end_of_input_without_lf_is_dropped() {
        let mut r = chunked(&[b"abc\r"]);
        assert_eq!(read_line_bounded(&mut r, 16).await.unwrap(), line("abc"));
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn empty_lines_are_empty_lines_with_lf_or_crlf() {
        let mut r = chunked(&[b"\n", b"\r\n", b"\r", b"\n", b"x\n"]);
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line(""));
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line(""));
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line(""));
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("x"));
    }

    #[tokio::test]
    async fn a_line_of_exactly_max_bytes_ending_in_crlf_is_kept() {
        let mut r = BufReader::new(&b"abcd\r\nabcde\r\n"[..]);
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("abcd"));
        assert!(matches!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
    }

    #[tokio::test]
    async fn a_max_byte_line_whose_cr_arrives_in_the_next_chunk_is_kept() {
        let mut r = chunked(&[b"abcd\r", b"\n"]);
        assert_eq!(read_line_bounded(&mut r, 4).await.unwrap(), line("abcd"));
    }

    #[tokio::test]
    async fn a_multibyte_char_ending_exactly_at_the_limit_is_kept() {
        // "é" is two bytes, so "aé" is exactly three bytes.
        let mut r = chunked(&[b"a\xc3", b"\xa9\r\n", b"\xc3\xa9\n"]);
        assert_eq!(read_line_bounded(&mut r, 3).await.unwrap(), line("aé"));
        assert_eq!(read_line_bounded(&mut r, 2).await.unwrap(), line("é"));
    }

    #[tokio::test]
    async fn a_multibyte_char_split_across_chunks_counts_its_bytes() {
        // Two bytes of "é" in two chunks: a limit of one byte refuses it, a limit of two keeps it.
        let mut r = chunked(&[b"\xc3", b"\xa9\n"]);
        assert!(matches!(
            read_line_bounded(&mut r, 1).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        let mut r = chunked(&[b"\xc3", b"\xa9\n"]);
        assert_eq!(read_line_bounded(&mut r, 2).await.unwrap(), line("é"));
    }

    #[tokio::test]
    async fn invalid_utf8_is_replaced_not_refused() {
        let mut r = BufReader::new(&b"a\xffb\n"[..]);
        assert_eq!(
            read_line_bounded(&mut r, 8).await.unwrap(),
            line("a\u{FFFD}b")
        );
    }

    #[tokio::test]
    async fn head_keeps_exactly_head_bytes_even_when_a_multibyte_char_is_cut() {
        let mut bytes = vec![b'a'; HEAD_BYTES - 1];
        bytes.extend_from_slice("é".as_bytes()); // bytes HEAD_BYTES-1 and HEAD_BYTES
        bytes.extend_from_slice(b"bbb\n");
        let mut r = BufReader::new(&bytes[..]);
        match read_line_bounded(&mut r, 10).await.unwrap() {
            BoundedLine::TooLong(head) => {
                assert_eq!(head.len(), HEAD_BYTES);
                assert_eq!(head[HEAD_BYTES - 1], 0xc3);
            }
            other => panic!("expected TooLong, got {other:?}"),
        }
        assert_eq!(
            read_line_bounded(&mut r, 10).await.unwrap(),
            BoundedLine::Eof
        );
    }
}
