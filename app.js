/* 刷题台 · 通用刷题引擎
 * 纯前端 / 零依赖 / 双击即用
 * 科目与题库完全数据驱动，任何学科都能用
 */
'use strict';

/* ============================================================
 * 常量
 * ============================================================ */
var LS_KEY = 'shuatitai_v1';
var SR_INTERVALS = [1, 3, 7, 15, 30];              // 艾宾浩斯：连对越多间隔越长（天）
var WRONG_TYPES = ['概念不清', '记忆错误', '理解偏差', '审题粗心'];
var TYPE_NAMES = { single: '单选', multiple: '多选', judge: '判断', fill: '填空', short: '简答' };
var LETTERS = 'ABCDEFGHIJ';

/* ============================================================
 * 小工具
 * ============================================================ */
function $(sel, root) { return (root || document).querySelector(sel); }
function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
/* 允许题库里的简单 HTML（图片/上下标），但剥掉脚本与事件属性 */
function safeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}
function shuffle(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function sample(arr, n) { return shuffle(arr).slice(0, n); }
function uid(prefix) { return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function gidOf(bankId, qid) { return bankId + '::' + qid; }

var _toastTimer = null;
function toast(msg, ms) {
  var t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
}

/* ============================================================
 * 存储
 * ============================================================ */
function loadStore() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; }
  catch (e) { return {}; }
}
function saveStore(s) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); return true; }
  catch (e) { toast('浏览器存储已满，进度未能保存'); return false; }
}
function mutate(fn) { var s = loadStore(); var r = fn(s); saveStore(s); return r; }

function ensureWrong(s, gid, bankId, qid) {
  s.wrong = s.wrong || {};
  if (!s.wrong[gid] || typeof s.wrong[gid] !== 'object') {
    s.wrong[gid] = { b: bankId, q: qid, added: Date.now(), type: '', due: 0, streak: 0, last: 0, reviews: 0 };
  }
  return s.wrong[gid];
}
function isWrong(gid) { var s = loadStore(); return !!(s.wrong && s.wrong[gid]); }

/* 艾宾浩斯：答对 → 下一个间隔；答错 → 6 小时后再来 */
function reviewResult(gid, ok) {
  mutate(function (s) {
    var rec = s.wrong[gid];
    if (!rec) return;
    rec.reviews = (rec.reviews || 0) + 1;
    rec.last = Date.now();
    rec.streak = ok ? (rec.streak || 0) + 1 : 0;
    rec.due = ok
      ? Date.now() + SR_INTERVALS[Math.min(rec.streak, SR_INTERVALS.length - 1)] * 86400000
      : Date.now() + 6 * 3600 * 1000;
  });
}
function dueCount() {
  var s = loadStore(), now = Date.now(), n = 0;
  var w = s.wrong || {};
  Object.keys(w).forEach(function (k) { if (w[k] && w[k].due <= now) n++; });
  return n;
}

/* 记一次作答（刷新科目进度 + 写入错题本） */
function recordAnswer(bankId, qid, ok) {
  mutate(function (s) {
    s.progress = s.progress || {};
    s.progress[bankId] = s.progress[bankId] || { total: 0, correct: 0, byId: {} };
    var p = s.progress[bankId];
    var prev = p.byId[qid];
    if (prev) { p.total -= 1; if (prev.ok) p.correct -= 1; }
    p.total += 1;
    if (ok) p.correct += 1;
    p.byId[qid] = { ok: ok, ts: Date.now() };
    if (!ok) ensureWrong(s, gidOf(bankId, qid), bankId, qid);
  });
}
/* 记一次刷题日志 */
function logAnswer(bankId, q, ok, shown, answerShown) {
  mutate(function (s) {
    s.log = s.log || [];
    s.log.unshift({
      b: bankId, q: q.id, stem: String(q.stem || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 70),
      sel: shown == null ? '' : String(shown), ans: answerShown == null ? '' : String(answerShown),
      ok: ok, ts: Date.now()
    });
    s.log = s.log.slice(0, 200);
  });
}
function recordDrill(bankId, q, ok, shown) {
  recordAnswer(bankId, q.id, ok);
  logAnswer(bankId, q, ok, shown, answerText(q));
}
/* 改判：算我答对了（撤销错题、修正进度与日志） */
function amendToCorrect(bankId, qid) {
  mutate(function (s) {
    var gid = gidOf(bankId, qid);
    if (s.wrong) delete s.wrong[gid];
    var p = (s.progress || {})[bankId];
    if (p && p.byId && p.byId[qid] && !p.byId[qid].ok) {
      p.byId[qid].ok = true;
      p.correct = (p.correct || 0) + 1;
    }
    if (s.log && s.log[0] && s.log[0].b === bankId && s.log[0].q === qid) s.log[0].ok = true;
  });
  toast('已改判为答对');
}

/* ============================================================
 * 题库：规范化
 * ============================================================ */
var Banks = {
  list: [],
  map: {},
  load: function () {
    var builtin = (window.QBANKS || []).slice();
    var imported = [];
    try {
      var s = loadStore();
      imported = (s.imported || []).map(function (b) { b.__imported = true; return b; });
    } catch (e) {}
    var all = builtin.concat(imported);
    this.list = [];
    this.map = {};
    for (var i = 0; i < all.length; i++) {
      var b;
      try { b = normalizeBank(all[i]); } catch (e) { console.warn('题库解析失败', e); continue; }
      if (!b.questions.length) continue;
      while (this.map[b.id]) b.id = b.id + '_' + Math.random().toString(36).slice(2, 5);
      this.list.push(b);
      this.map[b.id] = b;
    }
    return this.list;
  },
  get: function (id) { return this.map[id] || null; }
};

function isJudgeOptions(opts) {
  if (!opts || opts.length !== 2) return false;
  var pair = opts.map(function (o) { return normText(o); }).join('|');
  return /正确|对|√|true|是/.test(pair) && /错误|错|×|false|否/.test(pair);
}

function normText(s) {
  return String(s == null ? '' : s)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、（）【】“”‘’《》,.;:()\[\]"'!?！？…—-]/g, '')
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    })
    .toLowerCase();
}

function normType(raw) {
  var t = String(raw.type || raw.t || raw.qt || '').toLowerCase();
  if (/多选|multiple|multi|checkbox/.test(t)) return 'multiple';
  if (/判断|judge|bool|truefalse/.test(t)) return 'judge';
  if (/填空|fill|blank/.test(t)) return 'fill';
  if (/简答|问答|short|essay|解答|主观|论述/.test(t)) return 'short';
  if (/单选|single|radio|choice|选择/.test(t)) return 'single';
  var opts = raw.options || raw.opts;
  if (Array.isArray(opts) && opts.length) return isJudgeOptions(opts) ? 'judge' : 'single';
  if (raw.answer || raw.ans) return 'short';
  return 'short';
}

function normOptions(raw) {
  var opts = raw.options || raw.opts;
  if (!opts || !Array.isArray(opts) || !opts.length) return [];
  return opts.map(function (o) {
    if (typeof o === 'string') return o;
    if (o && typeof o === 'object') {
      if (o.v != null) return String(o.v);
      if (o.text != null) return String(o.text);
      if (o.label != null) return String(o.label);
    }
    return String(o == null ? '' : o);
  }).filter(function (x) { return String(x).trim() !== ''; });
}

function judgeLetter(val, opts) {
  var s = String(val == null ? '' : val).trim();
  if (/^[A-Ja-j]$/.test(s)) return s.toUpperCase();
  for (var i = 0; i < opts.length; i++) {
    if (normText(opts[i]) === normText(s)) return LETTERS[i];
  }
  var low = s.toLowerCase();
  if (['正确', '对', '√', 'true', 't', '是', '1'].indexOf(low) >= 0 || s === '正确' || s === '对' || s === '√' || s === '是') return 'A';
  if (['错误', '错', '×', 'false', 'f', '否', '0'].indexOf(low) >= 0 || s === '错误' || s === '错' || s === '×' || s === '否') return 'B';
  return 'A';
}

function normAnswer(q, raw) {
  var a = raw.answer != null ? raw.answer : (raw.ans != null ? raw.ans : raw.answers);
  if (q.type === 'multiple') {
    var arr = [];
    if (Array.isArray(a)) arr = a.slice();
    else if (a == null) arr = [];
    else arr = String(a).split(/[,，、\/\s]+/).filter(Boolean);
    arr = arr.map(function (x) {
      x = String(x).trim();
      if (/^\d+$/.test(x)) return LETTERS[Number(x)] || x;
      return x.toUpperCase();
    }).filter(function (x) { return x && LETTERS.indexOf(x) >= 0; });
    // 去重排序
    arr = arr.filter(function (v, i) { return arr.indexOf(v) === i; });
    return arr.sort();
  }
  if (q.type === 'single' || q.type === 'judge') {
    if (a == null) return 'A';
    if (typeof a === 'number') return LETTERS[a] || 'A';
    var s = String(a).trim();
    if (/^\d+$/.test(s)) return LETTERS[Number(s)] || 'A';
    if (q.type === 'judge') return judgeLetter(s, q.options);
    var up = s.toUpperCase();
    if (LETTERS.indexOf(up) >= 0) return up;
    // 答案写的是选项原文
    for (var i = 0; i < q.options.length; i++) {
      if (normText(q.options[i]) === normText(s)) return LETTERS[i];
    }
    return up;
  }
  // fill / short
  if (Array.isArray(a)) return a.map(String).filter(function (x) { return x.trim() !== ''; });
  if (a == null) return '';
  return String(a);
}

function normalizeQuestion(raw, bankId, idx, seen) {
  var q = {};
  q.id = String(raw.id != null ? raw.id : (idx + 1));
  if (seen[q.id]) q.id = q.id + '-' + (idx + 1);
  seen[q.id] = 1;

  q.stem = String(raw.stem != null ? raw.stem : (raw.q != null ? raw.q : raw.question != null ? raw.question : '')).trim();
  q.explain = String(raw.explain != null ? raw.explain : (raw.exp != null ? raw.exp : (raw.analysis != null ? raw.analysis : (raw.jiexi != null ? raw.jiexi : ''))));
  q.chapter = String(raw.chapter != null ? raw.chapter : (raw.sec != null ? raw.sec : (raw.section != null ? raw.section : (raw.knowledge != null ? raw.knowledge : '')))).trim();
  q.year = raw.year != null ? raw.year : (raw.y != null ? raw.y : '');

  q.type = normType(raw);
  q.options = normOptions(raw);

  if (q.type === 'judge') {
    if (q.options.length < 2) q.options = ['正确', '错误'];
    if (q.options.length > 2) q.options = q.options.slice(0, 2);
  }
  if ((q.type === 'single' || q.type === 'multiple') && !q.options.length) {
    q.type = 'short';
  }

  q.answer = normAnswer(q, raw);

  // 选择题答案越界保护
  if ((q.type === 'single' || q.type === 'judge') && typeof q.answer === 'string' &&
      LETTERS.indexOf(q.answer) >= q.options.length && q.options.length) {
    q.answer = 'A';
  }
  if (q.type === 'multiple') {
    q.answer = q.answer.filter(function (x) { return LETTERS.indexOf(x) < q.options.length; });
    if (!q.answer.length && q.options.length) q.answer = ['A'];
  }
  return q;
}

function normalizeBank(raw) {
  var bank = {
    id: String(raw.id || raw.key || ('bank_' + Math.random().toString(36).slice(2, 8))),
    name: String(raw.name || raw.title || '未命名题库'),
    icon: raw.icon || '📘',
    desc: String(raw.desc || raw.description || ''),
    imported: !!raw.__imported,
    questions: []
  };
  var seen = {};
  var list = raw.questions || raw.items || raw.list || [];
  for (var i = 0; i < list.length; i++) {
    var q = normalizeQuestion(list[i], bank.id, i, seen);
    if (q.stem) bank.questions.push(q);
  }
  return bank;
}

/* ============================================================
 * 判分
 * ============================================================ */
function checkAnswer(q, resp) {
  if (q.type === 'multiple') {
    var a = (q.answer || []).slice().sort().join(',');
    var b = (resp || []).slice().sort().join(',');
    return a === b;
  }
  if (q.type === 'fill') {
    if (!q.answer || !q.answer.length) return null;
    var pool = Array.isArray(q.answer) ? q.answer : [q.answer];
    for (var i = 0; i < pool.length; i++) {
      if (normText(pool[i]) === normText(resp)) return true;
    }
    return false;
  }
  if (q.type === 'short') return null;
  return String(q.answer) === String(resp);
}

function answerText(q) {
  if (q.type === 'multiple') return (q.answer || []).join('');
  if (q.type === 'fill') {
    var a = Array.isArray(q.answer) ? q.answer : [q.answer];
    return a.filter(Boolean).join(' / ');
  }
  return q.answer == null ? '' : String(q.answer);
}
function answerDisplay(q) {
  if (q.type === 'single' || q.type === 'judge' || q.type === 'multiple') {
    var lab = answerText(q);
    var texts = [];
    for (var i = 0; i < lab.length; i++) {
      var idx = LETTERS.indexOf(lab[i]);
      if (idx >= 0 && q.options[idx] != null) {
        texts.push(lab[i] + '. ' + String(q.options[idx]).replace(/<[^>]+>/g, ''));
      } else if (lab[i]) texts.push(lab[i]);
    }
    return texts.join('　');
  }
  return answerText(q);
}

/* ============================================================
 * App
 * ============================================================ */
var App = {
  state: { banks: [], view: 'home', setup: null, session: null, review: null },

  go: function (view, arg) {
    this.state.view = view;
    $all('nav a').forEach(function (a) {
      a.classList.toggle('active', a.dataset.nav === view);
    });
    var main = $('#app');
    if (!main) return;
    try { window.scrollTo(0, 0); } catch (e) {}
    if (view === 'home') return this.renderHome(main);
    if (view === 'subject') return this.renderSubject(main, arg);
    if (view === 'drill') return this.renderDrill(main);
    if (view === 'wrong') return this.renderWrong(main);
    if (view === 'review') return this.renderReview(main);
    if (view === 'stats') return this.renderStats(main);
    if (view === 'help') return this.renderHelp(main);
  },

  reload: function () {
    Banks.load();
    this.state.banks = Banks.list;
    this.go('home');
  },

  /* ---------- 首页 ---------- */
  renderHome: function (main) {
    var self = this;
    var banks = Banks.list;
    var due = dueCount();
    var totalQ = 0, doneQ = 0;
    var s = loadStore();
    banks.forEach(function (b) {
      totalQ += b.questions.length;
      var p = (s.progress || {})[b.id];
      doneQ += p ? Object.keys(p.byId || {}).length : 0;
    });

    if (!banks.length) {
      main.innerHTML =
        '<h2 class="sec">我的题库</h2>' +
        '<p class="sub">还没有题库。点下面导入一个 JSON 题库，或把题库文件放进 data 文件夹。</p>' +
        '<div class="empty" style="padding:56px 16px">' +
        '  <div style="font-size:34px;margin-bottom:8px">📚</div>' +
        '  <p style="margin-bottom:16px">题库为空</p>' +
        '  <button class="btn" onclick="App.importBank()">＋ 导入题库 JSON</button>' +
        '  <p class="sub" style="margin-top:14px">格式说明见 <a onclick="App.go(\'help\')" style="cursor:pointer">帮助</a></p>' +
        '</div>';
      return;
    }

    var html =
      '<div class="row spread" style="align-items:flex-end">' +
      '  <div><h2 class="sec">我的题库</h2>' +
      '  <p class="sub" style="margin:2px 0 0">' + banks.length + ' 个科目 · ' + totalQ + ' 道题 · 已做 ' + doneQ + ' 道' +
      (due ? ' · <b style="color:var(--primary)">' + due + ' 道待复习</b>' : '') + '</p></div>' +
      '  <button class="btn ghost sm" onclick="App.importBank()">＋ 导入</button>' +
      '</div>' +
      '<div class="cards">';

    banks.forEach(function (b) {
      var p = (s.progress || {})[b.id];
      var done = p ? Object.keys(p.byId || {}).length : 0;
      var acc = p && p.total ? Math.round(p.correct / p.total * 100) : 0;
      var pct = b.questions.length ? Math.round(done / b.questions.length * 100) : 0;
      var myDue = 0;
      var w = s.wrong || {};
      Object.keys(w).forEach(function (k) { if (w[k] && w[k].b === b.id && w[k].due <= Date.now()) myDue++; });

      // 章节标签
      var chapters = [];
      b.questions.forEach(function (q) { if (q.chapter && chapters.indexOf(q.chapter) < 0) chapters.push(q.chapter); });
      var tags = chapters.slice(0, 2).map(function (c) { return '<span class="tag gray">' + esc(c) + '</span>'; }).join('');
      if (chapters.length > 2) tags += '<span class="tag gray">+' + (chapters.length - 2) + '</span>';

      html +=
        '<div class="card" onclick="App.openSubject(\'' + b.id + '\')">' +
        (myDue ? '<span class="badge-due">' + myDue + ' 待复习</span>' : '') +
        '  <div class="ic">' + esc(b.icon) + '</div>' +
        '  <h3>' + esc(b.name) + '</h3>' +
        '  <div class="meta">' + b.questions.length + ' 题' +
        (done ? ' · 已做 ' + done + ' · 正确率 ' + acc + '%' : ' · 还没开始') + '</div>' +
        '  <div class="bar"><i style="width:' + pct + '%"></i></div>' +
        (tags ? '<div class="row">' + tags + '</div>' : '') +
        '</div>';
    });

    html += '<div class="card add" onclick="App.importBank()"><div class="plus">＋</div><div>导入题库</div></div>';
    html += '</div>';
    main.innerHTML = html;
  },

  openSubject: function (id) { this.go('subject', id); },

  /* ---------- 科目设置 ---------- */
  renderSubject: function (main, bankId) {
    var self = this;
    var b = Banks.get(bankId);
    if (!b) { toast('题库不存在'); return this.go('home'); }
    var st = this.state.setup = { bankId: bankId, mode: 'random', chapter: 'all', type: 'all', onlyWrong: false };

    var chapters = [], types = [];
    b.questions.forEach(function (q) {
      if (q.chapter && chapters.indexOf(q.chapter) < 0) chapters.push(q.chapter);
      if (types.indexOf(q.type) < 0) types.push(q.type);
    });
    var order = ['single', 'multiple', 'judge', 'fill', 'short'];
    types.sort(function (a, c) { return order.indexOf(a) - order.indexOf(c); });

    var seqPos = (loadStore().seq || {})[bankId];

    var html =
      '<div class="row spread mb" style="align-items:center">' +
      '  <h2 class="sec" style="margin:0">' + esc(b.icon) + ' ' + esc(b.name) + '</h2>' +
      '  <button class="btn ghost sm" onclick="App.go(\'home\')">← 返回</button>' +
      '</div>' +
      '<p class="sub">' + b.questions.length + ' 题' + (b.desc ? ' · ' + esc(b.desc) : '') + '</p>' +
      '<div class="panel">' +
      '  <div class="field"><label>练习方式</label><div class="seg" id="f-mode">' +
      '    <button class="on" data-v="random">随机练习</button>' +
      '    <button data-v="seq">顺序练习' + (seqPos ? '（接着上次）' : '') + '</button>' +
      '  </div></div>';

    if (chapters.length > 1) {
      html += '<div class="field"><label>章节 / 分类</label><div class="seg" id="f-chapter">' +
        '<button class="on" data-v="all">全部</button>' +
        chapters.map(function (c) { return '<button data-v="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') +
        '</div></div>';
    }
    if (types.length > 1) {
      html += '<div class="field"><label>题型</label><div class="seg" id="f-type">' +
        '<button class="on" data-v="all">全部</button>' +
        types.map(function (t) { return '<button data-v="' + t + '">' + (TYPE_NAMES[t] || t) + '</button>'; }).join('') +
        '</div></div>';
    }

    html +=
      '  <div class="field"><label>范围</label><div class="seg" id="f-scope">' +
      '    <button class="on" data-v="all">全部题目</button>' +
      '    <button data-v="undone">只练没做过的</button>' +
      '    <button data-v="wrong">只练错题</button>' +
      '  </div></div>' +
      '  <div class="row mt spread">' +
      '    <button class="btn" id="start">开始练习 ▶</button>' +
      '    <span class="sub" id="pool-info" style="margin:0"></span>' +
      '  </div>' +
      '</div>' +
      '<div class="row mt wrap" style="gap:8px">' +
      '  <button class="btn gray sm" onclick="App.exportBank(\'' + b.id + '\')">导出题库 JSON</button>' +
      (b.imported ? '<button class="btn gray sm" onclick="App.deleteBank(\'' + b.id + '\')">删除这个题库</button>' : '') +
      '  <button class="btn gray sm" onclick="App.resetSubject(\'' + b.id + '\')">清空本科进度</button>' +
      '</div>';

    main.innerHTML = html;

    function syncInfo() {
      var pool = self.buildPool(b, st);
      $('#pool-info').textContent = pool.length ? '本次 ' + pool.length + ' 题' : '这个筛选下没有题';
    }
    $all('.seg', main).forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var btn = e.target.closest('button');
        if (!btn) return;
        $all('button', seg).forEach(function (x) { x.classList.remove('on'); });
        btn.classList.add('on');
        var id = seg.id;
        if (id === 'f-mode') st.mode = btn.dataset.v;
        if (id === 'f-chapter') st.chapter = btn.dataset.v;
        if (id === 'f-type') st.type = btn.dataset.v;
        if (id === 'f-scope') st.onlyWrong = btn.dataset.v === 'wrong';
        st.scope = btn.dataset.v;
        syncInfo();
      });
    });
    $('#start').onclick = function () { self.startSession(b, st); };
    syncInfo();
  },

  buildPool: function (bank, st) {
    var qs = bank.questions.slice();
    if (st.chapter && st.chapter !== 'all') {
      qs = qs.filter(function (q) { return q.chapter === st.chapter; });
    }
    if (st.type && st.type !== 'all') {
      qs = qs.filter(function (q) { return q.type === st.type; });
    }
    if (st.scope === 'wrong') {
      qs = qs.filter(function (q) { return isWrong(gidOf(bank.id, q.id)); });
    }
    if (st.scope === 'undone') {
      var p = (loadStore().progress || {})[bank.id];
      var byId = (p && p.byId) || {};
      qs = qs.filter(function (q) { return !byId[q.id]; });
    }
    return qs;
  },

  startSession: function (bank, st) {
    var pool = this.buildPool(bank, st);
    if (!pool.length) { toast('这个筛选下没有题目'); return; }
    var queue;
    if (st.mode === 'seq') {
      queue = pool.slice();
      var last = (loadStore().seq || {})[bank.id];
      if (last) {
        var pos = -1;
        for (var i = 0; i < queue.length; i++) { if (queue[i].id === last) { pos = i; break; } }
        if (pos >= 0) queue = queue.slice(pos + 1).concat(queue.slice(0, pos + 1));
      }
    } else {
      queue = shuffle(pool);
    }
    this.state.session = {
      bankId: bank.id,
      mode: st.mode,
      queue: queue.map(function (q) { return q.id; }),
      idx: 0,
      answered: false,
      resp: null,
      correctCount: 0,
      answerCount: 0
    };
    this.go('drill');
  },

  /* ---------- 答题页 ---------- */
  renderDrill: function (main) {
    var s = this.state.session;
    if (!s) return this.go('home');
    var bank = Banks.get(s.bankId);
    if (!bank) return this.go('home');
    if (s.idx >= s.queue.length) s.idx = 0;

    var qid = s.queue[s.idx];
    var q = null;
    for (var i = 0; i < bank.questions.length; i++) { if (bank.questions[i].id === qid) { q = bank.questions[i]; break; } }
    if (!q) return this.go('home');

    var total = s.queue.length;
    var pct = Math.round(s.idx / total * 100);

    main.innerHTML =
      '<div class="row spread mb" style="align-items:center">' +
      '  <button class="btn ghost sm" onclick="App.go(\'subject\',\'' + bank.id + '\')">← 设置</button>' +
      '  <span class="sub" style="margin:0">第 <b style="color:var(--primary)">' + (s.idx + 1) + '</b> / ' + total + ' 题' +
      (s.answerCount ? '　·　本轮到目前 ' + Math.round(s.correctCount / s.answerCount * 100) + '%' : '') + '</span>' +
      '</div>' +
      '<div class="progress"><i style="width:' + pct + '%"></i></div>' +
      '<div class="panel" id="qpanel"></div>';

    this.renderQuestion($('#qpanel'), q, bank.id, {
      mode: 'drill',
      onDone: function (ok) {
        s.answered = true;
        s.correctCount += ok ? 1 : 0;
        s.answerCount += 1;
        if (s.mode === 'seq') {
          mutate(function (store) {
            store.seq = store.seq || {};
            store.seq[bank.id] = q.id;
          });
        }
      }
    });
  },

  nextQuestion: function () {
    var s = this.state.session;
    if (!s) return;
    if (s.idx >= s.queue.length - 1) {
      toast('这一轮做完了，重新开始一轮');
      s.idx = 0;
      if (s.mode !== 'seq') s.queue = shuffle(s.queue);
    } else {
      s.idx += 1;
    }
    s.answered = false;
    s.resp = null;
    this.go('drill');
  },

  prevQuestion: function () {
    var s = this.state.session;
    if (!s) return;
    if (s.idx > 0) s.idx -= 1;
    s.answered = false;
    s.resp = null;
    this.go('drill');
  },

  /* ---------- 核心：渲染一道题 ---------- */
  renderQuestion: function (panel, q, bankId, opt) {
    var self = this;
    var meta = [];
    if (q.chapter) meta.push(q.chapter);
    meta.push(TYPE_NAMES[q.type] || q.type);
    if (q.year) meta.push(q.year + ' 年');
    var gid = gidOf(bankId, q.id);
    var marked = isWrong(gid);

    var html =
      '<div class="qmeta">' + meta.map(function (m) { return '<span>' + esc(m) + '</span>'; }).join('') + '</div>' +
      '<div class="qstem">' + safeHtml(q.stem) + '</div>';

    // 选项区
    if (q.type === 'single' || q.type === 'judge' || q.type === 'multiple') {
      html += '<div class="opts" id="opts">';
      q.options.forEach(function (o, i) {
        html += '<div class="opt" data-k="' + LETTERS[i] + '">' +
          '<span class="lab">' + LETTERS[i] + '</span>' +
          '<span class="ov">' + safeHtml(o) + '</span></div>';
      });
      html += '</div>';
    } else if (q.type === 'fill') {
      html += '<div style="margin-top:15px"><input class="fillinput" id="fill-in" type="text" placeholder="在这里输入答案" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div>';
    } else {
      html += '<div style="margin-top:15px"><textarea class="fillinput" id="fill-in" placeholder="先自己写下要点，再看参考答案对照（可不填）"></textarea></div>';
    }

    html += '<div id="reveal"></div><div class="row mt" id="actions"></div>';
    panel.innerHTML = html;

    var reveal = $('#reveal', panel);
    var actions = $('#actions', panel);
    var answered = false;

    function markSelection(k) {
      $all('.opt', panel).forEach(function (el) {
        if (el.dataset.k === k) el.classList.add('sel');
        else el.classList.remove('sel');
      });
      var sb = $('#submit', panel);
      if (sb) sb.disabled = false;
    }
    function markMulti(k) {
      var el = $('.opt[data-k="' + k + '"]', panel);
      if (el) el.classList.toggle('sel');
      var sb = $('#submit', panel);
      if (sb) sb.disabled = ($all('.opt.sel', panel).length === 0);
    }
    function selectedSingle() {
      var el = $('.opt.sel', panel);
      return el ? el.dataset.k : null;
    }
    function selectedMulti() {
      return $all('.opt.sel', panel).map(function (el) { return el.dataset.k; }).sort();
    }

    /* 作答并判分 */
    function submit() {
      if (answered) return;
      var resp = null;
      if (q.type === 'multiple') {
        resp = selectedMulti();
        if (!resp.length) { toast('至少选一项'); return; }
      } else if (q.type === 'single' || q.type === 'judge') {
        resp = selectedSingle();
        if (!resp) { toast('先选一个选项'); return; }
      } else {
        var inp = $('#fill-in', panel);
        resp = inp ? inp.value.trim() : '';
        if (q.type === 'fill' && !resp) { toast('先输入答案'); return; }
      }
      answered = true;
      var ok = checkAnswer(q, resp);
      var selfJudged = (ok === null);
      showResult(resp, ok, selfJudged);
    }

    /* 显示结果 */
    function showResult(resp, ok, selfJudged) {
      // 客观题：提交即记录，不等到点「下一题」
      if (!selfJudged) commit(ok, resp);
      // 选项着色
      var ansLetters = q.type === 'multiple' ? (q.answer || []) : [q.answer];
      $all('.opt', panel).forEach(function (el) {
        var k = el.dataset.k;
        var isAns = ansLetters.indexOf(k) >= 0;
        var isSel = q.type === 'multiple'
          ? (resp || []).indexOf(k) >= 0
          : resp === k;
        el.classList.remove('sel');
        el.classList.add('static');
        if (isSel) el.classList.add('picked');
        if (isAns) el.classList.add('correct');
        else if (isSel) el.classList.add('wrong');
        else el.classList.add('dim');
      });
      // 锁定输入
      var inp = $('#fill-in', panel);
      if (inp) { inp.readOnly = true; inp.style.opacity = '.75'; }

      var boxCls = selfJudged ? '' : (ok ? 'ok' : 'bad');
      var head, extra = '';

      if (q.type === 'fill') {
        head = selfJudged
          ? '看下参考答案，你自己判断'
          : (ok ? '✅ 答对了' : '❌ 答错了');
        extra = '<div class="exp">你的答案：<b>' + esc(resp || '（空）') + '</b><br>参考答案：<b style="color:var(--primary)">' + esc(answerText(q)) + '</b></div>';
      } else if (q.type === 'short') {
        head = '参考答案';
        extra = '<div class="exp">' + esc(answerText(q)) + '</div>';
      } else {
        head = ok ? '✅ 答对了' : '❌ 答错了　正确答案 ' + answerText(q);
        extra = (q.explain ? '<div class="exp" style="margin-top:6px">' + safeHtml(q.explain) + '</div>' : '');
        if (!ok) {
          var shownResp = q.type === 'multiple' ? (resp || []).join('') : resp;
          extra = '<div class="exp sub" style="margin:0 0 6px">你的答案：' + esc(shownResp || '未作答') + '</div>' + extra;
        }
      }

      if (q.type === 'fill' && !selfJudged && q.explain) {
        extra += '<div class="exp" style="margin-top:6px;color:var(--muted)">' + safeHtml(q.explain) + '</div>';
      }
      if ((q.type === 'single' || q.type === 'multiple' || q.type === 'judge') && q.explain) {
        // 已在上面加过
      }
      if (q.type === 'short' && q.explain) {
        extra += '<div class="exp" style="margin-top:6px;color:var(--muted);border-top:1px dashed var(--border);padding-top:6px">' + safeHtml(q.explain) + '</div>';
      }

      reveal.innerHTML = '<div class="ansbox ' + boxCls + '"><div class="h">' + head + '</div>' + extra + '</div>';

      /* 主观题 / 判不准：自评按钮 */
      if (selfJudged) {
        actions.innerHTML =
          '<button class="btn ok" id="self-ok">我会了 ✓</button>' +
          '<button class="btn bad" id="self-no">还不会 ✗</button>' +
          '<button class="btn gray" id="wbtn">' + (marked ? '★ 已在错题本' : '☆ 加入错题本') + '</button>';
        $('#self-ok', panel).onclick = function () { commit(true, resp); self.nextQuestion(); };
        $('#self-no', panel).onclick = function () { commit(false, resp); self.nextQuestion(); };
      } else if (!ok) {
        actions.innerHTML =
          '<button class="btn" id="next">下一题 ▶</button>' +
          '<button class="btn gray" id="self-ok">其实我答对了 ✓</button>' +
          '<button class="btn gray" id="wbtn">★ 已在错题本</button>';
        $('#next', panel).onclick = function () { self.nextQuestion(); };
        $('#self-ok', panel).onclick = function () { amendToCorrect(bankId, q.id); self.nextQuestion(); };
      } else {
        actions.innerHTML =
          '<button class="btn" id="next">下一题 ▶</button>' +
          '<button class="btn gray" id="wbtn">' + (marked ? '★ 已在错题本' : '☆ 加入错题本') + '</button>';
        $('#next', panel).onclick = function () { self.nextQuestion(); };
      }

      var wbtn = $('#wbtn', panel);
      if (wbtn) {
        wbtn.onclick = function () {
          var m = isWrong(gid);
          if (m) {
            mutate(function (s) { delete s.wrong[gid]; });
            wbtn.textContent = '☆ 加入错题本';
            toast('已移出错题本');
          } else {
            mutate(function (s) { ensureWrong(s, gid, bankId, q.id); });
            wbtn.textContent = '★ 已在错题本';
            toast('已加入错题本');
          }
        };
      }
    }

    function commit(ok, resp) {
      if (panel.dataset.recorded) return;
      panel.dataset.recorded = '1';
      recordDrill(bankId, q, ok, q.type === 'multiple' ? (resp || []).join('') : resp);
      if (opt.onDone) opt.onDone(ok, q);
      var wb = $('#wbtn', panel);
      if (wb) wb.textContent = isWrong(gid) ? '★ 已在错题本' : '☆ 加入错题本';
    }

    /* 事件绑定 */
    if (q.type === 'single' || q.type === 'judge') {
      $all('.opt', panel).forEach(function (el) {
        el.onclick = function () {
          if (answered) return;
          markSelection(el.dataset.k);
        };
      });
      actions.innerHTML = '<button class="btn" id="submit" disabled>提交答案</button><span class="sub" style="margin:0">点选项作答</span>';
      $('#submit', panel).onclick = submit;
    } else if (q.type === 'multiple') {
      $all('.opt', panel).forEach(function (el) {
        el.onclick = function () {
          if (answered) return;
          markMulti(el.dataset.k);
        };
      });
      actions.innerHTML = '<button class="btn" id="submit" disabled>提交答案</button><span class="sub" style="margin:0">多选，选完提交</span>';
      $('#submit', panel).onclick = submit;
    } else if (q.type === 'fill') {
      actions.innerHTML = '<button class="btn" id="submit">提交答案</button>';
      $('#submit', panel).onclick = submit;
      var fi = $('#fill-in', panel);
      if (fi) fi.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
    } else {
      actions.innerHTML = '<button class="btn" id="submit">显示参考答案</button>';
      $('#submit', panel).onclick = submit;
    }
  },

  /* ---------- 错题本 ---------- */
  renderWrong: function (main) {
    var s = loadStore();
    var w = s.wrong || {};
    var keys = Object.keys(w);
    var now = Date.now();
    var due = keys.filter(function (k) { return w[k] && w[k].due <= now; }).length;

    if (!keys.length) {
      main.innerHTML =
        '<h2 class="sec">错题本</h2>' +
        '<p class="sub">共 0 题 · 数据保存在本机浏览器</p>' +
        '<div class="empty"><div style="font-size:32px;margin-bottom:8px">✨</div>还没有错题，去刷题吧。<br>答错的题会自动进来，并按遗忘曲线提醒你复习。</div>';
      return;
    }

    var dist = {};
    WRONG_TYPES.forEach(function (t) { dist[t] = 0; });
    var untagged = 0;
    keys.forEach(function (k) {
      var rec = w[k];
      if (!rec) return;
      if (rec.type && dist[rec.type] !== undefined) dist[rec.type]++;
      else untagged++;
    });

    var html =
      '<div class="row spread mb" style="align-items:center">' +
      '  <h2 class="sec" style="margin:0">错题本</h2>' +
      '  <button class="btn ghost sm" onclick="App.go(\'review\')">▶ 开始复习' + (due ? '（' + due + '）' : '') + '</button>' +
      '</div>' +
      '<p class="sub">共 ' + keys.length + ' 题 · 今日待复习 <b style="color:var(--primary)">' + due + '</b> 道（按遗忘曲线排程）</p>' +
      '<div class="panel" style="margin-bottom:16px">' +
      '  <div class="sub" style="margin-bottom:6px">错因分布（可在每题下方标记）</div>' +
      '  <div class="dist">' +
      WRONG_TYPES.map(function (t) { return '<span class="dtag">' + t + ' <b>' + dist[t] + '</b></span>'; }).join('') +
      (untagged ? '<span class="dtag">未标记 <b>' + untagged + '</b></span>' : '') +
      '  </div></div><div id="wlist"></div>';

    main.innerHTML = html;
    var list = $('#wlist', main);

    // 按到期时间排序
    keys.sort(function (a, b) { return (w[a].due || 0) - (w[b].due || 0); });

    keys.forEach(function (k) {
      var rec = w[k];
      if (!rec) return;
      var bank = Banks.get(rec.b);
      if (!bank) return;
      var q = null;
      for (var i = 0; i < bank.questions.length; i++) { if (bank.questions[i].id === rec.q) { q = bank.questions[i]; break; } }
      if (!q) return;

      var dueTxt;
      if (rec.due <= now) dueTxt = '<span class="badge bad">该复习了</span>';
      else {
        var days = Math.ceil((rec.due - now) / 86400000);
        dueTxt = '<span class="badge">' + (days <= 1 ? '明天' : days + ' 天后') + '复习</span>';
      }
      var mastered = rec.streak >= 3;

      var card = document.createElement('div');
      card.className = 'review';
      card.innerHTML =
        '<div class="rt">' +
        '<span class="badge">' + esc(bank.name) + '</span>' +
        (q.chapter ? '<span class="badge">' + esc(q.chapter) + '</span>' : '') +
        '<span class="badge">' + (TYPE_NAMES[q.type] || '') + '</span>' +
        dueTxt +
        (mastered ? '<span class="badge ok">已掌握</span>' : '') +
        '</div>' +
        '<div class="exp" style="font-size:14px">' + safeHtml(q.stem) + '</div>' +
        '<div class="exp" style="margin-top:6px"><b style="color:var(--primary)">答案：</b>' + esc(answerDisplay(q)) + '</div>' +
        '<div class="row spread mt">' +
        '  <select class="fillinput" style="width:auto;min-height:38px;padding:7px 10px;font-size:13px" onchange="App.setWrongType(\'' + esc(k) + '\',this.value)">' +
        '    <option value="">错因：未标记</option>' +
        WRONG_TYPES.map(function (t) { return '<option value="' + t + '"' + (rec.type === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') +
        '  </select>' +
        '  <span class="sub" style="margin:0">' + (mastered ? '🌟 已掌握' : '连续答对 ' + (rec.streak || 0) + ' 次') + '</span>' +
        '</div>' +
        '<div class="row mt">' +
        '  <button class="btn gray sm" onclick="App.reviewOne(\'' + esc(k) + '\')">重测这题</button>' +
        '  <button class="btn gray sm" onclick="App.removeWrong(\'' + esc(k) + '\')">移出错题本</button>' +
        '</div>';
      list.appendChild(card);
    });
  },

  setWrongType: function (gid, type) {
    mutate(function (s) { if (s.wrong[gid]) s.wrong[gid].type = type; });
  },
  removeWrong: function (gid) {
    mutate(function (s) { delete s.wrong[gid]; });
    this.go('wrong');
  },
  reviewOne: function (gid) {
    var s = loadStore();
    if (!s.wrong[gid]) return;
    var rec = s.wrong[gid];
    var bank = Banks.get(rec.b);
    if (!bank) return;
    this.state.session = {
      bankId: bank.id, mode: 'review', queue: [rec.q], idx: 0,
      answered: false, resp: null, correctCount: 0, answerCount: 0, reviewGid: gid
    };
    this.go('drill');
  },

  /* ---------- 智能复习 ---------- */
  renderReview: function (main) {
    var s = loadStore();
    var w = s.wrong || {};
    var now = Date.now();
    var queue = Object.keys(w).filter(function (k) { return w[k] && w[k].due <= now; });
    if (!queue.length) {
      var all = Object.keys(w);
      if (!all.length) {
        main.innerHTML =
          '<h2 class="sec">智能复习</h2>' +
          '<div class="empty"><div style="font-size:32px;margin-bottom:8px">🧠</div>错题本是空的。<br>先去答几道题，答错的会自动进来，按遗忘曲线找你复习。</div>' +
          '<div class="row mt"><button class="btn" onclick="App.go(\'home\')">去刷题</button></div>';
        return;
      }
      // 没有到期的，随机抽几道练手
      queue = sample(all, Math.min(5, all.length));
    }
    this.state.review = { queue: queue, idx: 0, done: 0, total: queue.length };
    this.renderReviewStep();
  },

  renderReviewStep: function () {
    var st = this.state.review;
    var main = $('#app');
    if (!st) return this.go('home');
    if (!st.queue.length) {
      main.innerHTML =
        '<h2 class="sec">智能复习</h2>' +
        '<div class="panel center"><div class="score-big">🎉</div>' +
        '<p class="sub">本轮复习完成，共 ' + st.done + ' 道。答对的已按遗忘曲线排到未来，答错的 6 小时后再见。</p>' +
        '<button class="btn" onclick="App.go(\'wrong\')">返回错题本</button></div>';
      return;
    }
    var gid = st.queue[0];
    var s = loadStore();
    var rec = (s.wrong || {})[gid];
    if (!rec) { st.queue.shift(); return this.renderReviewStep(); }
    var bank = Banks.get(rec.b);
    if (!bank) { st.queue.shift(); return this.renderReviewStep(); }
    var q = null;
    for (var i = 0; i < bank.questions.length; i++) { if (bank.questions[i].id === rec.q) { q = bank.questions[i]; break; } }
    if (!q) { mutate(function (ss) { delete ss.wrong[gid]; }); st.queue.shift(); return this.renderReviewStep(); }

    var total = st.total;
    var pct = Math.round(st.done / Math.max(1, total) * 100);

    main.innerHTML =
      '<div class="row spread mb" style="align-items:center">' +
      '  <button class="btn ghost sm" onclick="App.go(\'wrong\')">← 错题本</button>' +
      '  <span class="sub" style="margin:0">剩余 ' + st.queue.length + ' 道 · 已完成 ' + st.done + '</span>' +
      '</div>' +
      '<div class="progress"><i style="width:' + pct + '%"></i></div>' +
      '<div class="panel" id="qpanel"></div>' +
      '<div class="row mt center" style="justify-content:center">' +
      '  <button class="btn gray sm" id="mastered">我已经掌握了，别再考我</button>' +
      '</div>';

    var self = this;
    this.renderQuestion($('#qpanel'), q, bank.id, {
      mode: 'review',
      onDone: function (ok) {
        reviewResult(gid, ok);
      }
    });

    $('#mastered', main).onclick = function () {
      mutate(function (ss) {
        if (ss.wrong[gid]) { ss.wrong[gid].streak = 3; ss.wrong[gid].due = Date.now() + SR_INTERVALS[4] * 86400000; }
      });
      toast('好，30 天后再见');
      self.nextReview();
    };
  },

  nextReview: function () {
    var st = this.state.review;
    if (!st) return;
    st.queue.shift();
    st.done += 1;
    if (!st.queue.length) {
      this.renderReviewStep();
    } else {
      this.renderReviewStep();
    }
  },

  /* ---------- 统计 ---------- */
  renderStats: function (main) {
    var s = loadStore();
    var prog = s.progress || {};
    var w = s.wrong || {};
    var log = s.log || [];
    var banks = Banks.list;

    var totalQ = 0, totalDone = 0, totalCorr = 0;
    banks.forEach(function (b) {
      totalQ += b.questions.length;
      var p = prog[b.id];
      if (p) {
        totalDone += p.total;
        totalCorr += p.correct;
      }
    });
    var wrongN = Object.keys(w).length;
    var due = dueCount();

    var html =
      '<h2 class="sec">学习统计</h2><p class="sub">数据保存在本机浏览器，换设备需导出导入</p>' +
      '<div class="grid2">' +
      '<div class="stat"><small>题库总量</small><b>' + totalQ + '</b><small>' + banks.length + ' 个科目</small></div>' +
      '<div class="stat"><small>累计答题</small><b>' + totalDone + '</b><small>正确 ' + totalCorr + ' 次</small></div>' +
      '<div class="stat"><small>总正确率</small><b>' + (totalDone ? Math.round(totalCorr / totalDone * 100) : 0) + '%</b><small>基于本机记录</small></div>' +
      '<div class="stat"><small>错题 / 待复习</small><b>' + wrongN + '</b><small>' + due + ' 道今天该复习</small></div>' +
      '</div>';

    html += '<h2 class="sec" style="margin-top:24px">各科目</h2><div class="grid2">';
    banks.forEach(function (b) {
      var p = prog[b.id];
      var done = p ? p.total : 0;
      var acc = done ? Math.round(p.correct / done * 100) : 0;
      var uniq = p ? Object.keys(p.byId || {}).length : 0;
      html += '<div class="stat"><small>' + esc(b.icon) + ' ' + esc(b.name) + '</small><b>' + acc + '%</b><small>做过 ' + uniq + ' / ' + b.questions.length + ' 题</small></div>';
    });
    html += '</div>';

    html +=
      '<h2 class="sec" style="margin-top:24px">数据备份</h2>' +
      '<p class="sub">换手机/换电脑时，导出进度文件，在新设备上导入即可接着刷。</p>' +
      '<div class="row">' +
      '  <button class="btn gray sm" onclick="App.exportProgress()">导出进度 + 错题</button>' +
      '  <button class="btn gray sm" onclick="App.importProgress()">导入进度</button>' +
      '  <button class="btn gray sm" onclick="App.resetAll()" style="color:var(--bad)">清空全部记录</button>' +
      '</div>';

    if (log.length) {
      html += '<h2 class="sec" style="margin-top:24px">最近答题</h2><div id="loglist"></div>';
    }
    main.innerHTML = html;

    if (log.length) {
      var list = $('#loglist', main);
      log.slice(0, 50).forEach(function (e) {
        var bank = Banks.get(e.b);
        var card = document.createElement('div');
        card.className = 'review';
        card.style.padding = '11px 14px';
        card.innerHTML =
          '<div class="rt">' +
          '<span class="badge">' + esc(bank ? bank.name : e.b) + '</span>' +
          '<span class="badge ' + (e.ok ? 'ok' : 'bad') + '">' + (e.ok ? '答对' : '答错') + '</span>' +
          '<span class="sub" style="margin:0;font-size:12px">' + new Date(e.ts).toLocaleString('zh-CN') + '</span>' +
          '</div>' +
          '<div class="exp" style="font-size:13.5px">' + esc(e.stem) + '</div>';
        list.appendChild(card);
      });
    }
  },

  /* ---------- 帮助 ---------- */
  renderHelp: function (main) {
    main.innerHTML =
      '<h2 class="sec">怎么用</h2>' +
      '<div class="panel">' +
      '<p style="font-weight:700;margin-bottom:6px">1. 加题库</p>' +
      '<p class="sub" style="margin-bottom:14px">点首页「导入题库」选一个 JSON 文件。或者把题库文件放进 data/ 文件夹，在 data/registry.js 里登记文件名。</p>' +
      '<p style="font-weight:700;margin-bottom:6px">2. 题库格式</p>' +
      '<pre style="background:#f3f0ec;padding:12px;border-radius:10px;overflow:auto;font-size:12.5px;line-height:1.6">{\n  "name": "内科学",\n  "icon": "🫀",\n  "desc": "可省略",\n  "questions": [\n    {\n      "id": "1",\n      "stem": "题干",\n      "type": "single",\n      "options": ["A选项", "B选项", "C选项", "D选项"],\n      "answer": "B",\n      "explain": "解析",\n      "chapter": "呼吸系统",\n      "year": 2023\n    }\n  ]\n}</pre>' +
      '<p class="sub" style="margin-top:10px">type 支持：single 单选 / multiple 多选 / judge 判断 / fill 填空 / short 简答。多选 answer 写 ["A","C"]。判断题 options 可省略，answer 写 "正确" 或 "错误"。填空 answer 可写数组，表示多种可接受写法。</p>' +
      '<p style="font-weight:700;margin:14px 0 6px">3. 数据在哪</p>' +
      '<p class="sub">进度和错题存在浏览器本地（localStorage）。清除浏览器数据会丢，重要进度请到「统计」页导出备份。</p>' +
      '</div>';
  },

  /* ---------- 导入导出 ---------- */
  importBank: function () {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(reader.result);
          // 支持数组（多题库）或单题库
          var arr = Array.isArray(data) ? data : [data];
          var added = 0, qn = 0;
          var s = loadStore();
          s.imported = s.imported || [];
          arr.forEach(function (raw) {
            var bank = normalizeBank(raw);
            if (!bank.questions.length) return;
            bank.id = 'imp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
            bank.imported = true;
            s.imported.push({
              id: bank.id, name: bank.name, icon: bank.icon, desc: bank.desc,
              __imported: true,
              questions: raw.questions || raw.items || raw.list || []
            });
            added++; qn += bank.questions.length;
          });
          if (!added) throw new Error('文件里没有可识别的题目');
          s.imported = s.imported.slice(0, 20);
          if (!saveStore(s)) return;
          App.reload();
          toast('已导入 ' + added + ' 个题库，共 ' + qn + ' 题');
        } catch (e) {
          alert('导入失败：' + e.message);
        }
      };
      reader.readAsText(f, 'utf-8');
    };
    inp.click();
  },

  exportBank: function (bankId) {
    var b = Banks.get(bankId);
    if (!b) return;
    var data = {
      name: b.name, icon: b.icon, desc: b.desc,
      questions: b.questions.map(function (q) {
        return {
          id: q.id, stem: q.stem, type: q.type, options: q.options,
          answer: q.answer, explain: q.explain, chapter: q.chapter, year: q.year
        };
      })
    };
    downloadJSON(data, b.name + '_题库.json');
  },

  deleteBank: function (bankId) {
    if (!confirm('删除这个导入的题库？题目和记录都会一起清掉。')) return;
    mutate(function (s) {
      s.imported = (s.imported || []).filter(function (b) { return b.id !== bankId; });
      if (s.progress) delete s.progress[bankId];
      var w = s.wrong || {};
      Object.keys(w).forEach(function (k) { if (w[k] && w[k].b === bankId) delete w[k]; });
    });
    this.reload();
    toast('已删除');
  },

  resetSubject: function (bankId) {
    if (!confirm('清空这个科目的做题进度和错题记录？（题目本身不受影响）')) return;
    mutate(function (s) {
      if (s.progress) delete s.progress[bankId];
      if (s.seq) delete s.seq[bankId];
      var w = s.wrong || {};
      Object.keys(w).forEach(function (k) { if (w[k] && w[k].b === bankId) delete w[k]; });
    });
    toast('已清空');
    this.go('subject', bankId);
  },

  exportProgress: function () {
    var s = loadStore();
    downloadJSON({
      _type: 'shuatitai_progress',
      exportedAt: new Date().toISOString(),
      wrong: s.wrong || {},
      progress: s.progress || {},
      seq: s.seq || {},
      log: s.log || []
    }, '刷题进度_' + new Date().toISOString().slice(0, 10) + '.json');
  },

  importProgress: function () {
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(reader.result);
          if (!data || !data.progress) throw new Error('不是进度文件');
          mutate(function (s) {
            s.wrong = Object.assign({}, s.wrong || {}, data.wrong || {});
            s.progress = Object.assign({}, s.progress || {}, data.progress || {});
            s.seq = Object.assign({}, s.seq || {}, data.seq || {});
            if (data.log) s.log = (s.log || []).concat(data.log).slice(0, 200);
          });
          App.go('stats');
          toast('进度已合并导入');
        } catch (e) { alert('导入失败：' + e.message); }
      };
      reader.readAsText(f, 'utf-8');
    };
    inp.click();
  },

  resetAll: function () {
    if (!confirm('清空全部做题记录、错题和导入的题库？这个操作不能撤销。')) return;
    if (!confirm('再确认一次：真的要清空吗？')) return;
    localStorage.removeItem(LS_KEY);
    this.reload();
    toast('已清空');
  }
};

function downloadJSON(obj, filename) {
  var text = JSON.stringify(obj, null, 1);
  var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(a.href); }, 500);
}

/* ============================================================
 * 启动
 * ============================================================ */
(function boot() {
  var files = window.QBANKS_FILES || [];
  var loaded = 0;
  if (!files.length) { App.reload(); return; }
  files.forEach(function (f) {
    var sc = document.createElement('script');
    sc.src = 'data/' + f;
    sc.onload = sc.onerror = function () {
      loaded++;
      if (loaded >= files.length) App.reload();
    };
    document.head.appendChild(sc);
  });
  // 兜底：5 秒后强制启动
  setTimeout(function () { if (!App.state.banks.length) App.reload(); }, 5000);
})();
