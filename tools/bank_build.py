#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
题库构建工具：Word / PDF / PPT / 文本  →  刷题台题库

用法：
  # 单个文件 → 直接生成 data/ 下可用的题库文件，并登记到 registry
  python bank_build.py 内科学.docx --name 内科学 --icon 🫀

  # 指定输出路径
  python bank_build.py 药理.pdf --name 药理学 --out ../data/yaoli.js

  # 只出 JSON（自己拿去网页里导入）
  python bank_build.py 真题.docx --json-only

  # 扫描版 PDF 走 OCR
  python bank_build.py 扫描件.pdf --ocr --name 影像学

  # 批量：把目录里所有文档各转一个题库
  python bank_build.py ./资料 --out ../data/

依赖：
  pip install python-docx python-pptx pymupdf
  OCR 另需：pip install rapidocr-onnxruntime
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

# ---------------------------------------------------------------- 正则

SECTION_RE = re.compile(r'^\s*[【\[]?\s*([一二三四五六七八九十]+)\s*[、.．]\s*(.{0,40}?)\s*[】\]]?\s*$')
NUM_RE = re.compile(r'^\s*(?:第\s*)?(\d{1,4})\s*[.、．:：)）]\s*(.+)$')
OPT_RE = re.compile(r'^\s*[（(]?([A-Ha-h])\s*[.、．)）:：]\s*(.+)$')
ANS_RE = re.compile(r'^\s*[【\[]?\s*(?:答案|参考答案|正确答案|标准答案|answer)\s*[】\]]?\s*[：:]\s*(.*)$', re.I)
EXP_RE = re.compile(r'^\s*[【\[]?\s*(?:解析|答案解析|详解|试题解析|分析|考点)\s*[】\]]?\s*[：:]\s*(.*)$')
JUDGE_ANS = re.compile(r'^(正确|错误|对|错|√|×|✓|✗|是|否|真|假|T|F|true|false)$', re.I)

TYPE_RULES = [
    (r'多选|多项选择|不定项', 'multiple'),
    (r'单选|单项选择', 'single'),
    (r'判断', 'judge'),
    (r'填空', 'fill'),
    (r'简答|问答|论述|名词解释|案例分析|解答题|综合题|论述题', 'short'),
]

# ---------------------------------------------------------------- 读取

def read_txt(path):
    for enc in ('utf-8', 'utf-8-sig', 'gb18030', 'gbk'):
        try:
            return Path(path).read_text(encoding=enc).splitlines()
        except UnicodeDecodeError:
            continue
    return Path(path).read_text(encoding='utf-8', errors='replace').splitlines()


def read_docx(path):
    from docx import Document
    doc = Document(path)
    lines = []
    for p in doc.paragraphs:
        lines.append(p.text)
    # 表格里的题目也要
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            # 去重合并同一行重复的单元格（合并单元格会重复）
            uniq = []
            for c in cells:
                if not uniq or c != uniq[-1]:
                    uniq.append(c)
            lines.extend(uniq)
    return lines


def read_pptx(path):
    from pptx import Presentation
    prs = Presentation(path)
    lines = []
    for idx, slide in enumerate(prs.slides, 1):
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    t = ''.join(r.text for r in para.runs).strip()
                    if t:
                        texts.append(t)
        if texts:
            lines.append('')  # 每页之间空一行
            lines.extend(texts)
    return lines


def read_pdf(path, ocr=False):
    import pymupdf
    doc = pymupdf.open(path)
    lines = []
    need_ocr = []
    for page in doc:
        txt = page.get_text('text') or ''
        if txt.strip():
            lines.extend(txt.splitlines())
        else:
            need_ocr.append(page)
    doc.close()
    if (ocr or need_ocr) and need_ocr:
        lines.extend(_ocr_pages(path, [p.number for p in need_ocr]))
    return lines


def _ocr_pages(path, numbers):
    try:
        import pymupdf
        from rapidocr_onnxruntime import RapidOCR
    except Exception:
        print('  ! 扫描页需要 OCR，但未安装 rapidocr-onnxruntime；已跳过')
        return []
    engine = RapidOCR()
    out = []
    doc = pymupdf.open(path)
    for n in numbers:
        page = doc[n]
        pix = page.get_pixmap(dpi=200)
        tmp = str(Path(os.environ.get('TEMP', '.')) / f'_ocr_{n}.png')
        pix.save(tmp)
        result, _ = engine(tmp)
        if result:
            for item in result:
                text = item[1] if len(item) > 1 else ''
                if text:
                    out.append(text)
        try:
            os.remove(tmp)
        except OSError:
            pass
        print(f'  · OCR 第 {n + 1} 页')
    doc.close()
    return out


def load_lines(path, ocr=False):
    ext = Path(path).suffix.lower()
    if ext == '.docx':
        return read_docx(path)
    if ext == '.pptx':
        return read_pptx(path)
    if ext == '.pdf':
        return read_pdf(path, ocr=ocr)
    if ext in ('.txt', '.md', '.text'):
        return read_txt(path)
    raise ValueError(f'不支持的文件类型：{ext}')


# ---------------------------------------------------------------- 解析

def detect_type(text):
    t = text.replace(' ', '')
    for pat, name in TYPE_RULES:
        if re.search(pat, t):
            return name
    return None


def looks_like_answer(text):
    """判断题/填空题的答案行可能直接写 '对' / '错误'"""
    return bool(JUDGE_ANS.match(text.strip()))


def clean_answer(ans, qtype):
    ans = (ans or '').strip()
    if qtype in ('single', 'multiple'):
        letters = re.findall(r'(?<![A-Za-z])[A-Ha-h](?![A-Za-z])', ans)
        if not letters:
            letters = re.findall(r'[A-Ha-h]', ans)
        if letters:
            uniq = sorted({x.upper() for x in letters})
            return ''.join(uniq)
    # "答案：B。解析..." 这种
    ans = re.split(r'[。；;]?\s*解析', ans)[0].strip()
    return ans


def finalize(q):
    q['stem'] = re.sub(r'\s+', ' ', q['stem']).strip()
    q['explain'] = q['explain'].strip()
    q['answer'] = (q['answer'] or '').strip()
    opts = q['options']
    t = q['type']

    if opts:
        if t not in ('single', 'multiple'):
            letters = set(re.findall(r'[A-Ha-h]', q['answer']))
            t = 'multiple' if len(letters) > 1 else 'single'
        q['answer'] = clean_answer(q['answer'], t)
    else:
        if JUDGE_ANS.match(q['answer']):
            t = 'judge'
        elif t in ('single', 'multiple'):
            # 有题型标题但没解析出选项：答案短当填空，长当简答
            t = 'fill' if len(q['answer']) <= 30 else 'short'
        if t == 'judge':
            q['answer'] = '正确' if q['answer'].strip() in ('正确', '对', '√', '✓', '是', '真', 'T', 'true', 'True') else '错误'
        elif t == 'fill':
            q['answer'] = [x.strip() for x in re.split(r'[/／]|或', q['answer']) if x.strip()] or [q['answer']]

    q['type'] = t
    return q


def parse_questions(lines, default_type='single', verbose=True):
    qs = []
    cur = None
    chapter = ''
    qtype = default_type
    mode = None
    skipped_num = 0

    def flush():
        nonlocal cur
        if cur and cur['stem'].strip():
            qs.append(finalize(cur))
        cur = None

    for raw in lines:
        line = (raw or '').replace('\u3000', ' ').strip()
        if not line:
            continue

        # 章节 / 题型标题
        m = SECTION_RE.match(line)
        if m and len(line) <= 40:
            head = m.group(2).strip()
            t = detect_type(head)
            if t:
                flush()
                qtype = t
                mode = None
                continue
            if len(head) <= 20 and not NUM_RE.match(line):
                flush()
                chapter = head
                mode = None
                continue

        # 答案
        m = ANS_RE.match(line)
        if m:
            if cur is not None:
                cur['answer'] = m.group(1).strip()
                mode = 'answer'
            continue

        # 解析
        m = EXP_RE.match(line)
        if m:
            if cur is not None:
                cur['explain'] = m.group(1).strip()
                mode = 'explain'
            continue

        # 选项
        m = OPT_RE.match(line)
        if m and cur is not None and len(cur['options']) < 10:
            cur['options'].append(m.group(2).strip())
            mode = 'option'
            continue

        # 题号
        m = NUM_RE.match(line)
        if m:
            body = m.group(2).strip()
            if not body:
                continue
            flush()
            cur = {
                'stem': body, 'options': [], 'answer': '', 'explain': '',
                'type': qtype, 'chapter': chapter,
            }
            mode = 'stem'
            continue

        # 续行
        if cur is None:
            continue
        if mode == 'stem':
            cur['stem'] += ' ' + line
        elif mode == 'option' and cur['options']:
            cur['options'][-1] += ' ' + line
        elif mode == 'explain':
            cur['explain'] += '\n' + line
        elif mode == 'answer':
            cur['answer'] += ' ' + line
        else:
            cur['stem'] += ' ' + line
    flush()

    # 过滤掉没有题干或没有答案的
    good = [q for q in qs if q['stem'] and (q['answer'] or q['options'])]
    skipped = len(qs) - len(good)
    if verbose:
        print(f'  解析出 {len(good)} 题' + (f'（跳过 {skipped} 条残缺记录）' if skipped else ''))
    return good


# ---------------------------------------------------------------- 输出

def make_id(name):
    return 'bank_' + hashlib.md5(name.encode('utf-8')).hexdigest()[:8]


def build_bank(name, icon, desc, questions, chapter_default=''):
    items = []
    for i, q in enumerate(questions, 1):
        item = {
            'id': str(i),
            'type': q['type'],
            'stem': q['stem'],
            'answer': q['answer'],
            'explain': q['explain'],
        }
        if q['options']:
            item['options'] = q['options']
        ch = q.get('chapter') or chapter_default
        if ch:
            item['chapter'] = ch
        items.append(item)
    return {
        'id': make_id(name),
        'name': name,
        'icon': icon,
        'desc': desc or f'{len(items)} 题',
        'questions': items,
    }


def write_js(bank, out_path):
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(bank, ensure_ascii=False, indent=1)
    text = '/* 由 bank_build.py 生成 —— ' + bank['name'] + ' */\n'
    text += '(window.QBANKS = window.QBANKS || []).push(' + body + ');\n'
    out_path.write_text(text, encoding='utf-8')
    return out_path


def update_registry(registry_path, filename):
    p = Path(registry_path)
    if not p.exists():
        return False
    txt = p.read_text(encoding='utf-8')
    if filename in txt:
        return True
    m = re.search(r'(window\.QBANKS_FILES\s*=\s*\[)(.*?)(\])', txt, re.S)
    if not m:
        return False
    inner = m.group(2)
    if inner.strip():
        new_inner = inner.rstrip()
        if not new_inner.endswith(','):
            new_inner += ','
        new_inner += "\n  '" + filename + "'\n"
    else:
        new_inner = "\n  '" + filename + "'\n"
    txt = txt[:m.start(2)] + new_inner + txt[m.end(2):]
    p.write_text(txt, encoding='utf-8')
    return True


def slugify(name):
    s = re.sub(r'[^\w\u4e00-\u9fff-]+', '-', name).strip('-')
    return s or 'bank'


# ---------------------------------------------------------------- 主流程

def convert_one(path, args, out_dir, registry_path):
    path = Path(path)
    print(f'[读取] {path.name}')
    try:
        lines = load_lines(path, ocr=args.ocr)
    except Exception as e:
        print(f'  ! 读取失败：{e}')
        return None
    if not lines:
        print('  ! 没有读到文字（可能是纯图片扫描件，试试 --ocr）')
        return None
    print(f'  原始行数 {len(lines)}')

    name = args.name or path.stem
    questions = parse_questions(lines, default_type=args.type, verbose=True)
    if not questions:
        print('  ! 没解析出题目，检查一下文档格式')
        return None

    # 简单质量检查
    no_answer = [q for q in questions if not q['answer']]
    if no_answer:
        print(f'  ~ 有 {len(no_answer)} 题没识别到答案，建议人工核对')

    bank = build_bank(name, args.icon, args.desc, questions)

    if args.json_only:
        out = Path(out_dir) / (slugify(name) + '.json')
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(bank, ensure_ascii=False, indent=1), encoding='utf-8')
        print(f'[完成] {out}  （可在网页「导入题库」里选它）')
        return out

    out = Path(out_dir) / (slugify(name) + '.js')
    write_js(bank, out)
    print(f'[完成] {out}')
    if registry_path and Path(registry_path).exists():
        if update_registry(registry_path, out.name):
            print(f'  已登记到 {Path(registry_path).name}')
        else:
            print(f'  ! 自动登记失败，请手动把 {out.name} 加进 registry.js')
    return out


def main():
    ap = argparse.ArgumentParser(description='把 Word/PDF/PPT/文本 转成刷题台题库')
    ap.add_argument('input', help='输入文件，或包含多个文档的目录')
    ap.add_argument('--name', help='科目名（默认用文件名）')
    ap.add_argument('--icon', default='📘', help='图标 emoji（默认 📘）')
    ap.add_argument('--desc', default='', help='科目描述')
    ap.add_argument('--type', default='single', choices=['single', 'multiple', 'judge', 'fill', 'short'],
                    help='文档没写题型时的默认题型')
    ap.add_argument('--out', default=None, help='输出目录或 .js 文件路径（默认与脚本同级的 ../data）')
    ap.add_argument('--registry', default=None, help='registry.js 路径（默认 ../data/registry.js）')
    ap.add_argument('--json-only', action='store_true', help='只输出 JSON（用于网页导入）')
    ap.add_argument('--ocr', action='store_true', help='对 PDF 扫描页做 OCR')
    args = ap.parse_args()

    here = Path(__file__).resolve().parent
    project = here.parent
    data_dir = project / 'data'

    out_dir = Path(args.out) if args.out else data_dir
    if args.registry:
        registry = Path(args.registry)
    elif args.out:
        op = Path(args.out)
        registry = (op if op.is_dir() or not op.suffix else op.parent) / 'registry.js'
    else:
        registry = data_dir / 'registry.js'

    inp = Path(args.input)
    if inp.is_dir():
        files = [p for p in sorted(inp.iterdir())
                 if p.suffix.lower() in ('.docx', '.pdf', '.pptx', '.txt', '.md')]
        if not files:
            print('目录里没有可转换的文档')
            return
        print(f'批量转换 {len(files)} 个文件\n')
        ok = 0
        for f in files:
            a = argparse.Namespace(**vars(args))
            a.name = None  # 每个文件用自己的文件名
            if convert_one(f, a, out_dir, registry):
                ok += 1
            print()
        print(f'完成 {ok}/{len(files)}')
        return

    convert_one(inp, args, out_dir, registry)


if __name__ == '__main__':
    main()
