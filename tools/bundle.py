#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把整个项目打包成一个 HTML 文件（样式、脚本、题库全部内嵌）。

用途：把「刷题台_单文件.html」发到微信/手机，双击就能刷，不用带一堆文件夹。

注意：单文件版里的题库是打包那一刻的快照。以后加题库要重新跑一次这个脚本，
或者在网页里用「导入题库」（导入的题库存在浏览器本地，不受单文件影响）。

用法：
  python tools/bundle.py
  python tools/bundle.py --out D:/桌面/刷题台.html
"""
import argparse
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=None, help='输出路径（默认项目根目录/刷题台_单文件.html）')
    args = ap.parse_args()

    html = (root / 'index.html').read_text(encoding='utf-8')
    css = (root / 'style.css').read_text(encoding='utf-8')
    app = (root / 'app.js').read_text(encoding='utf-8')
    reg = (root / 'data' / 'registry.js').read_text(encoding='utf-8')

    files = re.findall(r"['\"]([^'\"]+\.js)['\"]", reg)
    banks = []
    for f in files:
        p = root / 'data' / f
        if p.exists():
            banks.append(p.read_text(encoding='utf-8'))
            print('  + 题库:', f)
        else:
            print('  ! 找不到:', f)

    html = html.replace(
        '<link rel="stylesheet" href="style.css">',
        '<style>\n' + css + '\n</style>'
    )

    inline = '<script>window.QBANKS = window.QBANKS || []; window.QBANKS_FILES = [];</script>\n'
    for b in banks:
        inline += '<script>\n' + b + '\n</script>\n'
    inline += '<script>\n' + app + '\n</script>'

    html, n = re.subn(
        r'<script\s+src="data/registry\.js"></script>\s*<script\s+src="app\.js"></script>',
        lambda m: inline,
        html
    )
    if not n:
        html, n = re.subn(
            r'<script\s+src="data/registry\.js">\s*</script>\s*<script\s+src="app\.js">\s*</script>',
            lambda m: inline,
            html
        )

    if re.search(r'<script[^>]*src="(?:data/registry\.js|app\.js)"', html):
        print('  ! 替换失败，检查 index.html 的引用格式')

    out = Path(args.out) if args.out else (root / '刷题台_单文件.html')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')
    size = out.stat().st_size
    print(f'\n[完成] {out}  ({size / 1024:.0f} KB, {len(banks)} 个题库)')


if __name__ == '__main__':
    main()
