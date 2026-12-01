//! Helpers the generated JSON conversion uses.
use serde_json::Value;

use crate::generated::lore_string_t;

pub fn string_json(v: &lore_string_t) -> Value {
    Value::from(v.as_str())
}

pub fn hex_json(bytes: &[u8]) -> Value {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    Value::from(s)
}

pub fn array_json<T>(ptr: *const T, count: usize, item: impl Fn(&T) -> Value) -> Value {
    if ptr.is_null() || count == 0 {
        return Value::Array(Vec::new());
    }
    // SAFETY: Lore hands `count` elements at `ptr`, valid while the callback runs.
    let items = unsafe { std::slice::from_raw_parts(ptr, count) };
    Value::Array(items.iter().map(item).collect())
}
