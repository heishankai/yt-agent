---
name: freight-summary
description: 对用户提供的物流订单 CSV 按省份汇总订单数、总运费和平均运费，核对结果并按需交付 CSV。仅在已有订单明细且需要这些指标时使用。
---

# 按省份汇总运费

1. 先确认附件路径和数据口径。用 read 查看本技能的 references/metrics.md。历史文件先通过 import_history_file 导入。
2. 对符合要求的文件，用 bash 执行 `python3 /home/user/skills/freight-summary/scripts/summary.py 输入文件路径`。脚本会使用 assets/columns.json，并在当前工作目录生成 运费汇总.csv。
3. 字段不符时先确认映射，再另存标准格式副本。遇到数据错误要说明原因，不能静默跳过或修改原件。
4. 核对订单数、总运费和脚本的校验结果，按实际数据展示汇总表。需要下载时用 publish_file 交付成品，成功后再说明可下载。
