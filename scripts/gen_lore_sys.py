#!/usr/bin/env python3
"""Generates crates/lore-sys/src/generated.rs from Lore's C header (lore.h).

Standard library only. The header is cbindgen output with a regular layout, so a small parser
reads it: enums, structs (with the anonymous unions of lore_event_t and lore_metadata_t), type
aliases and functions. It writes

- `#[repr(C)]` structs, enum types (u32 with constants) and `extern "C"` function declarations;
- the Rust names Lore itself uses for the types (crates/lore-sys/rust-names.toml, taken from
  Lore's lore-capi/cbindgen.toml),
  so code written against Lore's Rust crate keeps its names;
- `event_json`, turning an event into the JSON Lore's own serde gives it:
  `{"tagName": <camelCase>, "data": {...}}`, camelCase field names, hashes and ids as lower-case
  hex, enums as camelCase variant names, arrays as lists.

Usage: scripts/gen_lore_sys.py [<lore.h> [<rust-names.toml> [<out.rs>]]]
(defaults: third_party/liblore/<host>/lore.h, crates/lore-sys/rust-names.toml, crates/lore-sys/src/generated.rs)
"""
import re
import sys

SCALARS = {
    "uint8_t": "u8", "uint16_t": "u16", "uint32_t": "u32", "uint64_t": "u64",
    "int8_t": "i8", "int16_t": "i16", "int32_t": "i32", "int64_t": "i64",
    "uintptr_t": "usize", "intptr_t": "isize", "bool": "bool", "char": "::std::os::raw::c_char",
    "float": "f32", "double": "f64", "size_t": "usize", "int": "::std::os::raw::c_int", "unsigned": "u32", "long": "::std::os::raw::c_long", "void": "::std::os::raw::c_void",
}
KEYWORDS = {"type", "match", "ref", "move", "fn", "impl", "loop", "use", "mod", "self", "super", "crate", "box", "where", "async", "await", "dyn", "abstract", "final", "override", "priv", "virtual", "yield", "macro", "struct", "enum", "trait", "const", "static", "mut", "pub", "in", "as", "for", "if", "else", "while", "return", "break", "continue", "let", "true", "false", "unsafe", "extern"}


def strip_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    return "\n".join(line for line in text.splitlines() if not line.startswith("#"))


def statements(text):
    """Top-level statements, each ending with ';' at brace depth 0."""
    out, depth, start = [], 0, 0
    for i, ch in enumerate(text):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        elif ch == ";" and depth == 0:
            stmt = " ".join(text[start:i].split())
            if stmt:
                out.append(stmt)
            start = i + 1
    return out


def camel(snake):
    parts = [p for p in snake.lower().split("_") if p]
    return parts[0] + "".join(p.capitalize() for p in parts[1:]) if parts else snake


def field_name(name):
    return f"r#{name}" if name in KEYWORDS else name


class Header:
    def __init__(self, text):
        self.enums = {}      # name -> [(variant, value)]
        self.structs = {}    # name -> [field]   field = dict(name, ctype, ptr, array, const, union)
        self.aliases = {}    # alias -> target C type (a struct name or scalar)
        self.functions = []  # (ret, name, [(ctype, name)])
        self.order = []      # struct names in declaration order
        self.fnptrs = {}     # typedef name -> (ret, params)
        for stmt in statements(strip_comments(text)):
            self.parse(stmt)

    def parse(self, s):
        m = re.fullmatch(r"(?:typedef )?enum (\w+) \{(.*)\}(?: \w+)?", s)
        if m:
            value, variants = -1, []
            for item in [v.strip() for v in m.group(2).split(",") if v.strip()]:
                if "=" in item:
                    name, expr = [x.strip() for x in item.split("=", 1)]
                    value = int(expr, 0)
                else:
                    name, value = item, value + 1
                variants.append((name, value))
            self.enums[m.group(1)] = variants
            return
        m = re.fullmatch(r"typedef struct (\w+) \{(.*)\} (\w+)", s)
        if m:
            self.structs[m.group(1)] = self.fields(m.group(2), m.group(1))
            self.order.append(m.group(1))
            return
        m = re.fullmatch(r"typedef ([\w ]+?\**) ?\(\*(\w+)\)\((.*)\)", s)
        if m:
            self.fnptrs[m.group(2)] = (m.group(1).strip(), m.group(3))
            return
        m = re.fullmatch(r"typedef (?:struct |enum )?(\w+) (\w+)", s)
        if m:
            self.aliases[m.group(2)] = m.group(1)
            return
        m = re.fullmatch(r"typedef struct (\w+)", s)
        if m:
            return
        m = re.fullmatch(r"(?:const )?([\w ]+?\**) ?(\w+)\((.*)\)", s)
        if m and "typedef" not in s:
            params = []
            body = m.group(3).strip()
            if body and body != "void":
                for p in self.split_params(body):
                    params.append(self.param(p))
            self.functions.append((m.group(1).strip(), m.group(2), params))
            return
        raise SystemExit(f"unparsed: {s[:120]}")

    @staticmethod
    def split_params(body):
        out, depth, cur = [], 0, ""
        for ch in body:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
            if ch == "," and depth == 0:
                out.append(cur.strip())
                cur = ""
            else:
                cur += ch
        if cur.strip():
            out.append(cur.strip())
        return out

    def param(self, p):
        m = re.fullmatch(r"(const )?(?:struct |enum )?(\w+) (\**)(\w+)", p)
        if not m:
            raise SystemExit(f"unparsed parameter: {p}")
        return {"const": bool(m.group(1)), "ctype": m.group(2), "ptr": len(m.group(3)), "name": m.group(4)}

    def fields(self, body, owner):
        out = []
        body = body.strip()
        um = re.search(r"union \{(.*?)\}", body)
        if um:
            union_fields = [self.field(f.strip()) for f in um.group(1).split(";") if f.strip()]
            body = body[: um.start()] + body[um.end():]
            for f in [f.strip() for f in body.split(";") if f.strip()]:
                out.append(self.field(f))
            out.append({"name": "u", "union": union_fields, "ctype": f"{owner}_union", "ptr": 0, "array": None, "const": False})
            return out
        for f in [f.strip() for f in body.split(";") if f.strip()]:
            out.append(self.field(f))
        return out

    @staticmethod
    def field(f):
        m = re.fullmatch(r"(\w+) \(\*(\w+)\)\((.*)\)", f)
        if m:
            return {"name": m.group(2), "fnptr": (m.group(1), m.group(3)), "ctype": None, "ptr": 0, "array": None, "const": False}
        m = re.fullmatch(r"(const )?(?:struct |enum )?(\w+) (\**)(\w+)(?:\[(\w+)\])?", f)
        if not m:
            raise SystemExit(f"unparsed field: {f}")
        return {"const": bool(m.group(1)), "ctype": m.group(2), "ptr": len(m.group(3)), "name": m.group(4), "array": m.group(5)}

    def resolve(self, ctype):
        seen = set()
        while ctype in self.aliases and ctype not in seen:
            seen.add(ctype)
            ctype = self.aliases[ctype]
        return ctype


def rust_type(h, f):
    if f.get("fnptr"):
        ret, params = f["fnptr"]
        ps = []
        for p in Header.split_params(params):
            q = h.param(p)
            ps.append(ptr_type(h, q["ctype"], q["ptr"], q["const"]))
        r = "" if ret == "void" else f" -> {SCALARS.get(ret, ret)}"
        return f"Option<unsafe extern \"C\" fn({', '.join(ps)}){r}>"
    t = ptr_type(h, f["ctype"], f["ptr"], f["const"])
    if f["array"]:
        t = f"[{t}; {f['array']}]"
    return t


def ptr_type(h, ctype, ptr, const):
    base = SCALARS.get(ctype, ctype)
    for _ in range(ptr):
        base = f"*{'const' if const else 'mut'} {base}"
    return base


def enum_prefix(variants):
    names = [v for v, _ in variants]
    if len(names) == 1:
        return names[0].rsplit("_", 1)[0] + "_"
    prefix = names[0]
    for n in names[1:]:
        while not n.startswith(prefix):
            prefix = prefix[:-1]
    return prefix[: prefix.rfind("_") + 1]


def main(header_path, cbindgen_path, out_path):
    h = Header(open(header_path, encoding="utf-8").read())
    renames = {}
    section = None
    for line in open(cbindgen_path, encoding="utf-8"):
        line = line.strip()
        if line.startswith("["):
            section = line
            continue
        m = re.fullmatch(r'"(\w+)" = "(\w+)"', line)
        if section == "[export.rename]" and m:
            renames[m.group(2)] = m.group(1)
    version = re.search(r'#define LORE_INTERFACE_VERSION "([^"]+)"', open(header_path, encoding="utf-8").read()).group(1)

    o = []
    w = o.append
    w("// Generated by scripts/gen_lore_sys.py from Lore's lore.h. Do not edit.")
    w("#![allow(non_camel_case_types, non_upper_case_globals, dead_code, clippy::all)]")
    w("use serde_json::{Map, Value};")
    w("use crate::json::*;")
    w(f'pub const LORE_INTERFACE_VERSION: &str = "{version}";')
    w("")
    for name, variants in h.enums.items():
        w(f"pub type {name} = {'i32' if any(val < 0 for _, val in variants) else 'u32'};")
        for v, val in variants:
            w(f"pub const {v}: {name} = {val};")
    for name, (ret, params) in h.fnptrs.items():
        ps = [ptr_type(h, q["ctype"], q["ptr"], q["const"]) for q in (h.param(p) for p in Header.split_params(params)) ] if params.strip() not in ("", "void") else []
        r = "" if ret == "void" else " -> " + (ptr_type(h, ret.rstrip("*").strip(), ret.count("*"), False) if "*" in ret else SCALARS.get(ret, ret))
        w(f"pub type {name} = Option<unsafe extern \"C\" fn({', '.join(ps)}){r}>;")
    for alias, target in h.aliases.items():
        t = SCALARS.get(target, target)
        w(f"pub type {alias} = {t};")
    for name in h.order:
        fields = h.structs[name]
        for f in fields:
            if f.get("union"):
                w("#[repr(C)]\n#[derive(Clone, Copy)]")
                w(f"pub union {f['ctype']} {{")
                for uf in f["union"]:
                    w(f"    pub {field_name(uf['name'])}: {rust_type(h, uf)},")
                w("}")
        w("#[repr(C)]\n#[derive(Clone, Copy)]")
        w(f"pub struct {name} {{")
        for f in fields:
            t = f["ctype"] if f.get("union") else rust_type(h, f)
            w(f"    pub {field_name(f['name'])}: {t},")
        w("}")
        w(f"impl Default for {name} {{ fn default() -> Self {{ unsafe {{ ::std::mem::zeroed() }} }} }}")
    # Lore's own Rust names.
    for c, r in sorted(renames.items(), key=lambda kv: kv[1]):
        if c in h.structs or c in h.enums or c in h.aliases:
            w(f"pub type {r} = {c};")

    w("pub mod raw {\n    use super::*;")
    w('    #[link(name = "lore")]\n    unsafe extern "C" {')
    for ret, name, params in h.functions:
        ps = ", ".join(f"{field_name(p['name'])}: {ptr_type(h, p['ctype'], p['ptr'], p['const'])}" for p in params)
        r = "" if ret == "void" else f" -> {ptr_type(h, ret.rstrip('*').strip(), ret.count('*'), False) if '*' in ret else SCALARS.get(ret, ret)}"
        w(f"        pub fn {name}({ps}){r};")
    w("    }\n}")
    # Calls that report through a callback, as `extern "C" fn(&globals, &args, callback)` like
    # Lore's Rust interface (the status they return is reported again by the Complete event).
    for ret, name, params in h.functions:
        if not params or params[-1]["ctype"] != "lore_event_callback_config_t" or params[-1]["ptr"]:
            continue
        if any(p["ptr"] != 1 or not p["const"] for p in params[:-1]):
            continue
        ps = ", ".join(f"{field_name(p['name'])}: &{SCALARS.get(p['ctype'], p['ctype'])}" for p in params[:-1])
        args = ", ".join(field_name(p["name"]) for p in params)
        w(f"pub extern \"C\" fn {name}({ps}, {field_name(params[-1]['name'])}: lore_event_callback_config_t) {{ unsafe {{ raw::{name}({args}); }} }}")
    w("/// Shuts the library down; call it once every call has ended (see lore.h).")
    w("pub fn lore_shutdown() -> i32 { unsafe { raw::lore_shutdown() } }")

    # JSON
    def value_expr(f, expr):
        """Rust expression turning field `expr` (an lvalue of the field's type) into a Value."""
        if f.get("fnptr") or (f["ptr"] and not (f["ctype"] == "char")):
            return None
        ctype = f["ctype"]
        if f["array"]:
            if ctype in SCALARS:
                return f"Value::from({expr}.to_vec())"
            inner = value_expr({"ctype": ctype, "ptr": 0, "array": None}, "*item")
            return f"Value::Array({expr}.iter().map(|item| {inner}).collect())" if inner else None
        res = h.resolve(ctype)
        if res in h.enums:
            return f"enum_{res}({expr})"
        if res in SCALARS:
            return f"Value::from({expr})"
        if res in h.structs:
            return f"json_{res}(&{expr})"
        return None

    def struct_json(name):
        fields = h.structs[name]
        names = [f["name"] for f in fields]
        if name == "lore_string_t":
            return "string_json(v)"
        if name == "lore_address_t":
            # Lore's serde writes an address as "<hash>-<context>" (its Display).
            return 'Value::from(format!("{}-{}", json_lore_hash_t(&v.hash).as_str().unwrap_or(""), json_lore_context_t(&v.context).as_str().unwrap_or("")))'
        if len(fields) == 1 and fields[0]["array"] and fields[0]["ctype"] == "uint8_t":
            return f"hex_json(&v.{field_name(fields[0]['name'])})"
        if names == ["ptr", "count"]:
            el = h.resolve(fields[0]["ctype"])
            inner = value_expr({"ctype": el, "ptr": 0, "array": None}, "*item")
            if inner is None:
                return "Value::Null"
            return f"array_json(v.ptr, v.count, |item| {inner})"
        if any(f.get("union") for f in fields):
            return None
        lines = ["{ let mut m = Map::new();"]
        for f in fields:
            e = value_expr(f, f"v.{field_name(f['name'])}")
            if e is not None:
                lines.append(f'  m.insert("{camel(f["name"])}".into(), {e});')
        lines.append("  Value::Object(m) }")
        return "\n".join(lines)

    for name, variants in h.enums.items():
        prefix = enum_prefix(variants)
        w(f"pub fn enum_{name}(v: {name}) -> Value {{ match v {{")
        for v, val in variants:
            w(f'    {val} => Value::from("{camel(v[len(prefix):])}"),')
        w("    other => Value::from(other) } }")
    for name in h.order:
        body = struct_json(name)
        if body is None:
            continue
        w(f"pub fn json_{name}(v: &{name}) -> Value {{ {body} }}")

    # Metadata values: Lore's serde gives {"tagName": "<kind>", "data": value}.
    if "lore_metadata_t" in h.structs:
        meta = [f for f in h.structs["lore_metadata_t"] if f.get("union")][0]["union"]
        kinds = [v for v in h.enums.get("lore_metadata_type_t", [])]
        w("pub fn json_lore_metadata_t(v: &lore_metadata_t) -> Value { unsafe { match v.tag {")
        for f in meta:
            match = [val for vn, val in kinds if vn.lower().endswith("_" + f["name"].lower())]
            if not match:
                continue
            e = value_expr(f, f"v.u.{field_name(f['name'])}")
            if e:
                w(f'    {match[0]} => {{ let mut m = Map::new(); m.insert("tagName".into(), Value::from("{camel(f["name"])}")); m.insert("data".into(), {e}); Value::Object(m) }}')
        w("    _ => Value::Null } } }")

    # Events
    ev = h.structs["lore_event_t"]
    union = [f for f in ev if f.get("union")][0]["union"]
    tags = h.enums["lore_event_id_t"]
    if len(tags) != len(union):
        raise SystemExit(f"{len(tags)} event tags but {len(union)} union members")
    w("/// The JSON Lore's serde gives this event: `{\"tagName\": ..., \"data\": ...}`.")
    w("pub fn event_json(e: &lore_event_t) -> Value { unsafe {")
    w("    let (tag, data) = match e.tag {")
    for (tag, val), f in zip(tags, union):
        e = value_expr(f, f"e.u.{field_name(f['name'])}") or "Value::Null"
        w(f'        {val} => ("{camel(f["name"])}", {e}),')
    w('        _ => ("unknown", Value::Null),')
    w("    };")
    w('    let mut m = Map::new(); m.insert("tagName".into(), Value::from(tag)); m.insert("data".into(), data); Value::Object(m)')
    w("} }")
    w("/// The event tag's name, camelCase (as `tagName`).")
    w("pub fn event_tag_name(tag: u32) -> &'static str { match tag {")
    for (tag, val), f in zip(tags, union):
        w(f'    {val} => "{camel(f["name"])}",')
    w('    _ => "unknown" } }')
    open(out_path, "w", encoding="utf-8").write("\n".join(o) + "\n")
    print(f"{len(h.structs)} structs, {len(h.enums)} enums, {len(h.functions)} functions, {len(tags)} events -> {out_path}")


if __name__ == "__main__":
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    import platform
    host = ("aarch64" if platform.machine().lower() in ("arm64", "aarch64") else "x86_64") + {"darwin": "-apple-darwin", "win32": "-pc-windows-msvc"}.get(sys.platform, "-unknown-linux-gnu")
    defaults = [root / "third_party/liblore" / host / "lore.h", root / "crates/lore-sys/rust-names.toml", root / "crates/lore-sys/src/generated.rs"]
    args = sys.argv[1:4] + [str(d) for d in defaults[len(sys.argv[1:4]):]]
    main(*args)
