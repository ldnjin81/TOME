//! Lore's C library (liblore) for Rust, generated from its header (scripts/gen_lore_sys.py).
//!
//! The crate is named `lore` and keeps the names of Lore's own Rust interface: the types under
//! their Rust names (`LoreGlobalArgs`, `LoreRevisionSyncArgs`, ...) and each callback function as
//! `extern "C" fn(&globals, &args, callback)`. The modules `interface`, `repository`, `revision`,
//! ... all hold the whole set, so paths written for Lore's crate keep working.
//!
//! Strings and arrays passed in point at memory this crate keeps for the current thread; it is
//! freed some [`release_args`] calls later. Lore copies argument data before a call returns, so
//! the caller releases right after each call.

mod generated;
mod json;

use std::cell::RefCell;

pub use generated::*;

pub mod interface {
    pub use crate::generated::*;
    pub use crate::{LoreEvent, release_args};
}
pub mod auth { pub use crate::generated::*; }
pub mod branch { pub use crate::generated::*; }
pub mod file { pub use crate::generated::*; }
pub mod lock { pub use crate::generated::*; }
pub mod notification { pub use crate::generated::*; }
pub mod repository { pub use crate::generated::*; }
pub mod revision { pub use crate::generated::*; }

/// An event as the callback receives it.
pub type LoreEvent = lore_event_t;

/// How many releases a string or array outlives. Arguments can be built across other Lore calls
/// (TOME asks Lore for the login while building a call's globals, after the call's own args), and
/// each of those calls releases; memory made before them must stay until the call that uses it
/// has returned. Such nesting is a few calls deep, so the last generations are kept.
const KEPT_GENERATIONS: usize = 16;

thread_local! {
    static ARENA: RefCell<std::collections::VecDeque<Vec<Box<dyn std::any::Any>>>> = RefCell::new(std::collections::VecDeque::from([Vec::new()]));
}

/// Keeps `items` alive until enough [`release_args`] calls have passed and returns where they
/// are. Moving the box into the arena does not move the heap memory the pointer names.
fn keep<T: Copy + 'static>(items: Vec<T>) -> *const T {
    if items.is_empty() {
        return std::ptr::null();
    }
    let boxed: Box<[T]> = items.into_boxed_slice();
    let ptr = boxed.as_ptr();
    ARENA.with(|a| a.borrow_mut().back_mut().unwrap().push(Box::new(boxed)));
    ptr
}

/// Call after each Lore call returns (Lore has copied its arguments by then). Frees what was
/// made [`KEPT_GENERATIONS`] releases ago on this thread.
pub fn release_args() {
    ARENA.with(|a| {
        let mut a = a.borrow_mut();
        a.push_back(Vec::new());
        while a.len() > KEPT_GENERATIONS {
            a.pop_front();
        }
    });
}

impl lore_string_t {
    /// A string Lore reads, kept until [`release_args`].
    pub fn from_bytes(bytes: &[u8]) -> Self {
        if bytes.is_empty() {
            return Self::default();
        }
        let mut owned = bytes.to_vec();
        owned.push(0);
        let len = bytes.len();
        let ptr = keep(owned) as *const std::os::raw::c_char;
        lore_string_t { string: ptr, length: len }
    }

    /// The text Lore handed in (valid while the callback runs), lossily decoded.
    pub fn as_str(&self) -> std::borrow::Cow<'_, str> {
        if self.string.is_null() || self.length == 0 {
            return std::borrow::Cow::Borrowed("");
        }
        // SAFETY: Lore gives `length` bytes at `string`.
        let bytes = unsafe { std::slice::from_raw_parts(self.string as *const u8, self.length) };
        String::from_utf8_lossy(bytes)
    }
}

impl lore_string_array_t {
    pub fn from_vec(items: Vec<lore_string_t>) -> Self {
        let count = items.len();
        lore_string_array_t { ptr: keep(items), count }
    }
}
