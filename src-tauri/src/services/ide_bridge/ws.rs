use std::io::{self, BufReader, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

const WS_MAGIC_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_FRAME_LEN: usize = 512 * 1024;

fn sha1_digest(input: &[u8]) -> [u8; 20] {
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).saturating_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut state_words: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    for chunk in msg.as_chunks::<64>().0 {
        let mut words = [0u32; 80];
        for (idx, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            words[idx] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for idx in 16..80 {
            words[idx] = (words[idx - 3] ^ words[idx - 8] ^ words[idx - 14] ^ words[idx - 16])
                .rotate_left(1);
        }
        let [mut reg_a, mut reg_b, mut reg_c, mut reg_d, mut reg_e] = state_words;
        for (idx, &word) in words.iter().enumerate() {
            let (round_fn, round_k) = match idx {
                0..=19 => ((reg_b & reg_c) | ((!reg_b) & reg_d), 0x5A82_7999u32),
                20..=39 => (reg_b ^ reg_c ^ reg_d, 0x6ED9_EBA1u32),
                40..=59 => (
                    (reg_b & reg_c) | (reg_b & reg_d) | (reg_c & reg_d),
                    0x8F1B_BCDCu32,
                ),
                _ => (reg_b ^ reg_c ^ reg_d, 0xCA62_C1D6u32),
            };
            let temp = reg_a
                .rotate_left(5)
                .wrapping_add(round_fn)
                .wrapping_add(reg_e)
                .wrapping_add(round_k)
                .wrapping_add(word);
            reg_e = reg_d;
            reg_d = reg_c;
            reg_c = reg_b.rotate_left(30);
            reg_b = reg_a;
            reg_a = temp;
        }
        state_words[0] = state_words[0].wrapping_add(reg_a);
        state_words[1] = state_words[1].wrapping_add(reg_b);
        state_words[2] = state_words[2].wrapping_add(reg_c);
        state_words[3] = state_words[3].wrapping_add(reg_d);
        state_words[4] = state_words[4].wrapping_add(reg_e);
    }

    let mut out = [0u8; 20];
    for (idx, word) in state_words.iter().enumerate() {
        out[idx * 4..idx * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(char::from(TABLE[((triple >> 18) & 0x3F) as usize]));
        out.push(char::from(TABLE[((triple >> 12) & 0x3F) as usize]));
        out.push(if chunk.len() > 1 {
            char::from(TABLE[((triple >> 6) & 0x3F) as usize])
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            char::from(TABLE[(triple & 0x3F) as usize])
        } else {
            '='
        });
    }
    out
}

pub fn compute_websocket_accept(client_key: &str) -> String {
    let combined = format!("{}{}", client_key.trim(), WS_MAGIC_GUID);
    base64_encode(&sha1_digest(combined.as_bytes()))
}

pub fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    let mut header = Vec::with_capacity(10);
    header.push(0x80 | (opcode & 0x0F));
    if payload.len() <= 125 {
        header.push(u8::try_from(payload.len()).unwrap_or(125));
    } else if let Ok(len16) = u16::try_from(payload.len()) {
        header.push(126);
        header.extend_from_slice(&len16.to_be_bytes());
    } else {
        header.push(127);
        header.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    stream.write_all(&header)?;
    stream.write_all(payload)?;
    stream.flush()
}

pub fn read_ws_frame(
    reader: &mut BufReader<TcpStream>,
    idle_timeout: Duration,
    frame_timeout: Duration,
) -> io::Result<Option<(u8, Vec<u8>)>> {
    if reader.buffer().is_empty() {
        let _ = reader.get_ref().set_read_timeout(Some(idle_timeout));
    }
    let mut b0 = [0u8; 1];
    match reader.read_exact(&mut b0) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(err) => return Err(err),
    }
    let _ = reader.get_ref().set_read_timeout(Some(frame_timeout));
    let mut b1 = [0u8; 1];
    reader.read_exact(&mut b1)?;
    let head = [b0[0], b1[0]];
    let opcode = head[0] & 0x0F;
    let masked = (head[1] & 0x80) != 0;
    let raw_len = head[1] & 0x7F;
    let payload_len: usize = match raw_len {
        0..=125 => usize::from(raw_len),
        126 => {
            let mut ext = [0u8; 2];
            reader.read_exact(&mut ext)?;
            usize::from(u16::from_be_bytes(ext))
        }
        _ => {
            let mut ext = [0u8; 8];
            reader.read_exact(&mut ext)?;
            usize::try_from(u64::from_be_bytes(ext))
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "frame too large"))?
        }
    };
    if payload_len > MAX_WS_FRAME_LEN {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame exceeds cap",
        ));
    }
    let mask = if masked {
        let mut m = [0u8; 4];
        reader.read_exact(&mut m)?;
        Some(m)
    } else {
        None
    };
    let mut data = vec![0u8; payload_len];
    reader.read_exact(&mut data)?;
    if let Some(m) = mask {
        for (i, byte) in data.iter_mut().enumerate() {
            *byte ^= m[i % 4];
        }
    }
    Ok(Some((opcode, data)))
}

#[cfg(test)]
mod tests {
    use super::compute_websocket_accept;

    #[test]
    fn computes_rfc6455_websocket_accept_vector() {
        assert_eq!(
            compute_websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }
}
