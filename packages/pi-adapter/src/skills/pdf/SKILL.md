---
name: pdf
description: 提取 PDF 文字和表格，生成或修改 PDF 文件。
---

使用 PyMuPDF 处理页面和文字，用 pdfplumber 提取表格。先检查页面是否有文本层，扫描件未提取到文字时说明限制。

- 中文使用沙箱字体 /home/user/.local/share/fonts/NotoSansSC-Regular.otf，保留可检索文字，不把文字转成图片。
- 保存时设置 deflate=True，由系统处理字体压缩。
- 重新打开文件，核对页数和关键文字，检查写入区域是否溢出。
