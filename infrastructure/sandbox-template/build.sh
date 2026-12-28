#!/usr/bin/env bash
# 与杭州 code-interpreter-v1:v0.0.52 的 Linux x86_64 / CPython 3.13 一致。
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
root="$work/home"
mkdir -p "$root/.local/share/fonts" "$root/.config/matplotlib"
python3 -m pip install --require-hashes --only-binary=:all: --no-deps --no-compile \
  --python-version 3.13 --implementation cp --abi cp313 --platform manylinux_2_34_x86_64 \
  --platform manylinux_2_28_x86_64 --platform manylinux_2_17_x86_64 \
  --target "$root/.local/lib/python3.13/site-packages" -r requirements.txt
font="$root/.local/share/fonts/NotoSansSC-Regular.otf"
curl -fsSL --retry 3 "${OFFICE_FONT_URL:-https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf}" -o "$font"
echo "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9  $font" | shasum -a 256 -c -
printf 'font.family: Noto Sans SC, DejaVu Sans\naxes.unicode_minus: False\n' > "$root/.config/matplotlib/matplotlibrc"
COPYFILE_DISABLE=1 tar -czf "$work/office.tar.gz" -C "$root" .local .config
mv "$work/office.tar.gz" office.tar.gz
