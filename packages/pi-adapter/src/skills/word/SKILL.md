---
name: word
description: 读取、创建或排版 Word 文档（DOCX）。
---

使用 python-docx。编辑现有文档时保留原有样式、段落和表格结构，按要求局部修改。

- 新建内容分别设置中西文字体，中文在 w:rFonts 的 w:eastAsia 中指定 Microsoft YaHei。
- 创建表格时关闭 autofit，按所在节的页面宽度减去左右页边距分配列宽。同步设置 tblW、各列和每个单元格的宽度，单元格左右各留 120 twips 内边距。
- 保存后重新打开，核对正文、表格内容和列宽总和。
