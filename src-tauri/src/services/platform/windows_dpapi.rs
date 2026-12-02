#![cfg(target_os = "windows")]
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use windows_sys::Win32::Foundation::{LocalFree, HLOCAL};
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

struct LocalBlobGuard {
    ptr: *mut u8,
    len: usize,
    wipe: bool,
}

impl Drop for LocalBlobGuard {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            if self.wipe && self.len > 0 {
                // SAFETY: `self.ptr` points to `self.len` writable plaintext bytes allocated by DPAPI.
                unsafe {
                    std::ptr::write_bytes(self.ptr, 0, self.len);
                }
            }
            // SAFETY: `self.ptr` was allocated by `CryptProtectData` / `CryptUnprotectData` via `LocalAlloc`.
            unsafe {
                let _ = LocalFree(self.ptr.cast::<c_void>() as HLOCAL);
            }
        }
    }
}

pub(super) fn protect_utf8(value: &str) -> Option<String> {
    let raw = value.as_bytes();
    let len = u32::try_from(raw.len()).ok()?;
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: len,
        pbData: raw.as_ptr().cast_mut(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: `in_blob` points to `raw` for the duration of this synchronous FFI call; `out_blob` is writable.
    let ok = unsafe {
        CryptProtectData(
            &raw const in_blob,
            null(),
            null(),
            null_mut(),
            null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &raw mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return None;
    }
    let _guard = LocalBlobGuard {
        ptr: out_blob.pbData,
        len: usize::try_from(out_blob.cbData).unwrap_or(0),
        wipe: false,
    };
    let out_len = usize::try_from(out_blob.cbData).ok()?;
    // SAFETY: `out_blob.pbData` is valid for `out_len` initialized bytes until `_guard` drops.
    let cipher = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_len) };
    Some(STANDARD.encode(cipher))
}

pub(super) fn unprotect_utf8(b64_blob: &str) -> Option<String> {
    let mut raw = STANDARD.decode(b64_blob.trim()).ok()?;
    let len = u32::try_from(raw.len()).ok()?;
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: len,
        pbData: raw.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: `in_blob` points to decoded cipher bytes and `out_blob` receives DPAPI `LocalAlloc` plaintext.
    let ok = unsafe {
        CryptUnprotectData(
            &raw const in_blob,
            null_mut(),
            null(),
            null_mut(),
            null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &raw mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return None;
    }
    let _guard = LocalBlobGuard {
        ptr: out_blob.pbData,
        len: usize::try_from(out_blob.cbData).unwrap_or(0),
        wipe: true,
    };
    let out_len = usize::try_from(out_blob.cbData).ok()?;
    // SAFETY: `out_blob.pbData` holds `out_len` decrypted bytes until `_guard` wipes and frees it.
    let plain = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_len) };
    std::str::from_utf8(plain).ok().map(str::to_string)
}
