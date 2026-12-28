"""在当前隔离沙箱内检查交付物，仅读取本次明确指定的文件。"""
import base64
import csv
import datetime
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path


def compact_pdf(path):
    """仅在原文、逐页渲染和页数一致时，原子替换未签名的 PDF。"""
    import re
    from io import BytesIO

    import pymupdf
    from fontTools import subset
    from fontTools.ttLib import TTFont

    def fingerprint(doc):
        for page in doc:
            scale = min(1, 1024 / max(page.rect.width, page.rect.height))
            image = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
            yield page.get_text(), image.digest

    def identity_cff(face):
        # PyMuPDF 写入的是 GID。Noto SC 原 CID 不连续，部分阅读器会画出错误的汉字。
        top = face["CFF "].cff.topDictIndex[0]
        names = [".notdef"] + ["cid%05d" % i for i in range(1, len(top.charset))]
        chars = top.CharStrings.charStrings
        top.CharStrings.charStrings = {new: chars[old] for new, old in zip(names, top.charset)}
        top.charset = names
        return face["CFF "].compile(face)

    with pymupdf.open(path) as doc:
        if doc.is_encrypted or doc.get_sigflags() > 0 or not 0 < len(doc) <= 40:
            return
        fonts = {}
        glyphs = {0}
        for page in doc:
            for ref, ext, _, name, _, encoding, *_ in page.get_fonts():
                if not ref or encoding != "Identity-H" or ext not in ("otf", "ttf"):
                    continue
                child = doc.xref_get_key(ref, "DescendantFonts")[1]
                match = re.fullmatch(r"\[\s*(\d+) 0 R\s*\]", child)
                if not match:
                    continue
                key = "FontDescriptor/FontFile" + ("3" if ext == "otf" else "2")
                kind, value = doc.xref_get_key(int(match[1]), key)
                if kind == "xref":
                    fonts[int(value.split()[0])] = (ref, ext, name)
            for span in page.get_texttrace():
                glyphs.update(c[1] for c in span["chars"] if c[1] >= 0)
        text = [page.get_text() for page in doc]
        compact = {}
        for stream, (ref, ext, name) in fonts.items():
            raw = doc.extract_font(ref)[3]
            if not raw or len(raw) < 500000:
                continue
            face = TTFont(BytesIO(raw), recalcBBoxes=False)
            sub = subset.Subsetter(options=subset.Options(retain_gids=True, desubroutinize=True))
            sub.populate(text="".join(text), gids=[g for g in glyphs if g < len(face.getGlyphOrder())])
            sub.subset(face)
            if ext == "otf":
                if name.replace(" ", "") != "NotoSansSCRegular" or "CFF " not in face:
                    continue
                # 仅修正使用这份字体的直接字形映射，保留完整字库作为比对基准。
                full = TTFont(BytesIO(raw), recalcBBoxes=False)
                cmap = full.getBestCmap()
                if any(full.getGlyphID(cmap[u]) != gid for page in doc for span in page.get_texttrace()
                       if span["font"].replace(" ", "").replace("-", "") == "NotoSansSCRegular"
                       for u, gid, *_ in span["chars"] if u in cmap):
                    continue
                data = identity_cff(full)
                doc.update_stream(stream, data)
                doc.xref_set_key(stream, "Subtype", "/CIDFontType0C")
                doc.xref_set_key(stream, "Length1", str(len(data)))
                compact[stream] = identity_cff(face)
            else:
                out = BytesIO()
                face.save(out)
                compact[stream] = out.getvalue()
        if not compact:
            return
        with pymupdf.open(stream=doc.tobytes(), filetype="pdf") as baseline:
            before = list(fingerprint(baseline))
            if text != [t for t, _ in before]:
                return
        for stream, data in compact.items():
            doc.update_stream(stream, data)
            doc.xref_set_key(stream, "Length1", str(len(data)))
        with tempfile.TemporaryDirectory(dir=path.parent) as folder:
            target = Path(folder) / "compact.pdf"
            doc.save(target, garbage=3, deflate=True)
            if target.stat().st_size >= path.stat().st_size:
                return
            with pymupdf.open(target) as check:
                if before == list(fingerprint(check)):
                    os.replace(target, path)


def sample(path):
    """只取首张可见表的有限行列，不执行公式或加载外部链接。"""
    from itertools import islice
    if path.suffix.lower() != ".xlsx":
        with path.open(encoding="utf-8-sig", newline="") as source:
            rows = csv.reader(source, delimiter="," if path.suffix.lower() == ".csv" else "\t")
            return [[[value[:240], None] for value in row[:10]] for row in islice(rows, 6)]

    import openpyxl
    book = openpyxl.load_workbook(path, data_only=True, keep_links=False)
    sheet = next(s for s in book.worksheets if s.sheet_state == "visible")

    def cell_value(cell):
        value = cell.value
        if isinstance(value, datetime.datetime) and value.time() == datetime.time():
            value = value.date()
        link = cell.hyperlink.target if cell.hyperlink else None
        return [str(value if value is not None else "")[:240], link]

    rows = sheet.iter_rows(max_row=min(sheet.max_row, 6), max_col=min(sheet.max_column, 10))
    return [[cell_value(cell) for cell in row] for row in rows if not sheet.row_dimensions[row[0].row].hidden]


if __name__ == "__main__":
    path = Path(base64.b64decode(sys.argv[1]).decode())
    if not path.is_file() or path.is_symlink():
        raise ValueError("成品文件无效")
    if path.suffix.lower() == ".pdf":
        compact_pdf(path)
        print(json.dumps({"size": path.stat().st_size}))
    else:
        data = path.read_bytes()
        print(json.dumps({"digest": hashlib.sha256(data).hexdigest(), "rows": sample(path)}, ensure_ascii=False))
