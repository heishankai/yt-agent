# 只从锁定的杭州解释器中选择办公依赖。最终镜像不继承它的系统层或 FC 入口。
FROM fc-e2b-registry.cn-hangzhou.cr.aliyuncs.com/runtime/code-interpreter-v1@sha256:596ce78e8801c3a0d1acc7b9b236d0256980c34694098dab58534d2ce6991bee AS base
FROM python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7

RUN useradd --create-home --uid 1000 --shell /bin/bash user
WORKDIR /home/user

RUN --mount=from=base,source=/usr/local/lib/python3.13/site-packages,target=/deps python3 - <<'PY'
from importlib.metadata import distributions
from pathlib import Path
from shutil import copy2
from sysconfig import get_path
target = Path(get_path('purelib'))
required = set('''
    numpy pandas matplotlib seaborn pillow contourpy fonttools kiwisolver cycler
    python-dateutil pyparsing packaging six cffi pycparser charset-normalizer typing-extensions
'''.split())
for pkg in distributions(path=['/deps']):
    if pkg.name.lower().replace('_','-') not in required:
        continue
    for file in pkg.files:
        if file.is_absolute() or {'..', 'tests', '__pycache__'}.intersection(file.parts):
            continue
        dest = target / file
        dest.parent.mkdir(parents=True, exist_ok=True)
        copy2(file.locate(), dest)
PY
RUN python3 -c "import pandas, matplotlib, seaborn"

ADD --chown=user:user office.tar.gz /home/user/
USER user
RUN python3 -m pip check && python3 -c "import docx, pptx, openpyxl, xlsxwriter, pymupdf, pdfplumber; from matplotlib import font_manager; font_manager.findfont('Noto Sans SC', fallback_to_default=False)"
USER root
