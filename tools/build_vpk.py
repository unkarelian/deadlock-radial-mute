#!/usr/bin/env python3
"""
Pure-Python Source 2 Panorama compiler & VPK v2 packer for Deadlock.

Compiles:
  - .js  -> .vjs_c  (Source 2 resource v4: RED2 + raw UTF-8 DATA)
  - .css -> .vcss_c (Source 2 resource v3: RED2 + CRC/dep-header UTF-8 DATA + SrMa)
  - .vxml_c hook    (clones base team_chat_status.vxml_c LaCo KV3 v5 AST and injects
                     our <styles> and <scripts> includes with exact KV3 v5 encoding)

Packs everything into a single self-contained VPK v2 archive (pakXX_dir.vpk).
"""

import argparse
import os
import shutil
import struct
import sys
import zlib
from pathlib import Path

DEADLOCK_CITADEL = Path.home() / ".local/share/Steam/steamapps/common/Deadlock/game/citadel"
KV3_V5_MAGIC = b"\x053VK"
KV3_V5_TRAILER = b"\x00\xdd\xee\xff"


# ---------------------------------------------------------------------------
# LZ4 block decompression (for reading Valve's existing KV3 v5 LaCo blocks)
# ---------------------------------------------------------------------------
def lz4_decompress(src: bytes, out_len: int) -> bytes:
    out = bytearray()
    i = 0
    n = len(src)
    while i < n and len(out) < out_len:
        token = src[i]
        i += 1
        lit_len = token >> 4
        if lit_len == 15:
            while i < n:
                b = src[i]
                i += 1
                lit_len += b
                if b != 255:
                    break
        out.extend(src[i : i + lit_len])
        i += lit_len
        if len(out) >= out_len or i >= n:
            break
        offset = src[i] | (src[i + 1] << 8)
        i += 2
        match_len = (token & 0x0F) + 4
        if (token & 0x0F) == 15:
            while i < n:
                b = src[i]
                i += 1
                match_len += b
                if b != 255:
                    break
        start = len(out) - offset
        for k in range(match_len):
            out.append(out[start + k])
    return bytes(out)


# ---------------------------------------------------------------------------
# VPK v2 reader (to extract base template blocks from Deadlock's pak01_dir.vpk)
# ---------------------------------------------------------------------------
def read_vpk_entry(vpk_dir_file: Path, target_path: str) -> bytes:
    base_dir = vpk_dir_file.parent
    prefix = vpk_dir_file.name.replace("_dir.vpk", "")
    with open(vpk_dir_file, "rb") as f:
        sig, ver, tree_size = struct.unpack("<III", f.read(12))
        if sig != 0x55AA1234:
            raise ValueError(f"Not a VPK file: {vpk_dir_file}")
        if ver == 2:
            f.read(16)
        tree = f.read(tree_size)
        data_start = f.tell()
        pos = 0
        while pos < len(tree):
            end = tree.index(b"\x00", pos)
            ext = tree[pos:end].decode("utf-8", "replace")
            pos = end + 1
            if not ext:
                break
            while True:
                end = tree.index(b"\x00", pos)
                path = tree[pos:end].decode("utf-8", "replace")
                pos = end + 1
                if not path:
                    break
                while True:
                    end = tree.index(b"\x00", pos)
                    name = tree[pos:end].decode("utf-8", "replace")
                    pos = end + 1
                    if not name:
                        break
                    crc, preload, arch_idx, entry_off, entry_len, term = struct.unpack(
                        "<IHHIIH", tree[pos : pos + 18]
                    )
                    preload_data = tree[pos + 18 : pos + 18 + preload]
                    pos += 18 + preload
                    full = f"{path}/{name}.{ext}" if path != " " else f"{name}.{ext}"
                    if full == target_path:
                        data = preload_data
                        if entry_len > 0:
                            if arch_idx == 0x7FFF:
                                f.seek(data_start + entry_off)
                                data += f.read(entry_len)
                            else:
                                arch_file = base_dir / f"{prefix}_{arch_idx:03d}.vpk"
                                with open(arch_file, "rb") as af:
                                    af.seek(entry_off)
                                    data += af.read(entry_len)
                        return data
    raise FileNotFoundError(f"{target_path} not found in {vpk_dir_file}")


# ---------------------------------------------------------------------------
# Source 2 Resource container parser & writer
# ---------------------------------------------------------------------------
def parse_s2_resource(data: bytes):
    fsize, hdr_ver, res_ver, blk_off, blk_cnt = struct.unpack_from("<IHHII", data, 0)
    p = 8 + blk_off
    blocks = []
    for _ in range(blk_cnt):
        btype = data[p : p + 4]
        boff, bsz = struct.unpack_from("<II", data, p + 4)
        abs_off = p + 4 + boff
        blocks.append((btype, data[abs_off : abs_off + bsz]))
        p += 12
    return hdr_ver, res_ver, blocks


def build_s2_resource(res_ver: int, blocks: list[tuple[bytes, bytes]]) -> bytes:
    """Build a properly 16-byte-aligned Source 2 resource file."""
    hdr_ver = 12
    blk_cnt = len(blocks)
    blk_table_off = 8  # relative to offset 8 -> starts at byte 16
    table_end = 16 + blk_cnt * 12
    # Align first block payload to 16 bytes (min 48 for 2 blocks, 64 for 3 blocks)
    cursor = (table_end + 15) & ~15
    if cursor < 48:
        cursor = 48

    offsets = []
    for _, payload in blocks:
        offsets.append(cursor)
        cursor += len(payload)
        cursor = (cursor + 15) & ~15

    # Exact file size is end of last block (no trailing padding after final block)
    last_end = offsets[-1] + len(blocks[-1][1]) if blocks else table_end
    out = bytearray(last_end)
    struct.pack_into("<IHHII", out, 0, last_end, hdr_ver, res_ver, blk_table_off, blk_cnt)

    for idx, (btype, payload) in enumerate(blocks):
        entry_pos = 16 + idx * 12
        rel_off = offsets[idx] - (entry_pos + 4)
        out[entry_pos : entry_pos + 4] = btype
        struct.pack_into("<II", out, entry_pos + 4, rel_off, len(payload))
        out[offsets[idx] : offsets[idx] + len(payload)] = payload

    return bytes(out)


# ---------------------------------------------------------------------------
# KV3 v5 Decoder & Encoder (for Panorama LaCo compiled layout ASTs)
# ---------------------------------------------------------------------------
class KV3V5Decoder:
    def __init__(self, buf: bytes):
        assert buf[:4] == KV3_V5_MAGIC, f"Bad KV3 v5 magic: {buf[:4]!r}"
        self.fmt_guid = buf[4:20]
        comp_method = struct.unpack_from("<I", buf, 20)[0]
        count_bytes, count_ints, count_doubles = struct.unpack_from("<III", buf, 28)
        count_types, count_objects, count_arrays = struct.unpack_from("<IHH", buf, 40)
        uncomp_total, comp_total = struct.unpack_from("<II", buf, 48)
        uncomp_b0, comp_b0, uncomp_b1 = struct.unpack_from("<III", buf, 72)
        cnt_byte_arr = struct.unpack_from("<I", buf, 88)[0]

        off = len(buf) - comp_total
        if comp_method == 1:
            b0 = lz4_decompress(buf[off : off + comp_b0], uncomp_b0)
            b1 = lz4_decompress(buf[off + comp_b0 :], uncomp_b1)
        elif comp_method == 0:
            b0 = buf[off : off + uncomp_b0]
            b1 = buf[off + uncomp_b0 : off + uncomp_b0 + uncomp_b1]
        else:
            raise ValueError(f"Unsupported KV3 compression method: {comp_method}")

        raw_strs = b0[:count_bytes].split(b"\x00")
        if raw_strs and raw_strs[-1] == b"":
            raw_strs.pop()
        self.strings = [s.decode("utf-8", "replace") for s in raw_strs]

        p_ints = (count_bytes + 3) & ~3
        ints = list(struct.unpack_from(f"<{count_ints}i", b0, p_ints))
        assert ints[0] == len(self.strings), f"String count mismatch: {ints[0]} vs {len(self.strings)}"
        self.ints = ints[1:]
        self.int_pos = 0

        p = 0
        self.obj_lens = list(struct.unpack_from(f"<{count_objects}I", b1, p))
        p += count_objects * 4
        self.obj_pos = 0
        self.byte_arr_lens = list(b1[p : p + cnt_byte_arr])
        p += cnt_byte_arr
        self.byte_arr_pos = 0
        p = (p + 3) & ~3

        assert b1[-4:] == KV3_V5_TRAILER, f"Bad KV3 trailer: {b1[-4:].hex()}"
        types_start = len(b1) - 4 - count_types
        self.types = list(b1[types_start : len(b1) - 4])
        self.type_pos = 0
        n_u32 = (types_start - p) // 4
        self.u32s = list(struct.unpack_from(f"<{n_u32}I", b1, p))
        self.u32_pos = 0

    def next_type(self) -> int:
        t = self.types[self.type_pos]
        self.type_pos += 1
        return t

    def next_str(self) -> str:
        idx = self.u32s[self.u32_pos]
        self.u32_pos += 1
        return "" if idx == 0xFFFFFFFF else self.strings[idx]

    def read_val(self, t=None):
        if t is None:
            t = self.next_type()
        base = t & 0x7F
        if base == 1:
            return None
        if base == 6:
            return self.next_str()
        if base == 11:
            v = self.ints[self.int_pos]
            self.int_pos += 1
            return v
        if base == 8:
            n = self.u32s[self.u32_pos]
            self.u32_pos += 1
            return [self.read_val() for _ in range(n)]
        if base == 9:
            n = self.obj_lens[self.obj_pos]
            self.obj_pos += 1
            obj = {}
            for _ in range(n):
                k = self.next_str()
                obj[k] = self.read_val()
            return obj
        if base in (24, 25):
            n = self.byte_arr_lens[self.byte_arr_pos]
            self.byte_arr_pos += 1
            sub = self.next_type()
            return [self.read_val(sub) for _ in range(n)]
        if base == 10:
            n = self.u32s[self.u32_pos]
            self.u32_pos += 1
            sub = self.next_type()
            return [self.read_val(sub) for _ in range(n)]
        raise ValueError(f"Unsupported KV3 type {base} ({t:#x})")


def encode_kv3_v5(root_obj: dict, fmt_guid: bytes) -> bytes:
    """
    Encode a Panorama LaCo AST dictionary into an uncompressed KV3 v5 binary blob.
    Matches Valve's exact stream ordering and all 25 header counters.
    """
    strings: list[str] = []
    str_to_idx: dict[str, int] = {}
    ints: list[int] = []
    obj_lens: list[int] = []
    byte_arr_lens: list[int] = []
    u32s: list[int] = []
    types: list[int] = []

    non_prim_arr_count = 0
    non_prim_arr_elems = 0
    total_arr_count = 0

    def intern(s: str) -> int:
        if s == "":
            return 0xFFFFFFFF
        if s not in str_to_idx:
            str_to_idx[s] = len(strings)
            strings.append(s)
        return str_to_idx[s]

    def write_val(val, emit_type: bool = True):
        nonlocal non_prim_arr_count, non_prim_arr_elems, total_arr_count
        if isinstance(val, dict):
            if emit_type:
                types.append(9)
            obj_lens.append(len(val))
            for k, v in val.items():
                u32s.append(intern(k))
                write_val(v, True)
        elif isinstance(val, str):
            if emit_type:
                types.append(6)
            u32s.append(intern(val))
        elif isinstance(val, int):
            if emit_type:
                types.append(11)
            ints.append(val)
        elif isinstance(val, list):
            total_arr_count += 1
            if len(val) == 0:
                if emit_type:
                    types.append(8)
                u32s.append(0)
                non_prim_arr_count += 1
                non_prim_arr_elems += 1
            elif all(isinstance(x, int) for x in val) and len(val) < 256:
                if emit_type:
                    types.append(25)
                types.append(11)
                byte_arr_lens.append(len(val))
                for x in val:
                    write_val(x, False)
            elif all(isinstance(x, dict) for x in val) and len(val) < 256:
                if emit_type:
                    types.append(24)
                types.append(9)
                byte_arr_lens.append(len(val))
                non_prim_arr_count += 1
                non_prim_arr_elems += len(val)
                for x in val:
                    write_val(x, False)
            else:
                if emit_type:
                    types.append(8)
                u32s.append(len(val))
                non_prim_arr_count += 1
                non_prim_arr_elems += len(val)
                for x in val:
                    write_val(x, True)
        else:
            raise TypeError(f"Unsupported AST value type: {type(val)}")

    write_val(root_obj, True)

    # Build b0: null-terminated strings + pad to 4 + [len(strings), *ints]
    str_blob = b"".join(s.encode("utf-8") + b"\x00" for s in strings)
    count_bytes = len(str_blob)
    b0 = bytearray(str_blob)
    while len(b0) % 4 != 0:
        b0.append(0)
    all_ints = [len(strings)] + ints
    b0.extend(struct.pack(f"<{len(all_ints)}i", *all_ints))

    # Build b1: obj_lens + byte_arr_lens + pad to 4 + u32s + types + trailer
    b1 = bytearray()
    b1.extend(struct.pack(f"<{len(obj_lens)}I", *obj_lens))
    b1.extend(bytes(byte_arr_lens))
    while len(b1) % 4 != 0:
        b1.append(0)
    b1.extend(struct.pack(f"<{len(u32s)}I", *u32s))
    b1.extend(bytes(types))
    b1.extend(KV3_V5_TRAILER)

    uncomp_b0 = len(b0)
    uncomp_b1 = len(b1)
    uncomp_total = uncomp_b0 + uncomp_b1

    # Compression method 0 = uncompressed (no LZ4 needed; exact 120-byte header)
    header_vals = [
        0,                                      # 0: compressionMethod = 0 (none)
        0,                                      # 1: compDictId=0, compFrameSize=0
        count_bytes,                            # 2: countBytes
        len(all_ints),                          # 3: countInts
        0,                                      # 4: countDoubles
        len(types),                             # 5: countTypes
        (total_arr_count << 16) | len(obj_lens),# 6: countObjects | (countArrays << 16)
        uncomp_total,                           # 7: uncompTotal
        uncomp_total,                           # 8: compTotal (= uncompTotal when uncompressed)
        0,                                      # 9: blobCnt
        0,                                      # 10: blobUncomp
        0,                                      # 11: blobComp
        0,                                      # 12: unk12
        uncomp_b0,                              # 13: uncompB0
        uncomp_b0,                              # 14: compB0
        uncomp_b1,                              # 15: uncompB1
        uncomp_b1,                              # 16: compB1
        len(byte_arr_lens),                     # 17: cntByteArr
        0,                                      # 18: unk18
        len(u32s),                              # 19: cntU32InB1
        0,                                      # 20: unk20
        sum(obj_lens) + 1,                      # 21: total object members + root
        len(obj_lens),                          # 22: countObjects
        non_prim_arr_count,                     # 23: non-primitive array count
        non_prim_arr_elems,                     # 24: non-primitive array elems (+ empty arr sentinel)
    ]

    out = bytearray()
    out.extend(KV3_V5_MAGIC)
    out.extend(fmt_guid)
    out.extend(struct.pack("<25I", *header_vals))
    out.extend(b0)
    out.extend(b1)
    return bytes(out)


# ---------------------------------------------------------------------------
# Compile .vjs_c, .vcss_c, and hooked team_chat_status.vxml_c
# ---------------------------------------------------------------------------
def compile_vjs(js_text: str, template_red2: bytes) -> bytes:
    payload = js_text.encode("utf-8")
    return build_s2_resource(4, [(b"RED2", template_red2), (b"DATA", payload)])


def compile_vcss(css_text: str, template_red2: bytes, template_srma: bytes) -> bytes:
    css_bytes = css_text.encode("utf-8")
    crc = zlib.crc32(css_bytes) & 0xFFFFFFFF
    data_payload = struct.pack("<IH", crc, 0) + css_bytes
    return build_s2_resource(
        3,
        [
            (b"RED2", template_red2),
            (b"DATA", data_payload),
            (b"SrMa", template_srma),
        ],
    )


def compile_overlay_layout(base_vxml: bytes, style_path: str) -> bytes:
    """Compile a minimal standalone overlay layout that attaches radial_mute.vcss."""
    _, res_ver, blocks = parse_s2_resource(base_vxml)
    blk_map = dict(blocks)
    dec = KV3V5Decoder(blk_map[b"LaCo"])

    ast = {
        "m_AST": {
            "m_pRoot": {
                "eType": "ROOT",
                "vecChildren": [
                    {
                        "eType": "STYLES",
                        "child": {
                            "eType": "INCLUDE",
                            "child": {
                                "eType": "REFERENCE_COMPILED",
                                "name": style_path,
                            },
                            "sourceLineColumn": [3, 4],
                        },
                        "sourceLineColumn": [2, 3],
                    },
                    {
                        "eType": "PANEL",
                        "name": "Panel",
                        "vecChildren": [
                            {
                                "eType": "PANEL_ATTRIBUTE",
                                "name": "hittest",
                                "child": {
                                    "eType": "PANEL_ATTRIBUTE_VALUE",
                                    "name": "false",
                                },
                            },
                            {
                                "eType": "PANEL",
                                "name": "GlobalClassListener",
                                "vecChildren": [
                                    {
                                        "eType": "PANEL_ATTRIBUTE",
                                        "name": "id",
                                        "child": {
                                            "eType": "PANEL_ATTRIBUTE_VALUE",
                                            "name": "RM_GlobalListener",
                                        },
                                    },
                                    {
                                        "eType": "PANEL_ATTRIBUTE",
                                        "name": "hittest",
                                        "child": {
                                            "eType": "PANEL_ATTRIBUTE_VALUE",
                                            "name": "false",
                                        },
                                    },
                                    {
                                        "eType": "PANEL_ATTRIBUTE",
                                        "name": "classes",
                                        "child": {
                                            "eType": "PANEL_ATTRIBUTE_VALUE",
                                            "name": "gScoreboardOpen gDetailView",
                                        },
                                    },
                                ],
                                "sourceLineColumn": [7, 4],
                            },
                        ],
                        "sourceLineColumn": [6, 3],
                    },
                ],
                "sourceLineColumn": [],
            }
        }
    }

    laco = encode_kv3_v5(ast, dec.fmt_guid)
    verify = KV3V5Decoder(laco).read_val()
    assert verify == ast, "Overlay layout KV3 v5 decode verification failed!"
    crc = zlib.crc32(laco) & 0xFFFFFFFF
    data = struct.pack("<IH", crc, 0)
    return build_s2_resource(
        res_ver,
        [
            (b"RED2", blk_map[b"RED2"]),
            (b"DATA", data),
            (b"LaCo", laco),
        ],
    )


def compile_hooked_team_chat_status(
    base_vxml: bytes, style_paths: list[str], script_paths: list[str]
) -> bytes:
    hdr_ver, res_ver, blocks = parse_s2_resource(base_vxml)
    blk_map = dict(blocks)
    dec = KV3V5Decoder(blk_map[b"LaCo"])
    ast = dec.read_val()

    # Round-trip sanity verify before mutating
    rt_bytes = encode_kv3_v5(ast, dec.fmt_guid)
    rt_dec = KV3V5Decoder(rt_bytes)
    rt_ast = rt_dec.read_val()
    assert rt_ast == ast, "KV3 v5 round-trip AST mismatch!"

    root_children = ast["m_AST"]["m_pRoot"]["vecChildren"]

    # 1. Optionally inject any <include> into <styles>
    styles_node = next((c for c in root_children if c.get("eType") == "STYLES"), None)
    assert styles_node is not None, "No STYLES block in base layout"
    if style_paths:
        if "vecChildren" not in styles_node:
            styles_node["vecChildren"] = [styles_node.pop("child")]
        for idx, sp in enumerate(style_paths):
            styles_node["vecChildren"].append(
                {
                    "eType": "INCLUDE",
                    "child": {"eType": "REFERENCE_COMPILED", "name": sp},
                    "sourceLineColumn": [6 + idx, 4],
                }
            )

    # 2. Inject a <scripts> section right after <styles>
    script_includes = [
        {
            "eType": "INCLUDE",
            "child": {"eType": "REFERENCE_COMPILED", "name": scp},
            "sourceLineColumn": [10 + idx, 4],
        }
        for idx, scp in enumerate(script_paths)
    ]
    scripts_node = {
        "eType": "SCRIPTS",
        "vecChildren": script_includes,
        "sourceLineColumn": [9, 3],
    }
    insert_at = root_children.index(styles_node) + 1
    root_children.insert(insert_at, scripts_node)

    new_laco = encode_kv3_v5(ast, dec.fmt_guid)
    # Verify mutated AST decodes cleanly
    verify_dec = KV3V5Decoder(new_laco)
    verify_ast = verify_dec.read_val()
    assert verify_ast == ast, "Mutated KV3 v5 decode verification failed!"

    # Update DATA CRC (4-byte CRC + uint16(0) dependency count)
    crc = zlib.crc32(new_laco) & 0xFFFFFFFF
    new_data = struct.pack("<IH", crc, 0)

    return build_s2_resource(
        res_ver,
        [
            (b"RED2", blk_map[b"RED2"]),
            (b"DATA", new_data),
            (b"LaCo", new_laco),
        ],
    )


# ---------------------------------------------------------------------------
# VPK v2 packer (single self-contained _dir.vpk with inline data)
# ---------------------------------------------------------------------------
def build_vpk_v2(files: dict[str, bytes]) -> bytes:
    """
    Pack {relative_posix_path: bytes} into a self-contained VPK v2 archive.
    All entries use archive_index=0x7fff (embedded after directory tree).
    """
    # Group by ext -> dir -> name
    by_ext: dict[str, dict[str, list[tuple[str, bytes]]]] = {}
    for rel_path, data in sorted(files.items()):
        rel_path = rel_path.lstrip("/")
        if "/" in rel_path:
            dir_part, base = rel_path.rsplit("/", 1)
        else:
            dir_part, base = " ", rel_path
        if "." in base:
            name_part, ext_part = base.rsplit(".", 1)
        else:
            name_part, ext_part = base, " "
        by_ext.setdefault(ext_part, {}).setdefault(dir_part, []).append((name_part, data))

    tree = bytearray()
    data_blob = bytearray()
    for ext, dirs in sorted(by_ext.items()):
        tree.extend(ext.encode("utf-8") + b"\x00")
        for d, items in sorted(dirs.items()):
            tree.extend(d.encode("utf-8") + b"\x00")
            for name, payload in sorted(items):
                tree.extend(name.encode("utf-8") + b"\x00")
                crc = zlib.crc32(payload) & 0xFFFFFFFF
                offset = len(data_blob)
                length = len(payload)
                data_blob.extend(payload)
                tree.extend(struct.pack("<IHHIIH", crc, 0, 0x7FFF, offset, length, 0xFFFF))
            tree.append(0)
        tree.append(0)
    tree.append(0)

    # VPK v2 header: 28 bytes (sig, ver=2, tree_size, file_data_sec_size, archive_md5_sz, other_md5_sz, sig_sz)
    header = struct.pack(
        "<7I",
        0x55AA1234,
        2,
        len(tree),
        len(data_blob),
        0,
        0,
        0,
    )
    return header + bytes(tree) + bytes(data_blob)


def main():
    parser = argparse.ArgumentParser(description="Build Deadlock Radial Mute VPK")
    parser.add_argument("--install", action="store_true", help="Install VPK into Deadlock addons/")
    parser.add_argument("--slot", type=int, default=24, help="VPK slot number (default: 24 -> pak24_dir.vpk)")
    args = parser.parse_args()

    proj_root = Path(__file__).resolve().parent.parent
    src_js = (proj_root / "src/scripts/radial_mute.js").read_text(encoding="utf-8")
    src_css = (proj_root / "src/styles/radial_mute.css").read_text(encoding="utf-8")

    base_vpk = DEADLOCK_CITADEL / "pak01_dir.vpk"
    if not base_vpk.exists():
        print(f"ERROR: Deadlock pak01_dir.vpk not found at {base_vpk}", file=sys.stderr)
        sys.exit(1)

    # Extract clean template metadata blocks (RED2, SrMa) directly from Deadlock's own pak01_dir.vpk
    base_team_chat = read_vpk_entry(base_vpk, "panorama/layout/team_chat_status.vxml_c")
    base_css_tpl = read_vpk_entry(base_vpk, "panorama/styles/team_chat_status.vcss_c")
    base_js_tpl = read_vpk_entry(base_vpk, "panorama/scripts/async.vts_c")
    _, _, css_blks = parse_s2_resource(base_css_tpl)
    css_blk_map = dict(css_blks)
    _, _, js_blks = parse_s2_resource(base_js_tpl)
    js_blk_map = dict(js_blks)

    # Compile all four Panorama assets
    vjs_bytes = compile_vjs(src_js, js_blk_map[b"RED2"])
    vcss_bytes = compile_vcss(src_css, css_blk_map[b"RED2"], css_blk_map[b"SrMa"])
    overlay_vxml_bytes = compile_overlay_layout(
        base_team_chat,
        style_path="panorama/styles/radial_mute.vcss",
    )
    hook_vxml_bytes = compile_hooked_team_chat_status(
        base_team_chat,
        style_paths=[],
        script_paths=["panorama/scripts/radial_mute.vjs_c"],
    )

    vpk_files = {
        "panorama/layout/team_chat_status.vxml_c": hook_vxml_bytes,
        "panorama/layout/radial_mute_overlay.vxml_c": overlay_vxml_bytes,
        "panorama/styles/radial_mute.vcss_c": vcss_bytes,
        "panorama/scripts/radial_mute.vjs_c": vjs_bytes,
        "README.txt": (
            "Deadlock Radial Mute Wheel\n"
            "Hold Alt (>140ms) in-match to open the teammate radial mute wheel.\n"
            "Left-click a teammate to mute/unmute; Right-click to mute + flag.\n"
        ).encode("utf-8"),
    }

    dist_dir = proj_root / "dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    out_name = f"pak{args.slot:02d}_dir.vpk"
    out_path = dist_dir / out_name
    out_bytes = build_vpk_v2(vpk_files)
    out_path.write_bytes(out_bytes)
    print(f"Built {out_path} ({len(out_bytes):,} bytes)")
    for k, v in vpk_files.items():
        print(f"  + {k} ({len(v):,} bytes)")

    if args.install:
        addons_dir = DEADLOCK_CITADEL / "addons"
        addons_dir.mkdir(parents=True, exist_ok=True)
        dest = addons_dir / out_name
        shutil.copy2(out_path, dest)
        print(f"Installed -> {dest}")


if __name__ == "__main__":
    main()
