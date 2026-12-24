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
            if line.len() + take > max {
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

    /// A reader that hands out at most `cap` bytes per read, so the limit is tested across buffer edges.
    fn reader(data: &[u8], cap: usize) -> BufReader<&[u8]> {
        BufReader::with_capacity(cap, data)
    }

    #[tokio::test]
    async fn a_limit_of_zero_keeps_only_empty_lines() {
        let mut r = reader(b"\nx\n\ny", 8);
        assert_eq!(
            read_line_bounded(&mut r, 0).await.unwrap(),
            BoundedLine::Line(String::new())
        );
        assert!(matches!(
            read_line_bounded(&mut r, 0).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 0).await.unwrap(),
            BoundedLine::Line(String::new())
        );
        // The last line has no newline and is one byte over a limit of zero.
        assert!(matches!(
            read_line_bounded(&mut r, 0).await.unwrap(),
            BoundedLine::TooLong(_)
        ));
        assert_eq!(
            read_line_bounded(&mut r, 0).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn a_huge_limit_does_not_overflow() {
        for max in [
            u32::MAX as usize,
            u32::MAX as usize + 1,
            usize::MAX / 2,
            usize::MAX,
        ] {
            let mut r = reader(b"abc\ndef", 2);
            assert_eq!(
                read_line_bounded(&mut r, max).await.unwrap(),
                BoundedLine::Line("abc".into())
            );
            assert_eq!(
                read_line_bounded(&mut r, max).await.unwrap(),
                BoundedLine::Line("def".into())
            );
            assert_eq!(
                read_line_bounded(&mut r, max).await.unwrap(),
                BoundedLine::Eof
            );
        }
    }

    /// The limit must hold when the line, its newline or the limit itself falls on a buffer edge.
    #[tokio::test]
    async fn the_limit_holds_at_every_buffer_size() {
        for cap in 1..=12 {
            let mut r = reader(b"abcd\nabcde\nabcde\r\nabcd", cap);
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Line("abcd".into()),
                "cap {cap}"
            );
            assert!(
                matches!(
                    read_line_bounded(&mut r, 4).await.unwrap(),
                    BoundedLine::TooLong(_)
                ),
                "cap {cap}"
            );
            assert!(
                matches!(
                    read_line_bounded(&mut r, 4).await.unwrap(),
                    BoundedLine::TooLong(_)
                ),
                "cap {cap}"
            );
            // At the limit with no newline at the end of the input.
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Line("abcd".into()),
                "cap {cap}"
            );
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Eof,
                "cap {cap}"
            );
        }
    }

    #[tokio::test]
    async fn an_oversized_line_ending_in_crlf_does_not_swallow_the_next_line() {
        for cap in [1, 3, 64] {
            let mut r = reader(b"abcdefgh\r\nok\r\n", cap);
            assert!(matches!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::TooLong(_)
            ));
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Line("ok".into()),
                "cap {cap}"
            );
        }
    }

    /// The limit counts bytes, not characters.
    #[tokio::test]
    async fn the_limit_counts_bytes_not_characters() {
        // "é" is 2 bytes, the grinning-face emoji is 4.
        let cases: [(&str, usize, bool); 8] = [
            ("é", 2, true),
            ("é", 1, false),
            ("éé", 4, true),
            ("éé", 3, false),
            ("\u{1F600}", 4, true),
            ("\u{1F600}", 3, false),
            ("a\u{1F600}", 4, false),
            ("a\u{1F600}", 5, true),
        ];
        for (text, max, kept) in cases {
            for cap in [1, 2, 3, 64] {
                let mut input = text.as_bytes().to_vec();
                input.push(b'\n');
                let mut r = reader(&input, cap);
                let got = read_line_bounded(&mut r, max).await.unwrap();
                if kept {
                    assert_eq!(got, BoundedLine::Line(text.into()), "{text:?} max {max}");
                } else {
                    assert!(matches!(got, BoundedLine::TooLong(_)), "{text:?} max {max}");
                }
                assert_eq!(
                    read_line_bounded(&mut r, max).await.unwrap(),
                    BoundedLine::Eof
                );
            }
        }
    }

    /// A multi-byte character that arrives in several reads is decoded whole, not replaced.
    #[tokio::test]
    async fn a_character_split_across_reads_is_decoded_whole() {
        for cap in [1, 2, 3] {
            let mut r = reader("é\u{1F600}x\n".as_bytes(), cap);
            assert_eq!(
                read_line_bounded(&mut r, 64).await.unwrap(),
                BoundedLine::Line("é\u{1F600}x".into()),
                "cap {cap}"
            );
        }
    }

    #[tokio::test]
    async fn invalid_utf8_is_replaced_and_does_not_fail() {
        let mut r = reader(b"a\xffb\n\xc3\n", 4);
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Line("a\u{FFFD}b".into())
        );
        // A lone lead byte at the end of a line.
        assert_eq!(
            read_line_bounded(&mut r, 16).await.unwrap(),
            BoundedLine::Line("\u{FFFD}".into())
        );
    }

    #[tokio::test]
    async fn the_head_of_an_oversized_line_is_capped_at_head_bytes() {
        for (len, expect) in [
            (HEAD_BYTES - 1, HEAD_BYTES - 1),
            (HEAD_BYTES, HEAD_BYTES),
            (HEAD_BYTES + 1, HEAD_BYTES),
            (3 * HEAD_BYTES + 5, HEAD_BYTES),
        ] {
            for cap in [7, 4096, 64 * 1024] {
                let mut input = vec![b'a'; len];
                input.push(b'\n');
                let mut r = reader(&input, cap);
                match read_line_bounded(&mut r, 10).await.unwrap() {
                    BoundedLine::TooLong(head) => {
                        assert_eq!(head.len(), expect, "len {len} cap {cap}")
                    }
                    other => panic!("expected TooLong, got {other:?}"),
                }
            }
        }
        // A line of exactly HEAD_BYTES at a limit of HEAD_BYTES is kept whole.
        let mut input = vec![b'a'; HEAD_BYTES];
        input.push(b'\n');
        let mut r = reader(&input, 100);
        assert_eq!(
            read_line_bounded(&mut r, HEAD_BYTES).await.unwrap(),
            BoundedLine::Line("a".repeat(HEAD_BYTES))
        );
    }

    /// The head can end in the middle of a character; the reply must still be valid JSON.
    #[tokio::test]
    async fn a_head_cut_inside_a_character_still_gives_a_reply() {
        let mut input = b"a".to_vec();
        input.extend("é".repeat(3000).as_bytes());
        input.push(b'\n');
        let mut r = reader(&input, 4096);
        let BoundedLine::TooLong(head) = read_line_bounded(&mut r, 10).await.unwrap() else {
            panic!("expected TooLong");
        };
        assert_eq!(head.len(), HEAD_BYTES);
        assert!(
            std::str::from_utf8(&head).is_err(),
            "the cut is mid-character"
        );
        let reply = reply_of(&head);
        assert_eq!(reply["id"], serde_json::Value::Null);
        assert_eq!(reply["error"]["code"], -32600);
    }

    #[test]
    fn an_empty_head_gives_a_reply_with_a_null_id() {
        let reply = reply_of(b"");
        assert_eq!(reply["id"], serde_json::Value::Null);
        assert_eq!(reply["jsonrpc"], "2.0");
    }

    #[tokio::test]
    async fn empty_input_and_empty_lines() {
        let mut r = reader(b"", 8);
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Eof
        );
        for input in [&b"\n"[..], b"\r\n", b"\r"] {
            let mut r = reader(input, 8);
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Line(String::new()),
                "{input:?}"
            );
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Eof,
                "{input:?}"
            );
        }
        let mut r = reader(b"\n\n\n", 2);
        for _ in 0..3 {
            assert_eq!(
                read_line_bounded(&mut r, 4).await.unwrap(),
                BoundedLine::Line(String::new())
            );
        }
        assert_eq!(
            read_line_bounded(&mut r, 4).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[tokio::test]
    async fn very_many_tiny_lines_are_all_read() {
        const N: usize = 200_000;
        let input = "x\n".repeat(N);
        let mut r = reader(input.as_bytes(), 4096);
        let mut n = 0;
        loop {
            match read_line_bounded(&mut r, 1).await.unwrap() {
                BoundedLine::Line(l) => {
                    assert_eq!(l, "x");
                    n += 1;
                }
                BoundedLine::Eof => break,
                BoundedLine::TooLong(_) => panic!("a one byte line is within a limit of 1"),
            }
        }
        assert_eq!(n, N);
    }

    /// Oversized lines between tiny ones neither stop the stream nor leak into the next line.
    #[tokio::test]
    async fn tiny_and_oversized_lines_alternate() {
        let mut input = Vec::new();
        for _ in 0..1000 {
            input.extend_from_slice(b"ok\nabcdefghij\n");
        }
        let mut r = reader(&input, 5);
        for _ in 0..1000 {
            assert_eq!(
                read_line_bounded(&mut r, 8).await.unwrap(),
                BoundedLine::Line("ok".into())
            );
            assert!(matches!(
                read_line_bounded(&mut r, 8).await.unwrap(),
                BoundedLine::TooLong(_)
            ));
        }
        assert_eq!(
            read_line_bounded(&mut r, 8).await.unwrap(),
            BoundedLine::Eof
        );
    }

    #[test]
    fn the_size_label_at_unit_boundaries() {
        for (max, label) in [
            (0, "0 bytes".to_string()),
            (1, "1 bytes".to_string()),
            (1023, "1023 bytes".to_string()),
            (1024, "1 KiB".to_string()),
            (1025, "1025 bytes".to_string()),
            (1536, "1536 bytes".to_string()),
            (1024 * 1024 - 1024, "1023 KiB".to_string()),
            (1024 * 1024 - 1, "1048575 bytes".to_string()),
            (1024 * 1024, "1 MiB".to_string()),
            (1024 * 1024 + 1, "1048577 bytes".to_string()),
            (1024 * 1024 + 1024, "1025 KiB".to_string()),
            (u32::MAX as usize, format!("{} bytes", u32::MAX)),
            (usize::MAX, format!("{} bytes", usize::MAX)),
        ] {
            let reply: serde_json::Value =
                serde_json::from_str(&oversize_reply(b"{\"id\":1}", max)).unwrap();
            assert_eq!(
                reply["error"]["message"],
                format!("[zn-gate] Invalid request: the message is larger than {label}."),
                "max {max}"
            );
        }
    }
}
