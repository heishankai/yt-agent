"""离线验证办公镜像，输出每个阶段在 Python 进程内的耗时。"""
import io
import json
import os
from time import perf_counter

assert not {"FC_SANDBOX_API_KEY", "API_KEY", "OSS_ACCESS_KEY_SECRET", "GHCR_TOKEN"}.intersection(os.environ)
start = perf_counter()
import pandas as pd
import openpyxl
import xlsxwriter

loaded = perf_counter()
orders = pd.DataFrame({"省份": ["江苏", "浙江"] * 500, "运费": range(1, 1001)})
report = io.BytesIO()
orders.groupby("省份")["运费"].agg(["sum", "mean", "count"]).to_excel(report, engine="xlsxwriter")
result = pd.read_excel(report, index_col=0, engine="openpyxl")
assert result["sum"].sum() == 500500 and result["count"].sum() == 1000
excel = perf_counter()

import pdfplumber
import pymupdf
import seaborn
from docx import Document
from matplotlib import font_manager
from matplotlib.figure import Figure
from PIL import Image
from pptx import Presentation

doc = Document()
doc.add_paragraph("运费汇总")
word = io.BytesIO()
doc.save(word)
assert Document(word).paragraphs[0].text == "运费汇总"

deck = Presentation()
deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = "运输成本"
slides = io.BytesIO()
deck.save(slides)
assert Presentation(slides).slides[0].shapes.title.text == "运输成本"

with pymupdf.open() as pdf:
    pdf.new_page().insert_text((50, 50), "Total 500500")
    with pdfplumber.open(io.BytesIO(pdf.tobytes())) as reader:
        assert "500500" in reader.pages[0].extract_text()

font_manager.findfont("Noto Sans SC", fallback_to_default=False)
figure = Figure()
axes = figure.subplots()
axes.bar(result.index, result["sum"])
axes.set_title("各省运输成本")
png = io.BytesIO()
figure.savefig(png, format="png")
Image.open(png).verify()
print(json.dumps({
    "imports_ms": round((loaded - start) * 1000),
    "excel_ms": round((excel - loaded) * 1000),
    "other_checks_ms": round((perf_counter() - excel) * 1000),
}))
