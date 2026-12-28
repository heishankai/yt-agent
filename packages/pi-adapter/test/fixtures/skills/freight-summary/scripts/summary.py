"""从标准订单明细生成分省运费汇总，仅使用 Python 标准库。"""
import csv
import json
import re
import sys
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

columns = Path(__file__).resolve().parents[1] / "assets/columns.json"
groups = {}
total = Decimal(0)
orders = 0
with open(sys.argv[1], encoding="utf-8-sig", newline="") as source:
    reader = csv.DictReader(source)
    if any((reader.fieldnames or []).count(key) != 1 for key in ("省份", "运费")):
        sys.exit("需要唯一的省份、运费列")
    for row in reader:
        province = (row["省份"] or "").strip()
        amount = (row["运费"] or "").strip()
        if not province.isalpha() or not re.fullmatch(r"[0-9]{1,14}(?:\.[0-9]{1,2})?", amount):
            sys.exit(f"第 {reader.line_num} 行省份或运费无效")
        count, cost = groups.get(province, (0, 0))
        fee = Decimal(amount)
        groups[province] = count + 1, cost + fee
        orders += 1
        total += fee

if not orders:
    sys.exit("没有订单明细")
with open("运费汇总.csv", "w", encoding="utf-8-sig", newline="") as output:
    writer = csv.writer(output)
    writer.writerow(json.loads(columns.read_text(encoding="utf-8")))
    for province, (count, cost) in sorted(groups.items()):
        average = (cost / count).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        writer.writerow([province, count, f"{cost:.2f}", str(average)])
print(f"共 {orders} 单，总运费 {total:.2f} 元")
