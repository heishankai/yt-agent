"""在隔离办公镜像内执行，验证交付前的中文渲染和表格回读。"""
import runpy
from pathlib import Path
from tempfile import TemporaryDirectory

import openpyxl
import pymupdf

output = runpy.run_path("/tmp/output.py")
font = str(Path.home() / ".local/share/fonts/NotoSansSC-Regular.otf")
with TemporaryDirectory() as folder:
    path = Path(folder) / "中文.pdf"
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((50, 60), "运输汇总 7250 元", fontname="sc", fontfile=font, fontsize=19)
        pdf.save(path, deflate=True)
    before = path.stat().st_size
    output["compact_pdf"](path)
    assert path.stat().st_size < before / 2
    pymupdf.TOOLS.mupdf_warnings()
    with pymupdf.open(path) as pdf:
        assert pdf[0].get_text().split() == ["运输汇总", "7250", "元"]
        assert not pdf[0].get_pixmap(clip=pymupdf.Rect(50, 35, 122, 62)).is_unicolor
        assert "FT_Load_Glyph" not in pymupdf.TOOLS.mupdf_warnings()
    path = Path(folder) / "样本.xlsx"
    book = openpyxl.Workbook()
    book.active.sheet_state = "hidden"
    sheet = book.create_sheet("公告")
    sheet.append(["标题", "来源"])
    sheet.append(["丹阳", "点击查看"])
    sheet["B2"].hyperlink = "https://example.org/bid"
    book.save(path)
    assert output["sample"](path)[1] == [["丹阳", None], ["点击查看", "https://example.org/bid"]]
    path = Path(folder) / "样本.csv"
    path.write_text("字段,数值\n运费,7250\n", encoding="utf-8-sig")
    assert output["sample"](path)[0][0] == ["字段", None]
print("中文 PDF 渲染和表格回读通过")
