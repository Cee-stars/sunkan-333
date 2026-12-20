/*!
 * 瞬間英作文 — 動作すべて（描画・隠す/表示・検索・取り込み・保存）
 * 素の ES2019 ブラウザ JavaScript。モジュール・外部ライブラリ・ビルド不要。
 * DOM の定義は index.html、取り決めは CONTRACT.md を参照（どちらも変更しない）。
 */
(function () {
  'use strict';

  /* ============================================================
   * 1. 定数
   * ========================================================== */

  var LS_SETTINGS = 'sunkan:settings';
  var LS_DECKS = 'sunkan:decks';
  var LS_STARS = 'sunkan:stars';
  var LS_ADDED = 'sunkan:added';   // アプリ内で 1 文ずつ足した分（デッキ id ごと）
  // 収録・取り込みの文への上書き。元データ（data.js / sunkan:decks）は書き換えず、
  // 表を組み立てるときに当てる。sunkan:added が「後ろへ足す」のと同じ考え方。
  var LS_EDITS = 'sunkan:edits';
  // 「どれくらい言えるか」。40 / 80 / 100 の 3 段階（未設定は 0）。
  // 文ごとに持ち、同期にも載せる（★と同じ扱い）。
  var LS_LEVELS = 'sunkan:levels';

  // 復習の予定（忘却曲線）。文ごとに FSRS-5 の状態を持つ。計算は srs.js に任せる。
  // 「どれくらい言えるか」を選んだときだけ動く（選ぶ操作をそのまま自己採点として使う）。
  var LS_DRILL_SRS = 'sunkan:drill:srs';

  // つまずいた所。文ごとに「言えなかった語」を持つ。
  // 文の正誤ではなく**どこで詰まったか**を残すためのもので、
  // 溜まると「どの語でいつも詰まるか」が数えられる。
  var LS_GAPS = 'sunkan:gaps';

  /** 選べる段階。0 は「まだ付けていない」 */
  var LEVELS = [0, 40, 80, 100];

  /** 「どれくらい言えるか」を FSRS の 4 段階に読み替える表。
   *  覚えた記録のために新しいボタンを足さない。いま選んでいるものが
   *  そのまま自己採点になっているので、それを使う。
   *  1=もう一度 2=むずかしい 3=できた 4=かんたん */
  var LEVEL_GRADES = { 0: 1, 40: 2, 80: 3, 100: 4 };

  /** 絞り込みの選択肢。value は settings.levelFilter に入る */
  var LEVEL_FILTERS = ['all', 'due', 'lt80', 'lt100', 'l0', 'l40', 'l80', 'l100'];

  /** 付けた段階を 90 日より古い「外した記録」まで持ち続けない */
  var LEVEL_ZERO_MAX_AGE = 90 * 24 * 60 * 60 * 1000;

  var MASK_STYLES = ['blur', 'block', 'hidden'];
  var DIRECTIONS = ['ja-en', 'en-ja'];
  var FONT_LABELS = ['最小', '小', '標準', '大', '最大'];

  // 配信のたびに上げる。設定ダイアログに出して、
  // 「更新が届いているのか」を推測せず確認できるようにするためのもの。
  var APP_VERSION = 'build 82 (2026-12-20)';

  var SEARCH_DEBOUNCE = 120;   // 検索のデバウンス（ミリ秒）
  var PREVIEW_DEBOUNCE = 150;  // 取り込みプレビューのデバウンス（ミリ秒）
  var FLASH_MS = 4000;         // 知らせを status に出しておく時間（ミリ秒）

  var DEFAULT_SETTINGS = {
    maskStyle: 'blur',
    fontSize: 2,
    autoHide: false,
    direction: 'ja-en',
    starredOnly: false,
    autoSpeak: false,
    aiVoice: false,     // AI の音声を使うか（置き場が要る。リスニングと共通）
    levelFilter: 'all',
    deckId: ''
  };

  /* ============================================================
   * 2. 小さなユーティリティ
   * ========================================================== */

  var docEl = document.documentElement;

  function $(id) { return document.getElementById(id); }

  /** 文字列として安全に取り出す（null/undefined/数値もOK） */
  function str(v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'string' ? v : String(v);
  }

  /** 前後の空白と BOM を落とす */
  function trim(v) {
    return str(v).replace(/^[\uFEFF\s]+|\s+$/g, '');
  }

  function isBool(v) { return v === true || v === false; }

  function clampInt(v, min, max, fallback) {
    var n = parseInt(v, 10);
    if (isNaN(n)) return fallback;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function inList(v, list, fallback) {
    return list.indexOf(v) >= 0 ? v : fallback;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /** キーが 1 つでもあるか（空になった上書き表を捨てる判定に使う） */
  function hasKeys(obj) {
    for (var k in obj) {
      if (hasOwn(obj, k)) return true;
    }
    return false;
  }

  /** 安定した短いハッシュ（項目 id の生成に使う） */
  function hashString(s) {
    var h = 5381, i;
    for (i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    }
    return (h >>> 0).toString(36);
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, wait);
    };
  }

  /** 入力中かどうか（キーボードショートカットを無効にする判定） */
  function isTypingTarget(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    var tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'option';
  }

  function anyDialogOpen() {
    return !!document.querySelector('dialog[open]');
  }

  /* ============================================================
   * 3. localStorage（Safari のプライベートモードは例外を投げる）
   * ========================================================== */

  function lsGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  // 保存が届かなかったときの言い分。空き容量切れ・プライベートモード・
  // 保存を禁じた設定など、理由はいろいろだが、利用者にとっては同じ
  //「足したはずのものが読み込み直すと消える」なので、まとめて知らせる。
  var STORAGE_MSG = 'この端末に保存できませんでした（空き容量が足りないか、保存が禁じられています）。'
    + '読み込み直すと元に戻ります。';
  var storageNoticeTimer = null;

  /** 保存できなかったことを、いま見えている所に出す（黙って落とさない）。
      成功のしらせを上書きできるよう、同じ処理が済んだあとに回す。
      1 つの操作で複数のキーを書くことがあるので、同じ回のぶんは 1 度にまとめる。 */
  function flagStorageProblem() {
    if (storageNoticeTimer) return;
    storageNoticeTimer = window.setTimeout(function () {
      storageNoticeTimer = null;
      showStorageProblem();
    }, 0);
  }

  /** ダイアログが開いていると status バーは見えない。開いている所へ出す */
  function showStorageProblem() {
    if (elAddDialog && elAddDialog.open) { setAddStatus(STORAGE_MSG, true); return; }
    if (elEditDialog && elEditDialog.open) { setEditStatus(STORAGE_MSG, true); return; }
    if (elDataDialog && elDataDialog.open && elImportPreview) {
      elImportPreview.textContent = STORAGE_MSG;
      return;
    }
    flashStatus(STORAGE_MSG);
  }

  function lsSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (e) {
      // 保存できなくてもアプリは動き続けるが、黙って続けると
      //「追加したのに読み込み直したら消えていた」になる
      flagStorageProblem();
      return false;
    }
  }

  function readJSON(key) {
    var raw = lsGet(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function writeJSON(key, value) {
    var text;
    try {
      text = JSON.stringify(value);
    } catch (e) {
      return false;
    }
    return lsSet(key, text);
  }

  /* ============================================================
   * 4. 保存データの検証（localStorage の中身は信用しない）
   * ========================================================== */

  function sanitizeSettings(raw) {
    var s = {
      maskStyle: DEFAULT_SETTINGS.maskStyle,
      fontSize: DEFAULT_SETTINGS.fontSize,
      autoHide: DEFAULT_SETTINGS.autoHide,
      direction: DEFAULT_SETTINGS.direction,
      starredOnly: DEFAULT_SETTINGS.starredOnly,
      autoSpeak: DEFAULT_SETTINGS.autoSpeak,
      aiVoice: DEFAULT_SETTINGS.aiVoice,
      levelFilter: DEFAULT_SETTINGS.levelFilter,
      deckId: DEFAULT_SETTINGS.deckId
    };
    if (!raw || typeof raw !== 'object') return s;
    s.maskStyle = inList(str(raw.maskStyle), MASK_STYLES, s.maskStyle);
    s.fontSize = clampInt(raw.fontSize, 0, 4, s.fontSize);
    s.direction = inList(str(raw.direction), DIRECTIONS, s.direction);
    if (isBool(raw.autoHide)) s.autoHide = raw.autoHide;
    if (isBool(raw.starredOnly)) s.starredOnly = raw.starredOnly;
    if (isBool(raw.autoSpeak)) s.autoSpeak = raw.autoSpeak;
    if (isBool(raw.aiVoice)) s.aiVoice = raw.aiVoice;
    s.levelFilter = inList(str(raw.levelFilter), LEVEL_FILTERS, s.levelFilter);
    if (typeof raw.deckId === 'string') s.deckId = raw.deckId;
    return s;
  }

  /** デッキ 1 件を検証。だめなら null */
  function sanitizeDeck(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = trim(raw.id);
    var name = trim(raw.name);
    if (!id) return null;
    if (!name) name = id;
    var items = [];
    var srcItems = Array.isArray(raw.items) ? raw.items : [];
    for (var i = 0; i < srcItems.length; i++) {
      var it = srcItems[i];
      if (!it || typeof it !== 'object') continue;
      var ja = trim(it.ja);
      var en = trim(it.en);
      if (!ja || !en) continue;
      items.push({ ja: ja, en: en, note: trim(it.note), id: typeof it.id === 'string' ? it.id : '' });
    }
    return {
      id: id,
      name: name,
      description: trim(raw.description),
      items: items
    };
  }

  function sanitizeDeckList(raw) {
    var out = [];
    var seen = {};
    if (!Array.isArray(raw)) return out;
    for (var i = 0; i < raw.length; i++) {
      var d = sanitizeDeck(raw[i]);
      if (!d) continue;
      if (seen[d.id]) continue; // id 重複は先勝ち
      seen[d.id] = true;
      out.push(d);
    }
    return out;
  }

  /** { deckId: [itemId, ...] } の形に整える */
  /**
   * { deckId: { itemId: { v, at } } }。v は 40 / 80 / 100、外したものは 0。
   * 0 を時刻つきで残すのは、同期で「外した」を伝えるため（★の消した記録と同じ考え）。
   * 古い 0 は捨てる。残しても誰の役にも立たない。
   */
  function sanitizeLevels(raw) {
    var out = {}, cutoff = Date.now() - LEVEL_ZERO_MAX_AGE;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var deckId in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, deckId)) continue;
      var per = raw[deckId];
      if (!per || typeof per !== 'object' || Array.isArray(per)) continue;
      var keep = {}, any = false;
      for (var itemId in per) {
        if (!Object.prototype.hasOwnProperty.call(per, itemId)) continue;
        var rec = per[itemId];
        if (!rec || typeof rec !== 'object') continue;
        var v = Number(rec.v);
        if (LEVELS.indexOf(v) < 0) continue;
        var at = Number(rec.at) || 0;
        if (!v && at < cutoff) continue;
        keep[itemId] = { v: v, at: at };
        any = true;
      }
      if (any) out[deckId] = keep;
    }
    return out;
  }

  function sanitizeStars(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var key in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      var arr = raw[key];
      if (!Array.isArray(arr)) continue;
      var ids = [];
      for (var i = 0; i < arr.length; i++) {
        if (typeof arr[i] === 'string' && arr[i]) ids.push(arr[i]);
      }
      out[key] = ids;
    }
    return out;
  }

  /** { deckId: [{ja,en,note}, ...] } の形に整える。壊れた項目は落とす */
  function sanitizeAdded(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var key in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      var arr = raw[key];
      if (!Array.isArray(arr)) continue;
      var items = [];
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i];
        if (!it || typeof it !== 'object') continue;
        var ja = trim(it.ja), en = trim(it.en);
        if (!ja || !en) continue;
        items.push({ ja: ja, en: en, note: trim(it.note) });
      }
      if (items.length) out[key] = items;
    }
    return out;
  }

  /** { deckId: { itemId: {ja,en,note} } } の形に整える。壊れた項目は落とす */
  function sanitizeEdits(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var key in raw) {
      if (!hasOwn(raw, key)) continue;
      var table = raw[key];
      if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
      var kept = {};
      for (var itemId in table) {
        if (!hasOwn(table, itemId)) continue;
        var it = table[itemId];
        if (!it || typeof it !== 'object') continue;
        var ja = trim(it.ja), en = trim(it.en);
        // 片方だけの上書きは出題できない。元の文をそのまま見せるほうが安全
        if (!ja || !en) continue;
        kept[itemId] = { ja: ja, en: en, note: trim(it.note) };
      }
      if (hasKeys(kept)) out[key] = kept;
    }
    return out;
  }

  /* ============================================================
   * 5. 取り込みパーサ（TSV / CSV）
   *    ここは DOM に依存しない純粋関数（テストしやすいように分離）
   * ========================================================== */
  /* --- parse:begin --- */

  /**
   * 区切り文字の自動判定。
   * 引用符の外側だけを見て「タブを含む行」「カンマを含む行」を数え、
   * タブが過半数の行にあればタブ、なければカンマ。
   */
  function detectDelimiter(text) {
    var inQuotes = false;
    var lineHasTab = false, lineHasComma = false, lineHasContent = false;
    var lines = 0, tabLines = 0, commaLines = 0;
    var i, c;

    function endLine() {
      if (!lineHasContent) return;
      lines++;
      if (lineHasTab) tabLines++;
      if (lineHasComma) commaLines++;
    }

    for (i = 0; i < text.length; i++) {
      c = text.charAt(i);
      if (inQuotes) {
        if (c === '"') {
          if (text.charAt(i + 1) === '"') { i++; } else { inQuotes = false; }
        }
        continue; // 引用符の中の改行・区切り文字は数えない
      }
      if (c === '"') { inQuotes = true; lineHasContent = true; continue; }
      if (c === '\t') { lineHasTab = true; lineHasContent = true; continue; }
      if (c === ',') { lineHasComma = true; lineHasContent = true; continue; }
      if (c === '\r' || c === '\n') {
        if (c === '\r' && text.charAt(i + 1) === '\n') i++;
        endLine();
        lineHasTab = false; lineHasComma = false; lineHasContent = false;
        continue;
      }
      if (c !== ' ' && c !== '\uFEFF') lineHasContent = true;
    }
    endLine();

    if (lines === 0) return '\t';
    if (tabLines > 0 && tabLines * 2 >= lines) return '\t';
    if (commaLines > 0) return ',';
    return '\t';
  }

  /**
   * RFC 4180 風のパーサ。CRLF / CR / LF、"" によるエスケープ、
   * 引用符内の改行とカンマに対応する。
   */
  function parseDelimited(text, delim) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    var n = text.length;
    var c;

    while (i < n) {
      c = text.charAt(i);

      if (inQuotes) {
        if (c === '"') {
          if (text.charAt(i + 1) === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += c; i++; continue;
      }

      if (c === '"' && field === '') { inQuotes = true; i++; continue; }

      if (c === delim) { row.push(field); field = ''; i++; continue; }

      if (c === '\r' || c === '\n') {
        if (c === '\r' && text.charAt(i + 1) === '\n') i++;
        row.push(field); rows.push(row);
        row = []; field = ''; i++;
        continue;
      }

      field += c; i++;
    }

    row.push(field);
    rows.push(row);
    return rows;
  }

  /** 見出し行っぽいか（日本語/英語 などの語が並んでいる） */
  function looksLikeHeader(cells) {
    if (!cells || cells.length < 2) return false;
    var reJa = /^(日本語|和文|和訳|japanese|ja|jp|jpn)$/i;
    var reEn = /^(英語|英文|english|en|eng)$/i;
    var a = trim(cells[0]).toLowerCase();
    var b = trim(cells[1]).toLowerCase();
    return reJa.test(a) || reEn.test(b) || reEn.test(a) || reJa.test(b);
  }

  /**
   * 貼り付けテキストを { items, rowCount, delimiter, skipped, headerDropped } に変換。
   * 2 列目までが必須、3 列目があれば note。
   */
  function parseImportText(text) {
    var result = {
      items: [],
      delimiter: '\t',
      skipped: 0,
      headerDropped: false,
      format: 'table',     // 'table' \u2026 \u5217\u3067\u4E26\u3079\u305F\u8868 / 'block' \u2026 \u300CJA: \u301C\u300D\u306E\u66F8\u304D\u65B9
      deckName: '',        // \u4E2D\u8EAB\u306B\u300C# \u30BB\u30C3\u30C8: \u301C\u300D\u304C\u3042\u308C\u3070
      fromExample: 0       // \u5358\u8A9E\u30AB\u30FC\u30C9\u306E\u5F62\u304B\u3089\u3001\u4F8B\u6587\u3092\u51FA\u984C\u306B\u56DE\u3057\u305F\u3076\u3093
    };
    var src = str(text).replace(/^\uFEFF/, '');
    if (!trim(src)) return result;

    // \u300CJA: \u301C\u300D\u306E\u66F8\u304D\u65B9\uFF08PDF\u30FBAI \u304B\u3089\u6765\u305F\u3076\u3093\uFF09\u306F import.js \u306B\u89E3\u304B\u305B\u308B\u3002
    // **\u8868\u306F\u3053\u3061\u3089\u3067\u89E3\u304F\u3002** \u3042\u3061\u3089\u306E\u8868\u306F 1 \u5217\u76EE\u304C\u82F1\u8A9E\u3067\u3001\u3053\u3061\u3089\u3068\u306F\u4E26\u3073\u304C\u9006\u306A\u306E\u3067
    // \u4EFB\u305B\u308B\u3068\u65E5\u672C\u8A9E\u3068\u82F1\u8A9E\u304C\u5165\u308C\u66FF\u308F\u308B\u3002\u5206\u304B\u308C\u76EE\u306F looksBlock \u3060\u3051\u3002
    var imp = window.SUNKAN_IMPORT;
    if (imp && typeof imp.looksBlock === 'function' && imp.looksBlock(src)) {
      var parsed = imp.parseBlocks(src);
      var pairs = imp.toDrillPairs(parsed.items);
      result.format = 'block';
      result.deckName = trim(parsed.deckName);
      result.items = pairs.items;
      result.fromExample = pairs.fromExample;
      result.skipped = Math.max(0, parsed.items.length - pairs.items.length);
      return result;
    }

    var delim = detectDelimiter(src);
    result.delimiter = delim;

    var rows = parseDelimited(src, delim);
    var cleaned = [];
    var i, j, cells, row;

    for (i = 0; i < rows.length; i++) {
      row = rows[i];
      cells = [];
      var nonEmpty = 0;
      for (j = 0; j < row.length; j++) {
        var cell = trim(row[j]);
        cells.push(cell);
        if (cell) nonEmpty++;
      }
      if (nonEmpty === 0) continue;      // 空行はスキップ
      cells._nonEmpty = nonEmpty;
      cleaned.push(cells);
    }

    if (cleaned.length && looksLikeHeader(cleaned[0])) {
      cleaned.shift();
      result.headerDropped = true;
    }

    for (i = 0; i < cleaned.length; i++) {
      cells = cleaned[i];
      // 有効なセルが 2 つ未満、または 1・2 列目が欠けている行は捨てる
      if (cells._nonEmpty < 2 || !cells[0] || !cells[1]) {
        result.skipped++;
        continue;
      }
      result.items.push({
        ja: cells[0],
        en: cells[1],
        note: cells.length > 2 ? cells[2] : ''
      });
    }

    return result;
  }

  /** {ja,en,note} の配列を TSV 文字列に（タブ・改行はスペースに潰す） */
  function itemsToTSV(items) {
    var lines = [];
    items = items || [];
    var hasNote = false;
    var i;
    for (i = 0; i < items.length; i++) {
      if (trim(items[i].note)) { hasNote = true; break; }
    }
    function flat(v) {
      return str(v).replace(/[\t\r\n]+/g, ' ');
    }
    for (i = 0; i < items.length; i++) {
      var cols = [flat(items[i].ja), flat(items[i].en)];
      if (hasNote) cols.push(flat(items[i].note));
      lines.push(cols.join('\t'));
    }
    return lines.join('\n');
  }

  /* --- parse:end --- */

  /* ============================================================
   * 6. アプリ状態
   * ========================================================== */

  var state = {
    builtinDecks: [],
    userDecks: [],
    deck: null,
    records: [],      // 元の並び（{ id, ja, en, note, jaLower, enLower, el, numEl, mainEl, starEl }）
    order: [],        // 表示順（records の参照の配列）
    byId: {},
    shuffled: false,
    query: '',
    stars: {},        // { deckId: [itemId...] }
    levels: {},       // { deckId: { itemId: { v: 40|80|100, at } } } どれくらい言えるか
    drillSrs: {},     // { deckId: { itemId: srs の状態 } } 次にいつ出すか
    gaps: {},         // { deckId: { itemId: { w: [語...], at } } } 言えなかった所
    added: {},        // { deckId: [{ja,en,note}...] } アプリ内で足した文
    edits: {},        // { deckId: { itemId: {ja,en,note} } } 収録の文への上書き
    settings: sanitizeSettings(readJSON(LS_SETTINGS)),
    currentId: null,
    lastRevealed: null,
    visibleCount: 0,
    speechOK: false,
    speakingId: null,   // いま読み上げている行の id（行を閉じたら止めるため）
    makingAudio: {},    // いま置き場に作らせている鍵。同じ文を二重に頼まない
    prefetchingAudio: false,   // 先読みの最中か
    flashTimer: null,   // status に出した知らせを消すタイマー
    lastFocus: null
  };

  /* ============================================================
   * 7. 設定の適用と保存
   * ========================================================== */

  /** <html> に設定を反映（ちらつき防止のため最初に一度呼ぶ） */
  function applySettingsToRoot() {
    docEl.setAttribute('data-mask', state.settings.maskStyle);
    docEl.setAttribute('data-font', String(state.settings.fontSize));
    docEl.setAttribute('data-direction', state.settings.direction);
  }

  function saveSettings() {
    return writeJSON(LS_SETTINGS, state.settings);
  }

  applySettingsToRoot(); // ← DOM 参照より前に実行

  /* ============================================================
   * 8. DOM 参照
   * ========================================================== */

  var elRows = $('rows');
  var elRowTemplate = $('row-template');
  var elEmptyState = $('empty-state');
  var elStatusBar = $('status-bar');
  var elDeckSelect = $('deck-select');
  var elLevelFilter = $('level-filter');
  var elSearch = $('search');
  var elSearchClear = $('btn-search-clear');
  var elToggleAll = $('btn-toggle-all');
  var elToggleAllLabel = $('btn-toggle-all-label');
  var elShuffle = $('btn-shuffle');
  var elBtnData = $('btn-data');
  var elBtnDrillImport = $('btn-drill-import');
  var elImportTarget = $('import-target');
  var elImportNameField = $('import-name-field');
  var elBtnSettings = $('btn-settings');

  var elBtnAdd = $('btn-add');
  var elBtnAddRow = $('btn-add-row');
  var elAddDialog = $('add-dialog');
  var elAddDeckName = $('add-deck-name');
  var elAddJa = $('add-ja');
  var elAddEn = $('add-en');
  var elAddNote = $('add-note');
  var elAddStatus = $('add-status');
  var elAddSave = $('btn-add-save');
  var elAddClose = $('btn-add-close');
  var elAddedList = $('added-list');
  var elNewDeckName = $('new-deck-name');
  var elNewDeck = $('btn-new-deck');

  var elGapDialog = $('gap-dialog');
  var elGapJa = $('gap-ja');
  var elGapWords = $('gap-words');
  var elGapStatus = $('gap-status');
  var elGapClose = $('btn-gap-close');
  var elGapClear = $('btn-gap-clear');
  var elGapsDialog = $('gaps-dialog');
  var elGapsDesc = $('gaps-desc');
  var elGapsList = $('gaps-list');
  var elGapsClose = $('btn-gaps-close');
  var elGapsOpen = $('btn-gaps');

  var elEditDialog = $('edit-dialog');
  var elEditJa = $('edit-ja');
  var elEditEn = $('edit-en');
  var elEditNote = $('edit-note');
  var elEditOrigin = $('edit-origin');
  var elEditStatus = $('edit-status');
  var elEditSave = $('btn-edit-save');
  var elEditRevert = $('btn-edit-revert');
  var elEditClose = $('btn-edit-close');

  var elDataDialog = $('data-dialog');
  var elImportName = $('import-name');
  var elImportText = $('import-text');
  var elImportPreview = $('import-preview');
  var elImportCancel = $('btn-import-cancel');
  var elImportSave = $('btn-import-save');
  var elDeckManageList = $('deck-manage-list');
  var elExport = $('btn-export');

  var elSettingsDialog = $('settings-dialog');
  var elSettingsClose = $('btn-settings-close');
  var elOptAutoHide = $('opt-auto-hide');
  var elOptHideJa = $('opt-hide-ja');
  var elOptStarredOnly = $('opt-starred-only');
  var elOptAutoSpeak = $('opt-auto-speak');
  var elOptAiVoice = $('opt-ai-voice');
  var elOptAutoSpeakNote = $('opt-auto-speak-note');
  var elAppVersion = $('app-version');
  var elForceUpdate = $('btn-force-update');
  var elMenuOpen = $('btn-menu');
  var elMenuDialog = $('menu-dialog');
  var elMenuClose = $('btn-menu-close');
  var elMenuSync = $('btn-menu-sync');
  var elMenuSyncHint = $('menu-sync-hint');
  var elBackupOut = $('btn-backup-out');
  var elBackupIn = $('btn-backup-in');
  var elBackupFile = $('backup-file');
  var elCsvOut = $('btn-csv-out');
  var elCsvHint = $('csv-hint');
  var elBackupOutHint = $('backup-out-hint');
  var elDataStatus = $('data-status');
  var elVoiceOpen = $('btn-voice');
  var elVoiceNow = $('voice-now');
  var elVoiceDialog = $('voice-dialog');
  var elVoiceSelect = $('voice-select');
  var elVoiceStatus = $('voice-status');
  var elVoiceTest = $('btn-voice-test');
  var elVoiceClose = $('btn-voice-close');
  var elForceUpdateStatus = $('force-update-status');
  var elOptFontSize = $('opt-font-size');
  var elOptFontOut = $('opt-font-size-out');

  /* ============================================================
   * 9. デッキの読み込み
   * ========================================================== */

  function loadBuiltinDecks() {
    var raw = window.SUNKAN_DECKS;
    // data.js が無い / 空 / 形が違う場合もそのまま動かす
    return sanitizeDeckList(Array.isArray(raw) ? raw : []);
  }

  function loadUserDecks() {
    return sanitizeDeckList(readJSON(LS_DECKS));
  }

  function saveUserDecks() {
    return writeJSON(LS_DECKS, state.userDecks);
  }

  function allDecks() {
    return state.builtinDecks.concat(state.userDecks);
  }

  function findDeck(id) {
    var list = allDecks();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  /** 自分で作った（取り込んだ）セットか。収録セットなら false */
  function isUserDeck(id) {
    for (var i = 0; i < state.userDecks.length; i++) {
      if (state.userDecks[i].id === id) return true;
    }
    return false;
  }

  function makeUserDeckId() {
    var base = 'user-' + Date.now().toString(36);
    var id = base;
    var n = 1;
    while (findDeck(id)) { n++; id = base + '-' + n; }
    return id;
  }

  /** <select> にデッキを並べる（収録セット / 自作セット） */
  function renderDeckSelect() {
    if (!elDeckSelect) return;
    while (elDeckSelect.firstChild) elDeckSelect.removeChild(elDeckSelect.firstChild);

    function addGroup(label, decks) {
      if (!decks.length) return;
      var group = document.createElement('optgroup');
      group.label = label;
      for (var i = 0; i < decks.length; i++) {
        var opt = document.createElement('option');
        opt.value = decks[i].id;
        opt.textContent = decks[i].name; // textContent で XSS を避ける
        group.appendChild(opt);
      }
      elDeckSelect.appendChild(group);
    }

    addGroup('収録セット', state.builtinDecks);
    addGroup('自作セット', state.userDecks);

    if (!allDecks().length) {
      var opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'セットがありません';
      elDeckSelect.appendChild(opt);
      elDeckSelect.disabled = true;
    } else {
      elDeckSelect.disabled = false;
      if (state.deck) elDeckSelect.value = state.deck.id;
    }
  }

  /* ============================================================
   * 10. 「もう一度」の保存
   *
   * 画面では ↻「もう一度」。間違えた文に付けて、言えるようになったら外す。
   * 中では star / stars のまま（保存の鍵も同期の記録も `star:` で動いているので、
   * 名前を変えると今まで付けたぶんが消える）。
   * ========================================================== */

  /* --- アプリ内で足した文 ------------------------------------- */

  function loadAdded() {
    state.added = sanitizeAdded(readJSON(LS_ADDED));
  }

  function saveAdded() {
    return writeJSON(LS_ADDED, state.added);
  }

  function addedFor(deckId) {
    if (!deckId) return [];
    return state.added[deckId] || [];
  }

  /* 同期に「消した」「足し直した」を伝える。sync.js が読み込まれていなければ何もしない。
     ここを通しておかないと、消したものが同期でまた戻ってくる。 */
  function noteDelete(key) {
    var s = window.SUNKAN_SYNC;
    if (s && typeof s.recordDelete === 'function') s.recordDelete(key);
  }
  function noteAdd(key) {
    var s = window.SUNKAN_SYNC;
    if (s && typeof s.clearDelete === 'function') s.clearDelete(key);
  }
  function addedSyncKey(deckId, ja, en) {
    var s = window.SUNKAN_SYNC;
    return (s && typeof s.addedKey === 'function') ? s.addedKey(deckId, ja, en) : '';
  }
  function editSyncKey(deckId, itemId) {
    var s = window.SUNKAN_SYNC;
    return (s && typeof s.editKey === 'function') ? s.editKey(deckId, itemId) : '';
  }

  /** 1 文足す。同じ内容が既にあれば false を返す */
  function addSentence(deckId, ja, en, note) {
    if (!deckId || !ja || !en) return false;
    var list = state.added[deckId] || (state.added[deckId] = []);
    for (var i = 0; i < list.length; i++) {
      if (list[i].ja === ja && list[i].en === en) return false;
    }
    list.push({ ja: ja, en: en, note: note || '' });
    saveAdded();
    noteAdd(addedSyncKey(deckId, ja, en));   // 前に消していても、足し直したなら生かす
    return true;
  }

  /** 足した文を 1 件消す（deck の元データには触らない） */
  function removeAddedSentence(deckId, ja, en) {
    var list = state.added[deckId];
    if (!list) return false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].ja === ja && list[i].en === en) {
        list.splice(i, 1);
        if (!list.length) delete state.added[deckId];
        saveAdded();
        noteDelete(addedSyncKey(deckId, ja, en));
        return true;
      }
    }
    return false;
  }

  /**
   * 足した文の中身を書き換える。
   * この 1 文の同一性は (ja, en) で決まっている（★の id も同期の記録もそこから作る）ので、
   * 本文を直すと鍵ごと変わる。古い鍵を消したことにして、新しい鍵を生かし直す。
   */
  function updateAddedSentence(deckId, oldJa, oldEn, ja, en, note) {
    var list = state.added[deckId];
    if (!list) return false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].ja !== oldJa || list[i].en !== oldEn) continue;
      list[i] = { ja: ja, en: en, note: note || '' };
      saveAdded();
      if (oldJa !== ja || oldEn !== en) {
        noteDelete(addedSyncKey(deckId, oldJa, oldEn));  // 古い文が同期で戻ってこないように
        noteAdd(addedSyncKey(deckId, ja, en));
      }
      return true;
    }
    return false;
  }

  /* --- 収録・取り込みの文への上書き ---------------------------- */

  function loadEdits() {
    state.edits = sanitizeEdits(readJSON(LS_EDITS));
  }

  function saveEdits() {
    return writeJSON(LS_EDITS, state.edits);
  }

  function editsFor(deckId) {
    if (!deckId) return {};
    return state.edits[deckId] || {};
  }

  /** 1 文ぶんの上書きを覚える。元データ（data.js / 取り込んだ表）には触らない */
  function setEdit(deckId, itemId, ja, en, note) {
    if (!deckId || !itemId) return false;
    var table = state.edits[deckId] || (state.edits[deckId] = {});
    table[itemId] = { ja: ja, en: en, note: note || '' };
    saveEdits();
    noteAdd(editSyncKey(deckId, itemId));   // 前に元へ戻していても、直したならこちらを生かす
    return true;
  }

  /** 上書きを捨てて収録の文へ戻す。取り消しなので、記録に残さないと同期で復活する */
  function clearEdit(deckId, itemId) {
    var table = state.edits[deckId];
    if (!table || !table[itemId]) return false;
    delete table[itemId];
    if (!hasKeys(table)) delete state.edits[deckId];
    saveEdits();
    noteDelete(editSyncKey(deckId, itemId));
    return true;
  }

  function loadStars() {
    state.stars = sanitizeStars(readJSON(LS_STARS));
  }

  function loadLevels() {
    state.levels = sanitizeLevels(readJSON(LS_LEVELS));
  }

  function saveLevels() {
    return writeJSON(LS_LEVELS, state.levels);
  }

  /** この文の段階。付けていなければ 0 */
  function levelOf(deckId, itemId) {
    var per = state.levels[deckId];
    var rec = per && per[itemId];
    return (rec && Number(rec.v)) || 0;
  }

  /** 段階を付け替える。0 は「外す」。時刻を添えて、同期で新しいほうを勝たせる */
  function setLevel(deckId, itemId, v) {
    if (!deckId || !itemId) return;
    if (LEVELS.indexOf(v) < 0) v = 0;
    var per = state.levels[deckId] || (state.levels[deckId] = {});
    per[itemId] = { v: v, at: Date.now() };
    saveLevels();
  }

  /* ---- 復習の予定（忘却曲線）----------------------------------
   * 中身の形と計算は srs.js が正。ここは保存と問い合わせだけを持つ。
   * 「どれくらい言えるか」と同じ { deckId: { itemId: ... } } の形にしてあるので、
   * セットを消すときも、文を直して id が変わったときも、★・段階とまったく同じ手順で済む。
   */

  function sanitizeDrillSrs(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    // srs.js は index.html では app.js より後に読み込まれる（init は DOMContentLoaded
    // なので間に合っているが、万一読めていなくても**記録は捨てない**）。
    // 均せないときは中身をそのまま持つ。ここで {} を返すと、次の保存で
    // ユーザーの予定がまるごと消える。
    var srs = window.SUNKAN_SRS;
    for (var deckId in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, deckId)) continue;
      var per = raw[deckId];
      if (!per || typeof per !== 'object' || Array.isArray(per)) continue;
      var keep = {}, any = false;
      for (var itemId in per) {
        if (!Object.prototype.hasOwnProperty.call(per, itemId)) continue;
        if (!per[itemId] || typeof per[itemId] !== 'object') continue;
        keep[itemId] = srs ? srs.sanitize(per[itemId]) : per[itemId];
        any = true;
      }
      if (any) out[deckId] = keep;
    }
    return out;
  }

  function loadDrillSrs() {
    state.drillSrs = sanitizeDrillSrs(readJSON(LS_DRILL_SRS));
  }

  function saveDrillSrs() {
    return writeJSON(LS_DRILL_SRS, state.drillSrs);
  }

  /** この文の記録。まだ一度も採点していなければ null */
  function srsOf(deckId, itemId) {
    var per = state.drillSrs[deckId];
    return (per && per[itemId]) || null;
  }

  function setSrs(deckId, itemId, next) {
    if (!deckId || !itemId || !next) return;
    var per = state.drillSrs[deckId] || (state.drillSrs[deckId] = {});
    per[itemId] = next;
    saveDrillSrs();
  }

  /**
   * 「今日やるぶん」の締め＝今日の終わり。**「いま」で切らない。**
   * 「もう一度」と採点した文は 10 分後に置き直されるので、「いま」で切ると
   * たったいま「まだ」にした文が目の前から消える。カードのように 1 枚ずつ
   * 出す画面なら並べ直しに見えるが、こちらは一覧なので消失に見える。
   */
  function dueCutoff() {
    var d = new Date();
    d.setHours(23, 59, 59, 999);
    return d.getTime();
  }

  /** 今日やる番が来ているか。**一度も採点していない文は「やる番」** */
  function isDueItem(deckId, itemId, cutoff) {
    if (!window.SUNKAN_SRS) return true;
    var rec = srsOf(deckId, itemId);
    if (!rec) return true;
    return window.SUNKAN_SRS.isDue(rec, cutoff || dueCutoff());
  }

  /**
   * 「どれくらい言えるか」を選んだら、それを自己採点として次に出す日を決める。
   * 戻り値は「次はいつか」の短い言い方。これを画面に出さないと、
   * 予定が動いたのかどうかユーザーには分からない。
   */
  function recordReview(deckId, itemId, v) {
    if (!window.SUNKAN_SRS || !deckId || !itemId) return '';
    var g = LEVEL_GRADES[v] || 1;
    var cur = srsOf(deckId, itemId) || window.SUNKAN_SRS.newState();
    var next = window.SUNKAN_SRS.review(cur, g, { now: Date.now() });
    setSrs(deckId, itemId, next);
    return window.SUNKAN_SRS.humanInterval(next.intervalDays);
  }

  /* ---- つまずいた所 -------------------------------------------
   * 入れ物は `levels` / `drillSrs` と同じ { deckId: { itemId: ... } }。
   * セットを消すときも、文を直して id が変わったときも同じ手順で片付く。
   *
   * 語は**均した形**（小文字・前後の記号を落とす）で持つ。数えるためで、
   * "Brother." と "brother" を別物として数えると集計が意味を持たない。
   */

  /** 文を語に割る。見せる形（もとのまま）と、数える形（均した形）を返す */
  function splitWords(en) {
    var raw = String(en || '').split(/\s+/);
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i];
      if (!t) continue;
      var key = normalizeWord(t);
      if (!key) continue;            // 記号だけの切れ端は語として扱わない
      out.push({ text: t, key: key });
    }
    return out;
  }

  /** 数えるための形。前後の記号だけ落とす（語中の ' と - は残す）*/
  function normalizeWord(t) {
    return String(t || '')
      .toLowerCase()
      .replace(/^[^0-9a-z\u00c0-\u024f']+/, '')
      .replace(/[^0-9a-z\u00c0-\u024f']+$/, '');
  }

  function sanitizeGaps(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var deckId in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, deckId)) continue;
      var per = raw[deckId];
      if (!per || typeof per !== 'object' || Array.isArray(per)) continue;
      var keep = {}, any = false;
      for (var itemId in per) {
        if (!Object.prototype.hasOwnProperty.call(per, itemId)) continue;
        var rec = per[itemId];
        if (!rec || typeof rec !== 'object' || !Array.isArray(rec.w)) continue;
        var words = [], seen = {};
        for (var i = 0; i < rec.w.length; i++) {
          var k = normalizeWord(rec.w[i]);
          if (!k || seen[k]) continue;
          seen[k] = true;
          words.push(k);
        }
        // 空は「外した」印として残す（同期で「外した」を伝えるため）
        keep[itemId] = { w: words, at: Number(rec.at) || 0 };
        any = true;
      }
      if (any) out[deckId] = keep;
    }
    return out;
  }

  function loadGaps() {
    state.gaps = sanitizeGaps(readJSON(LS_GAPS));
  }

  function saveGaps() {
    return writeJSON(LS_GAPS, state.gaps);
  }

  /** この文につけた語。無ければ空の配列 */
  function gapsOf(deckId, itemId) {
    var per = state.gaps[deckId];
    var rec = per && per[itemId];
    return (rec && Array.isArray(rec.w)) ? rec.w : [];
  }

  function setGaps(deckId, itemId, words) {
    if (!deckId || !itemId) return;
    var per = state.gaps[deckId] || (state.gaps[deckId] = {});
    per[itemId] = { w: words || [], at: Date.now() };
    saveGaps();
  }

  /** 絞り込みに引っかかるか */
  function levelMatches(filter, v) {
    switch (filter) {
      case 'lt80':  return v < 80;
      case 'lt100': return v < 100;
      case 'l0':    return v === 0;
      case 'l40':   return v === 40;
      case 'l80':   return v === 80;
      case 'l100':  return v === 100;
      default:      return true;
    }
  }

  /** 絞り込みに引っかかるか。**「今日やるぶん」だけは段階ではなく予定で決まる** */
  function filterMatches(filter, deckId, itemId, v) {
    if (filter === 'due') return isDueItem(deckId, itemId, dueCutoff());
    return levelMatches(filter, v);
  }

  function saveStars() {
    return writeJSON(LS_STARS, state.stars);
  }

  function starListFor(deckId) {
    if (!state.stars[deckId]) state.stars[deckId] = [];
    return state.stars[deckId];
  }

  function isStarred(deckId, itemId) {
    var list = state.stars[deckId];
    return !!list && list.indexOf(itemId) >= 0;
  }

  function setStar(deckId, itemId, on) {
    var list = starListFor(deckId);
    var idx = list.indexOf(itemId);
    if (on && idx < 0) list.push(itemId);
    if (!on && idx >= 0) list.splice(idx, 1);
    saveStars();
    // 外したことを伝えないと、同期の足し算で相手側の★が戻ってくる
    var key = 'star:' + deckId + ':' + itemId;
    if (on) noteAdd(key); else noteDelete(key);
  }

  /* ============================================================
   * 11. 行の生成と描画
   * ========================================================== */

  /** デッキの items から表示用レコードを作る（id は内容から安定生成） */
  function buildRecords(deck) {
    var records = [];
    var used = {};
    var base = (deck && deck.items) || [];
    var extra = addedFor(deck && deck.id);
    var edits = editsFor(deck && deck.id);
    // 収録データの後ろに、アプリ内で足した分をつなげる。
    // 元のデッキ（data.js やユーザーの取り込み）は書き換えない。
    var items = base.concat(extra);
    var firstAdded = base.length;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var id = trim(it.id);
      if (!id) {
        id = hashString(it.ja + '\u0001' + it.en);
      }
      if (used[id]) {
        var n = 2;
        while (used[id + '-' + n]) n++;
        id = id + '-' + n;
      }
      used[id] = true;
      var isAdded = i >= firstAdded;
      var ja = it.ja, en = it.en, note = it.note || '';
      // 上書きは元の文の上に当てるだけ。id は元の (ja, en) から作ったままなので、
      // 文を書き換えても★・並び順・同期の記録がずれない。
      // 足した文だけは上書き表を使わず、sunkan:added の本体を直接直す。
      var edit = isAdded ? null : edits[id];
      if (edit) { ja = edit.ja; en = edit.en; note = edit.note; }
      records.push({
        id: id,
        ja: ja,
        en: en,
        note: note,
        jaLower: ja.toLowerCase(),
        enLower: en.toLowerCase(),
        noteLower: note.toLowerCase(),
        added: isAdded,
        edited: !!edit,
        srcJa: it.ja,             // 「元に戻す」で見せる収録のままの文
        srcEn: it.en,
        srcNote: it.note || '',
        el: null,
        numEl: null,
        mainEl: null,
        starEl: null,
        levelTagEl: null,
        levelBtnEl: null,
        gapEl: null,
        noteEl: null,
        revealed: false
      });
    }
    return records;
  }

  /** テンプレートから 1 行つくる。データは必ず textContent で入れる */
  function createRowElement(record) {
    var frag = elRowTemplate.content.cloneNode(true);
    var li = frag.querySelector('.row');
    var main = li.querySelector('.row-main');
    var numEl = li.querySelector('.cell--num');
    var jaEl = li.querySelector('.cell--ja');
    var enTextEl = li.querySelector('.en-text');
    var starEl = li.querySelector('.row-star');
    var speakEl = li.querySelector('.row-speak');

    record.levelBtnEl = li.querySelector('.row-level');
    record.gapEl = li.querySelector('.row-gap');

    li.setAttribute('data-id', record.id);
    jaEl.textContent = record.ja;

    // どれくらい言えるかの札。**日本語側の先頭に置く**。
    // # 列は iPhone の幅では畳まれてしまうので、そこに出すと肝心の端末で見えない。
    var tag = document.createElement('small');
    tag.className = 'lv-tag';
    tag.hidden = true;
    jaEl.insertBefore(tag, jaEl.firstChild);
    record.levelTagEl = tag;
    enTextEl.textContent = record.en;

    // note は日本語側（＝出題側）に小さく添える。
    // <small> なので CSS が無くても小さめの文字として自然に崩れない。
    if (record.note) {
      var note = document.createElement('small');
      note.className = 'note';
      note.textContent = record.note;
      // 構文の見出しが出ている行では、見出しと同じ所（「〜：」）を省いて短くする。
      // 書き換えるのは renderGroupHeads。検索は元のメモ全体を見る
      record.noteEl = note;
      jaEl.appendChild(note);
      // title 属性は付けない。行にカーソルを置いただけでツールチップが出て、
      // 答えを考えている最中にヒントが見えてしまうため。
    }

    if (starEl) {
      var starred = isStarred(state.deck ? state.deck.id : '', record.id);
      if (starred) {
        li.classList.add('is-starred');
        starEl.setAttribute('aria-pressed', 'true');
        starEl.setAttribute('aria-label', '「もう一度」から外す');
      }
    }

    // 読み上げ API が無い環境ではボタンごと隠す
    // 読み上げが使えない端末では 🔈 を出さない。**ただし AI の音声を使うなら出す**
    // （端末に声が入っていなくても、しまってある音なら鳴らせる）
    if (speakEl && !state.speechOK && !aiOn()) speakEl.hidden = true;

    // 自分で足した文だけ、その場で消せるようにする。
    // 収録データや取り込んだ表は、行単位では消せない（セットごと削除する）。
    if (record.added) {
      li.classList.add('is-added');
      var delEl = li.querySelector('.row-delete');
      if (delEl) delEl.hidden = false;
    }

    record.el = li;
    record.numEl = numEl;
    record.mainEl = main;
    record.starEl = starEl;
    renderLevel(record);
    renderGap(record);
    return li;
  }

  /** いまの段階を、番号の下の札とボタンの字に出す */
  function renderLevel(record) {
    var v = levelOf(currentDeckId(), record.id);
    if (record.el) {
      if (v) record.el.setAttribute('data-level', String(v));
      else record.el.removeAttribute('data-level');
    }
    if (record.levelTagEl) {
      record.levelTagEl.textContent = v ? String(v) : '';
      record.levelTagEl.hidden = !v;
    }
    if (record.levelBtnEl) record.levelBtnEl.value = String(v);
  }

  /** つまずいた所が付いているかを △ の色に出す。付いた所はその場で分かるように */
  function renderGap(record) {
    if (!record || !record.gapEl) return;
    var n = gapsOf(currentDeckId(), record.id).length;
    record.gapEl.setAttribute('aria-pressed', n ? 'true' : 'false');
    record.gapEl.setAttribute('aria-label',
      n ? 'つまずいた所（' + n + ' 語）を直す' : 'つまずいた所を記録する');
  }

  /** #rows を order の順に組み立て直す（DocumentFragment で 1 回だけ挿入） */
  function renderRows() {
    var frag = document.createDocumentFragment();
    for (var i = 0; i < state.order.length; i++) {
      var rec = state.order[i];
      if (!rec.el) createRowElement(rec);
      frag.appendChild(rec.el);
    }
    while (elRows.firstChild) elRows.removeChild(elRows.firstChild);
    elRows.appendChild(frag);
    renumber();
    restripeRows();
    renderGroupHeads();
  }

  /** .cell--num を表示順で振り直す */
  function renumber() {
    for (var i = 0; i < state.order.length; i++) {
      var rec = state.order[i];
      if (rec.numEl) rec.numEl.textContent = String(i + 1);
    }
  }

  /* ------------------------------------------------------------
   * 構文の見出し（同じ構文の文をひとかたまりに見せる）
   *
   * **新しい入力欄は足さない。** メモの先頭の「〜：」をそのまま見出しにする。
   *   MEMO: 混合仮定法（あの時〜していたら、今〜なのに）：If + 過去完了 → would + 原形
   *   → 大きな字「混合仮定法」／小さな字「あの時〜していたら、今〜なのに」
   * こうしておけば、取り込むファイルを書くだけでまとまる（アプリの形は変えない）。
   *
   * 出さない場合が 3 つある。
   *   ・メモに「：」が無い、または先頭が長すぎる（ふつうのメモを見出しにしない）
   *   ・同じ見出しが**続けて 2 文以上**ないとき（1 文ごとの見出しは邪魔なだけ）
   *   ・シャッフル中（並びが崩れていて、かたまりの意味が無い）
   * ---------------------------------------------------------- */

  var GROUP_HEAD_MAX = 20;   // 見出し（大きい字）の長さの上限
  var GROUP_SUB_MAX = 40;    // かっこの中（小さい字）の長さの上限。長すぎたら出さない

  /** メモから見出しを取り出す。見出しに向かないときは null */
  function groupOf(note) {
    var s = trim(note);
    if (!s) return null;
    var m = /^([^：:]+)[：:]/.exec(s);
    if (!m) return null;
    var head = trim(m[1]);
    if (!head) return null;
    // 「名前（意味）：」の形なら、かっこの中を小さい字の説明にする。
    // 長さを見るのは**かっこを外したあと**（説明のぶんで弾かない）
    var sub = '';
    var paren = /^(.*?)[（(]([^）)]*)[）)]$/.exec(head);
    if (paren && trim(paren[1])) {
      sub = trim(paren[2]);
      head = trim(paren[1]);
    }
    if (!head || head.length > GROUP_HEAD_MAX) return null;
    if (sub.length > GROUP_SUB_MAX) sub = '';
    return { key: head + '\u0000' + sub, title: head, sub: sub };
  }

  function makeGroupEl(g, count) {
    var li = document.createElement('li');
    li.className = 'row-group';
    // 行ではないので、行を数える所・キーで動く所には入れない
    li.setAttribute('data-group', '1');
    var h = document.createElement('span');
    h.className = 'row-group-title';
    h.setAttribute('role', 'heading');
    h.setAttribute('aria-level', '3');
    h.textContent = g.title;
    var c = document.createElement('span');
    c.className = 'row-group-count';
    c.textContent = count + ' 文';
    h.appendChild(c);
    li.appendChild(h);
    if (g.sub) {
      var s = document.createElement('span');
      s.className = 'row-group-sub';
      s.textContent = g.sub;
      li.appendChild(s);
    }
    return li;
  }

  /** いま見えている行だけを、並び順に取り出す */
  function shownRecords() {
    var out = [];
    for (var i = 0; i < state.order.length; i++) {
      var rec = state.order[i];
      if (rec.el && !rec.el.hidden) out.push(rec);
    }
    return out;
  }

  /**
   * 縞模様を**見えている行の順**で付け直す。
   * CSS の nth-child に任せると、絞り込みで消えた行や構文の見出しまで数えてしまい、
   * 同じ色が 2 行続く。
   */
  function restripeRows() {
    var shown = shownRecords();
    for (var i = 0; i < shown.length; i++) {
      if (i % 2) shown[i].el.classList.add('is-alt');
      else shown[i].el.classList.remove('is-alt');
    }
  }

  /** メモから見出しのぶん（先頭の「〜：」）を取り除いた残り */
  function noteTail(note) {
    var s = trim(note);
    var m = /^[^：:]+[：:]\s*(.*)$/.exec(s);
    return m && trim(m[1]) ? trim(m[1]) : s;
  }

  /** いまの並び・いまの絞り込みに合わせて、見出しを置き直す */
  function renderGroupHeads() {
    if (!elRows) return;
    var old = elRows.querySelectorAll('.row-group'), i;
    for (i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);

    var shown = shownRecords();
    // 見出しを外したときのために、メモはいったん元に戻す
    for (i = 0; i < shown.length; i++) {
      if (shown[i].noteEl) shown[i].noteEl.textContent = shown[i].note;
    }
    if (state.shuffled) return;

    var run = 0;
    while (run < shown.length) {
      var g = groupOf(shown[run].note);
      if (!g) { run++; continue; }
      var end = run + 1;
      while (end < shown.length) {
        var next = groupOf(shown[end].note);
        if (!next || next.key !== g.key) break;
        end++;
      }
      var count = end - run;
      // 1 文だけのかたまりには見出しを出さない
      if (count >= 2) {
        elRows.insertBefore(makeGroupEl(g, count), shown[run].el);
        // 見出しに出した所は、行のメモからは省く（同じ字を 2 回読ませない）
        for (i = run; i < end; i++) {
          if (shown[i].noteEl) shown[i].noteEl.textContent = noteTail(shown[i].note);
        }
      }
      run = end;
    }
  }

  /* ============================================================
   * 12. デッキの切り替え
   * ========================================================== */

  function selectDeck(deckId, opts) {
    opts = opts || {};
    var deck = findDeck(deckId);
    if (!deck) {
      var list = allDecks();
      deck = list.length ? list[0] : null;
    }
    // 別のセットへ移るなら、前のセットの行を読んでいた音は止める。
    // 同じセットを作り直しただけ（裏の同期・編集）のときは止めない。
    if (state.speakingId && (!state.deck || !deck || state.deck.id !== deck.id)) stopSpeech();

    state.deck = deck;
    state.records = deck ? buildRecords(deck) : [];
    state.byId = {};
    for (var i = 0; i < state.records.length; i++) {
      state.byId[state.records[i].id] = state.records[i];
    }
    state.order = state.records.slice();
    state.shuffled = false;
    state.currentId = null;
    state.lastRevealed = null;

    if (deck) {
      state.settings.deckId = deck.id;
      if (opts.persist !== false) saveSettings();
    }

    updateShuffleButton();
    renderRows();
    renderLevelFilter();
    applyFilter();
    syncToggleAllButton();
    if (elDeckSelect && deck) elDeckSelect.value = deck.id;
  }

  /* ============================================================
   * 13. 隠す / 表示する
   * ========================================================== */

  function directionWord() {
    return state.settings.direction === 'en-ja' ? '日本語' : '英語';
  }

  function setRevealed(rec, on) {
    if (!rec || !rec.el) return;
    if (rec.revealed === on) return;
    rec.revealed = on;
    if (on) {
      rec.el.classList.add('is-revealed');
      if (rec.mainEl) rec.mainEl.setAttribute('aria-expanded', 'true');
    } else {
      rec.el.classList.remove('is-revealed');
      if (rec.mainEl) rec.mainEl.setAttribute('aria-expanded', 'false');
      // 閉じた行の音は残さない。「全部隠す」でも「1行だけ開く」でも同じ
      if (state.speakingId === rec.id) stopSpeech();
    }
  }

  function toggleRow(rec) {
    if (!rec) return;
    var next = !rec.revealed;
    if (next && state.settings.autoHide) {
      // 1 行だけ開く。直前の 1 行だけでなく、開いているものは全部閉じる
      //（「全部表示」のあとや、同期の作り直しで開いた行が戻ったあとでも効かせる）
      for (var i = 0; i < state.records.length; i++) {
        if (state.records[i] !== rec) setRevealed(state.records[i], false);
      }
    }
    setRevealed(rec, next);
    state.lastRevealed = next ? rec : null;
    setCurrent(rec, false);
    syncToggleAllButton();
    if (next) maybeAutoSpeak(rec);   // 閉じたときは setRevealed が音も止める
  }

  /** 「表示したら自動で読み上げる」設定のときだけ喋る。
      逆向き（英語→日本語）のときは英語が最初から見えているので読み上げない。 */
  function maybeAutoSpeak(rec) {
    if (!rec || !state.settings.autoSpeak) return;
    if (state.settings.direction === 'en-ja') return;
    speakRecord(rec);
  }

  /** 「全部表示 / 全部隠す」は、いま表示されている行にだけ効かせる。
      検索で 3 件に絞ったのに 360 文ぜんぶ開いてしまうと、
      検索を消したときに答えが全部見えている状態になる。 */
  function setAllRevealed(on) {
    var list = visibleRecords();
    for (var i = 0; i < list.length; i++) {
      setRevealed(list[i], on);
    }
    state.lastRevealed = null;
    syncToggleAllButton();
  }

  /** 表示されている行の中に開いているものがあるか。
      隠れている行まで数えると、押しても何も起きないのに
      ボタンだけ「隠す」と言っている状態になる。 */
  function anyRevealed() {
    var list = visibleRecords();
    for (var i = 0; i < list.length; i++) {
      if (list[i].revealed) return true;
    }
    return false;
  }

  /** aria-pressed="true" は「今ぜんぶ隠れている」。ラベルは次にやる操作を書く */
  function syncToggleAllButton() {
    if (!elToggleAll) return;
    var allHidden = !anyRevealed();
    elToggleAll.setAttribute('aria-pressed', allHidden ? 'true' : 'false');
    if (elToggleAllLabel) {
      elToggleAllLabel.textContent = directionWord() + (allHidden ? 'を表示' : 'を隠す');
    }
  }

  /* ============================================================
   * 14. 現在行（キーボード操作）
   * ========================================================== */

  function setCurrent(rec, doFocus) {
    if (state.currentId && state.byId[state.currentId] && state.byId[state.currentId] !== rec) {
      var prev = state.byId[state.currentId];
      if (prev.el) prev.el.classList.remove('is-current');
    }
    if (!rec || !rec.el) { state.currentId = null; return; }
    rec.el.classList.add('is-current');
    state.currentId = rec.id;
    if (doFocus) {
      if (rec.el.scrollIntoView) rec.el.scrollIntoView({ block: 'nearest' });
      if (rec.mainEl) {
        try {
          rec.mainEl.focus({ preventScroll: true });
        } catch (e) {
          rec.mainEl.focus();
        }
      }
    }
  }

  function visibleRecords() {
    var out = [];
    for (var i = 0; i < state.order.length; i++) {
      if (!state.order[i].el.hidden) out.push(state.order[i]);
    }
    return out;
  }

  function moveCurrent(delta) {
    var vis = visibleRecords();
    if (!vis.length) return;
    var idx = -1;
    if (state.currentId) {
      for (var i = 0; i < vis.length; i++) {
        if (vis[i].id === state.currentId) { idx = i; break; }
      }
    }
    if (idx < 0) {
      idx = delta > 0 ? 0 : vis.length - 1;
    } else {
      idx = idx + delta;
      if (idx < 0) idx = 0;
      if (idx > vis.length - 1) idx = vis.length - 1;
    }
    setCurrent(vis[idx], true);
  }

  function currentRecord() {
    if (!state.currentId) return null;
    var rec = state.byId[state.currentId];
    if (!rec || !rec.el || rec.el.hidden) return null;
    return rec;
  }

  /* ============================================================
   * 15. 検索・絞り込み
   * ========================================================== */

  var LEVEL_FILTER_LABELS = {
    all:   'ぜんぶ',
    // 予定が来たもの＋まだ一度も採点していないもの。
    // **短くしてある**。選んでいるものが欄にそのまま出るので、
    // 「今日やるぶん 56」では iPhone 幅で切れる（件数のほうが大事）
    due:   '今日',
    lt80:  '〜80%',     // 80% に届いていないものだけ（まだ・40%）
    lt100: '〜100%',    // 100% に届いていないものだけ
    l0:    'まだ',
    l40:   '40%',
    l80:   '80%',
    l100:  '100%'
  };

  /**
   * 絞り込み欄を作り直す。**どれが何件あるか**をその場に出す。
   * 「まだ言えないのが何文あるか」は、練習の前にいちばん知りたいことなので、
   * 開いて数えさせない。
   */
  function renderLevelFilter() {
    if (!elLevelFilter) return;
    var deckId = currentDeckId();
    var counts = { all: state.records.length, due: 0, lt80: 0, lt100: 0, l0: 0, l40: 0, l80: 0, l100: 0 };
    var cutoff = dueCutoff();
    for (var i = 0; i < state.records.length; i++) {
      var v = levelOf(deckId, state.records[i].id);
      if (v < 80) counts.lt80++;
      if (v < 100) counts.lt100++;
      counts['l' + v]++;
      if (isDueItem(deckId, state.records[i].id, cutoff)) counts.due++;
    }

    var keep = state.settings.levelFilter;
    while (elLevelFilter.firstChild) elLevelFilter.removeChild(elLevelFilter.firstChild);
    for (var k = 0; k < LEVEL_FILTERS.length; k++) {
      var key = LEVEL_FILTERS[k];
      var opt = document.createElement('option');
      opt.value = key;
      // 「ぜんぶ」の件数は下の状態（全 N 文）と同じなので出さない。
      // 選んでいるものが欄に出るため、長いと狭い画面で切られてしまう。
      opt.textContent = (key === 'all')
        ? LEVEL_FILTER_LABELS[key]
        : LEVEL_FILTER_LABELS[key] + ' ' + counts[key];
      elLevelFilter.appendChild(opt);
    }
    elLevelFilter.value = keep;
  }

  /**
   * 絞り込みが落ち着いてから、AI の音の印を付け直して、見えているぶんを用意する。
   * **打つたびに走らせない**（検索の 1 文字ごとに置き場へ行かせない）。
   */
  var audioUpkeep = debounce(function () {
    refreshAudioMarks();
    prefetchAudio();
  }, 600);

  function applyFilter() {
    var q = state.query;
    var starredOnly = state.settings.starredOnly;
    var levelFilter = state.settings.levelFilter;
    var deckId = state.deck ? state.deck.id : '';
    var visible = 0;

    for (var i = 0; i < state.records.length; i++) {
      var rec = state.records[i];
      if (!rec.el) continue;
      var ok = true;
      if (q) {
        ok = rec.jaLower.indexOf(q) >= 0 || rec.enLower.indexOf(q) >= 0 || rec.noteLower.indexOf(q) >= 0;
      }
      if (ok && starredOnly) {
        ok = isStarred(deckId, rec.id);
      }
      if (ok && levelFilter !== 'all') {
        ok = filterMatches(levelFilter, deckId, rec.id, levelOf(deckId, rec.id));
      }
      rec.el.hidden = !ok;
      if (ok) visible++;
    }

    state.visibleCount = visible;

    if (elEmptyState) {
      if (state.records.length === 0) {
        // 作りたてのセットは 1 文も無い。何をすればいいか書いておく
        elEmptyState.textContent = 'このセットにはまだ文がありません。下の「＋ 文を追加」から足せます。';
        elEmptyState.hidden = false;
      } else if (visible === 0) {
        elEmptyState.textContent = '該当する文がありません。';
        elEmptyState.hidden = false;
      } else {
        elEmptyState.hidden = true;
      }
    }
    if (elSearchClear) {
      elSearchClear.hidden = !state.query;
    }

    // 現在行が隠れたら外す
    if (state.currentId) {
      var cur = state.byId[state.currentId];
      if (cur && cur.el && cur.el.hidden) {
        cur.el.classList.remove('is-current');
        state.currentId = null;
      }
    }

    // 表示される行が変わるとボタンの意味も変わる（隠れた行は数えない）
    syncToggleAllButton();

    // 縞と構文の見出しは、どの行が見えているかが決まってから付け直す
    restripeRows();
    renderGroupHeads();

    // AI の音の印と先読みは、絞り込みが落ち着いてから
    audioUpkeep();
    updateStatusBar();
  }

  var runSearch = debounce(function () {
    state.query = trim(elSearch ? elSearch.value : '').toLowerCase();
    applyFilter();
  }, SEARCH_DEBOUNCE);

  function clearSearch(blur) {
    if (elSearch) elSearch.value = '';
    state.query = '';
    applyFilter();
    if (blur && elSearch) elSearch.blur();
  }

  /* ============================================================
   * 16. シャッフル（Fisher–Yates）
   * ========================================================== */

  function shuffleArray(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function toggleShuffle() {
    if (!state.records.length) return;
    if (state.shuffled) {
      state.order = state.records.slice(); // 元の順に戻す
      state.shuffled = false;
    } else {
      state.order = shuffleArray(state.records.slice());
      state.shuffled = true;
    }
    updateShuffleButton();
    reorderDom();
  }

  /** 既存の要素を order の順に並べ替える（1 回の挿入で済ませる） */
  function reorderDom() {
    var frag = document.createDocumentFragment();
    for (var i = 0; i < state.order.length; i++) {
      frag.appendChild(state.order[i].el);
    }
    elRows.appendChild(frag);
    renumber();
    restripeRows();
    renderGroupHeads();
  }

  /**
   * 作り直したあと、前の表示順（id の並び）に戻す。
   * 前に無かった行（足したばかりの文・同期で届いた文）は末尾に置く。
   */
  function restoreOrder(idOrder) {
    var rank = {}, known = [], fresh = [], i, rec;
    for (i = 0; i < idOrder.length; i++) {
      if (!hasOwn(rank, idOrder[i])) rank[idOrder[i]] = i;
    }
    for (i = 0; i < state.records.length; i++) {
      rec = state.records[i];
      if (hasOwn(rank, rec.id)) known.push(rec);
      else fresh.push(rec);
    }
    known.sort(function (a, b) { return rank[a.id] - rank[b.id]; });
    state.order = known.concat(fresh);
    state.shuffled = true;
    updateShuffleButton();
    reorderDom();
  }

  function updateShuffleButton() {
    if (!elShuffle) return;
    elShuffle.setAttribute('aria-pressed', state.shuffled ? 'true' : 'false');
    elShuffle.setAttribute('aria-label', state.shuffled ? '元の順番に戻す' : '順番をシャッフル');
  }

  /* ============================================================
   * 17. 読み上げ
   * ========================================================== */

  /** speech.js が開けている口。読み込まれていなければ null */
  function speechPort() {
    return (window.SUNKAN_SPEECH && typeof window.SUNKAN_SPEECH.speak === 'function')
      ? window.SUNKAN_SPEECH : null;
  }

  function initSpeech() {
    var port = speechPort();
    state.speechOK = !!(port && port.supported());
    if (!port) return;
    // 黙って失敗しないよう、理由は status に出す。
    // ほかのモードを開いている間は向こうの status が出るので、こちらは黙る。
    port.onProblem(function (info) {
      if (docEl.getAttribute('data-mode') !== 'drill') return;
      state.speakingId = null;
      flashStatus('読み上げ: ' + (info && info.message ? info.message : 'うまくいきませんでした。'));
    });
  }

  /** 読み上げる。タップから同期で呼ぶこと（あいだに setTimeout を挟むと iOS で鳴らない） */
  function speak(text) {
    var port = speechPort();
    if (!port) return false;
    if (!state.speechOK) {
      flashStatus('読み上げ: この端末では読み上げが使えません。');
      return false;
    }
    return port.speak(text);
  }

  /* --- AI の音声 -------------------------------------------------
   * リスニングと**同じ仕組み**（置き場に作らせて端末にしまう。同じ文は 2 度
   * 作らせない）。入／切も同じ 1 つの設定を見るので、どちらのモードで入れても
   * 両方に効く。置き場が無い・つながらない・枠切れのときは端末の声に戻る。
   */

  function audioStore() {
    var a = window.SUNKAN_AUDIO;
    return (a && typeof a.supported === 'function' && a.supported()) ? a : null;
  }

  /** 置き場に音を作らせる口。合言葉は sync.js の中にあるので、こちらは持たない */
  function ttsPort() {
    var p = window.SUNKAN_SYNC;
    if (!p || typeof p.tts !== 'function' || typeof p.cfReady !== 'function') return null;
    return p.cfReady() ? p : null;
  }

  function aiOn() { return !!(state.settings.aiVoice && audioStore()); }

  /** 鳴らすための <audio> は 1 つだけ使い回す（iOS は一度タップの中で
      play() した要素でないと、あとから src を替えて鳴らせない） */
  var audioEl = null;
  var audioAwake = false;
  var SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';

  function wakeAudio() {
    if (!window.Audio) return null;
    if (!audioEl) { audioEl = new window.Audio(); audioEl.preload = 'auto'; }
    if (!audioAwake) {
      audioAwake = true;
      try {
        audioEl.src = SILENT;
        var pr = audioEl.play();
        if (pr && typeof pr.catch === 'function') pr.catch(function () { });
      } catch (e) { /* 使えない端末ではこのあと端末の声に戻る */ }
    }
    return audioEl;
  }

  function playUrl(url, id) {
    var el = wakeAudio();
    if (!el || !url) return false;
    try {
      stopSpeech();
      el.src = url;
      el.currentTime = 0;
      var pr = el.play();
      if (pr && typeof pr.catch === 'function') pr.catch(function () { state.speakingId = null; });
      state.speakingId = id || null;
      return true;
    } catch (e) { return false; }
  }

  /** その文の音を作らせて、しまって、鳴らす */
  function makeAudio(rec, key) {
    var port = ttsPort();
    if (!port) {
      speakRecordPlain(rec);
      flashStatus('AI の音声には置き場が要ります。⚙ → 同期の設定 で入れてください。いまは端末の声で鳴らします。');
      return;
    }
    if (state.makingAudio[key]) return;
    state.makingAudio[key] = true;
    flashStatus('AI の音声を作っています…（できたら鳴ります。次からはすぐです）');

    port.tts(rec.en).then(function (res) {
      delete state.makingAudio[key];
      var store = audioStore();
      if (!res || !res.ok || !res.blob || !store) {
        speakRecordPlain(rec);
        flashStatus('AI の音声: ' + ((res && res.message) || 'うまくいきませんでした') + '。端末の声で鳴らします。');
        return;
      }
      store.put(key, res.blob).then(function () {
        markAudio(rec, true);
        return store.url(key);
      }).then(function (url) {
        if (!url || !playUrl(url, rec.id)) speakRecordPlain(rec);
        flashStatus('AI の音声ができました。次からはすぐ鳴ります。');
      }, function () { speakRecordPlain(rec); });
    }, function (e) {
      delete state.makingAudio[key];
      speakRecordPlain(rec);
      flashStatus('AI の音声: ' + ((e && e.message) || '作れませんでした') + '。端末の声で鳴らします。');
    });
  }

  /** その文に AI の音があるか、🔈 の見た目に出す（催促ではなく、ただの目印） */
  function markAudio(rec, on) {
    if (!rec || !rec.el) return;
    var btn = rec.el.querySelector('.row-speak');
    if (!btn) return;
    if (on) btn.classList.add('has-audio');
    else btn.classList.remove('has-audio');
  }

  var PREFETCH_MAX = 20;
  var PREFETCH_GAP = 400;

  /**
   * **押される前に作っておく。** 押してから作ると 2〜3 秒かかり、
   * そのあいだ無音になる。いま見えている行のぶんだけ、静かに用意する。
   * 無料枠を知らないうちに使い切らないよう、上限つき・1 つずつ・
   * 1 回でも失敗したらそこで止める。
   */
  function prefetchAudio() {
    if (!aiOn() || !ttsPort()) return;
    if (window.navigator.onLine === false) return;
    if (state.prefetchingAudio) return;
    if (docEl.getAttribute('data-mode') !== 'drill') return;
    var list = visibleRecords().slice(0, PREFETCH_MAX);
    if (!list.length) return;
    state.prefetchingAudio = true;
    runPrefetch(list, 0, 0);
  }

  function runPrefetch(list, i, made) {
    var store = audioStore();
    var done = function () {
      state.prefetchingAudio = false;
      if (made) flashStatus('音を ' + made + ' 文ぶん用意しました。押すとすぐ鳴ります。');
    };
    if (!store || i >= list.length) { done(); return; }
    var rec = list[i];
    if (!rec || !rec.en) { runPrefetch(list, i + 1, made); return; }
    var key = store.keyFor(rec.en, 'ai');
    store.get(key).then(function (has) {
      if (has) { markAudio(rec, true); runPrefetch(list, i + 1, made); return; }
      var port = ttsPort();
      if (!port) { done(); return; }
      port.tts(rec.en).then(function (res) {
        if (!res || !res.ok || !res.blob) { state.prefetchingAudio = false; return; }
        store.put(key, res.blob).then(function () {
          markAudio(rec, true);
          window.setTimeout(function () { runPrefetch(list, i + 1, made + 1); }, PREFETCH_GAP);
        }, function () { state.prefetchingAudio = false; });
      }, function () { state.prefetchingAudio = false; });
    }, function () { state.prefetchingAudio = false; });
  }

  /** 見えている行に、しまってある音の印を付け直す */
  function refreshAudioMarks() {
    var store = audioStore();
    var list = visibleRecords();
    // 読み上げの無い端末では 🔈 を隠してあるので、AI を入にしたら出し直す
    for (var j = 0; j < list.length; j++) {
      if (!list[j].el) continue;
      var btn = list[j].el.querySelector('.row-speak');
      if (btn) btn.hidden = !state.speechOK && !aiOn();
    }
    for (var i = 0; i < list.length; i++) {
      (function (rec) {
        if (!rec.en) return;
        if (!store || !aiOn()) { markAudio(rec, false); return; }
        store.get(store.keyFor(rec.en, 'ai')).then(function (has) { markAudio(rec, !!has); });
      })(list[i]);
    }
  }

  /** 端末の声で読み上げる（AI の音が無い・使わないとき） */
  function speakRecordPlain(rec) {
    if (!rec || !rec.en) return;
    state.speakingId = speak(rec.en) ? rec.id : null;
  }

  /**
   * その文を鳴らす。AI の音声が入っていれば、しまってある音を先に探す。
   * **タップから同期で呼ぶこと**（wakeAudio もここで呼んでいる）。
   */
  function speakRecord(rec) {
    if (!rec || !rec.en) return;
    if (!aiOn()) { speakRecordPlain(rec); return; }
    wakeAudio();
    var store = audioStore();
    var key = store.keyFor(rec.en, 'ai');
    store.url(key).then(function (url) {
      if (url) { playUrl(url, rec.id); return; }
      makeAudio(rec, key);
    }, function () { speakRecordPlain(rec); });
  }

  function stopSpeech() {
    var port = speechPort();
    state.speakingId = null;
    if (port) port.cancel();
    // AI の音も止める。端末の声だけ止めても、こちらが鳴り続ける
    if (audioEl) { try { audioEl.pause(); } catch (e) { /* もう止まっている */ } }
  }

  /* ============================================================
   * 17b. 1 文ずつ追加する
   * ========================================================== */

  /** いま開いているセットを保ったまま、行を作り直して表示を更新する */
  function refreshCurrentDeck() {
    if (!state.deck) return;
    var keepCurrent = state.currentId;
    // state.query も検索欄もそのまま。selectDeck の中の applyFilter がそのまま効く。
    // ここで検索欄へ state.query（小文字に潰した検索語）を書き戻すと、
    // 打った文字が勝手に変わる。
    selectDeck(state.deck.id, { persist: false });
    if (keepCurrent && state.byId[keepCurrent]) setCurrent(state.byId[keepCurrent], false);
  }

  /**
   * 表を作り直しても、開いていた行・見ている行・並べ方・見ている位置は元に戻す。
   * 同期も編集も読んでいる最中に割り込むので、ここを捨てると答えが勝手に消える。
   *
   * moved は「書き換えで id が変わる行」{ id, ja, en }。足した文の id は (ja, en) から
   * 作るため、本文を直すと別の行に見えてしまう。作り直したあとに新しい id を引き当てて
   * 開き具合と現在行を引き継ぎ、その id を返す（★の付け替えに使う）。
   */
  function rebuildKeepingView(rebuild, moved) {
    var open = {}, i, rec;
    for (i = 0; i < state.records.length; i++) {
      if (state.records[i].revealed) open[state.records[i].id] = true;
    }
    var wasCurrent = state.currentId;
    var wasShuffled = state.shuffled;
    var wasOrder = [];
    for (i = 0; i < state.order.length; i++) wasOrder.push(state.order[i].id);
    var scrollY = window.pageYOffset;

    rebuild();

    var newId = null;
    if (moved) {
      rec = findRecordByText(moved.ja, moved.en);
      newId = rec ? rec.id : null;
      if (open[moved.id]) {
        delete open[moved.id];
        if (newId) open[newId] = true;
      }
      if (wasCurrent === moved.id) wasCurrent = newId;
      if (newId && newId !== moved.id) {
        for (i = 0; i < wasOrder.length; i++) {
          if (wasOrder[i] === moved.id) wasOrder[i] = newId;
        }
      }
    }

    var lastOpen = null;
    for (i = 0; i < state.records.length; i++) {
      rec = state.records[i];
      if (!open[rec.id]) continue;
      setRevealed(rec, true);
      lastOpen = rec;
    }
    // 覚え直さないと「次の行を開いたら前の行を隠す」が効かなくなる
    state.lastRevealed = lastOpen;
    if (wasCurrent && state.byId[wasCurrent]) setCurrent(state.byId[wasCurrent], false);
    // シャッフル中に作り直したときは、シャッフルし直さずに元の並びへ戻す。
    // 引き直すと読んでいた場所ごと飛んでしまう（1 文足しただけで全部並び替わる）。
    if (wasShuffled && state.records.length) restoreOrder(wasOrder);

    syncToggleAllButton();
    updateStatusBar();
    window.scrollTo(0, scrollY);   // 読んでいた位置に戻す
    return newId;
  }

  /** その文が、いまの検索・絞り込みで隠れているか */
  function isFilteredOut(ja, en) {
    var rec = findRecordByText(ja, en);
    return !!(rec && rec.el && rec.el.hidden);
  }

  /** いま隠している理由を短く言う。無ければ空文字 */
  function whyHidden() {
    if (state.query) {
      return 'いまの検索「' + (elSearch ? trim(elSearch.value) : state.query) + '」に当てはまらないので、表には出ていません。';
    }
    if (state.settings.starredOnly) return '「もう一度」だけを表示しているので、表には出ていません。';
    var lf = state.settings.levelFilter;
    if (lf !== 'all') {
      return '「' + LEVEL_FILTER_LABELS[lf] + '」で絞っているので、表には出ていません。';
    }
    return '絞り込みに当てはまらないので、表には出ていません。';
  }

  function findRecordByText(ja, en) {
    for (var i = 0; i < state.records.length; i++) {
      if (state.records[i].ja === ja && state.records[i].en === en) return state.records[i];
    }
    return null;
  }

  function currentDeckId() {
    return state.deck ? state.deck.id : '';
  }

  function setAddStatus(msg, isError) {
    if (!elAddStatus) return;
    elAddStatus.textContent = msg || '';
    if (isError) elAddStatus.setAttribute('data-error', 'true');
    else elAddStatus.removeAttribute('data-error');
  }

  /** 入力欄の内容を 1 文として足す。連続で足せるよう、欄を空にして日本語へ戻す */
  function submitAddSentence() {
    var deckId = currentDeckId();
    if (!deckId) {
      setAddStatus('先にセットを選んでください。', true);
      return;
    }
    var ja = elAddJa ? trim(elAddJa.value) : '';
    var en = elAddEn ? trim(elAddEn.value) : '';
    var note = elAddNote ? trim(elAddNote.value) : '';

    if (!ja || !en) {
      setAddStatus('日本語と英語の両方を入れてください。', true);
      (!ja && elAddJa ? elAddJa : elAddEn).focus();
      return;
    }

    if (!addSentence(deckId, ja, en, note)) {
      setAddStatus('同じ文がすでにあります。', true);
      return;
    }

    if (elAddJa) elAddJa.value = '';
    if (elAddEn) elAddEn.value = '';
    if (elAddNote) elAddNote.value = '';

    rebuildKeepingView(refreshCurrentDeck);
    renderAddedList();
    // 足した文が検索で隠れているなら、そう言う。黙っていると
    //「追加したのに表に出てこない」＝足せていないように見える。
    var hiddenNote = isFilteredOut(ja, en) ? ' ' + whyHidden() : '';
    setAddStatus('「' + ja + '」を追加しました。続けて入力できます。' + hiddenNote, false);
    if (elAddJa) elAddJa.focus();
  }

  /** 行の 🗑 から呼ばれる。自分で足した文だけ消せる */
  function deleteAddedRecord(rec) {
    if (!rec || !rec.added) return;
    if (!window.confirm('「' + rec.ja + '」を削除します。よろしいですか？')) return;
    removeAddedSentence(currentDeckId(), rec.ja, rec.en);
    rebuildKeepingView(refreshCurrentDeck);
    renderAddedList();
  }

  function renderAddedList() {
    if (!elAddedList) return;
    while (elAddedList.firstChild) elAddedList.removeChild(elAddedList.firstChild);

    var list = addedFor(currentDeckId());
    if (!list.length) {
      var li0 = document.createElement('li');
      li0.className = 'added-empty';
      li0.textContent = 'まだありません。';
      elAddedList.appendChild(li0);
      return;
    }

    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var li = document.createElement('li');
      li.className = 'added-item';

      var textSpan = document.createElement('span');
      textSpan.className = 'added-text';
      textSpan.textContent = item.ja + ' / ' + item.en;

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn--ghost added-delete';
      del.textContent = '削除';
      del.setAttribute('data-ja', item.ja);
      del.setAttribute('data-en', item.en);
      del.setAttribute('aria-label', item.ja + ' を削除');

      li.appendChild(textSpan);
      li.appendChild(del);
      elAddedList.appendChild(li);
    }
  }

  /** 空の自作セットを作って、そのまま開く */
  function createEmptyDeck(name) {
    var deck = {
      id: makeUserDeckId(),
      name: name || ('自作セット ' + (state.userDecks.length + 1)),
      description: '',
      items: []
    };
    state.userDecks.push(deck);
    saveUserDecks();
    renderDeckSelect();
    renderDeckManageList();
    selectDeck(deck.id);
    return deck;
  }

  function submitNewDeck() {
    var name = elNewDeckName ? trim(elNewDeckName.value) : '';
    if (!name) {
      setAddStatus('セットの名前を入れてください。', true);
      if (elNewDeckName) elNewDeckName.focus();
      return;
    }
    for (var i = 0; i < state.userDecks.length; i++) {
      if (state.userDecks[i].name === name) {
        setAddStatus('同じ名前のセットがすでにあります。', true);
        return;
      }
    }
    createEmptyDeck(name);
    if (elNewDeckName) elNewDeckName.value = '';
    prepareAddDialog();
    setAddStatus('「' + name + '」を作りました。さっそく1文目を入れてください。', false);
    if (elAddJa) elAddJa.focus();
  }

  /** ダイアログを開くたびに、対象セット名と一覧を今の状態に合わせる */
  function prepareAddDialog() {
    if (elAddDeckName) {
      elAddDeckName.textContent = state.deck ? '「' + state.deck.name + '」' : '';
    }
    setAddStatus('', false);
    renderAddedList();
  }

  /* ============================================================
   * 17c. 1 文ずつ編集する
   *
   * 収録の 360 文は書き換えない。上書き（sunkan:edits）を別に持ち、
   * 表を組み立てるときに当てる。アプリ内で足した文だけは本体を直接直す。
   * ========================================================== */

  var editingId = null;   // 編集中の行の id（開いているセットの中でだけ通じる）

  function setEditStatus(msg, isError) {
    if (!elEditStatus) return;
    elEditStatus.textContent = msg || '';
    if (isError) elEditStatus.setAttribute('data-error', 'true');
    else elEditStatus.removeAttribute('data-error');
  }

  function openEditDialog(rec, invoker) {
    if (!rec) return;
    editingId = rec.id;
    if (elEditJa) elEditJa.value = rec.ja;
    if (elEditEn) elEditEn.value = rec.en;
    if (elEditNote) elEditNote.value = rec.note;

    // 「元に戻す」は上書きを捨てる操作。上書きしていない文と、
    // アプリ内で足した文（戻す先の元データが無い）には出さない。
    if (elEditRevert) elEditRevert.hidden = !rec.edited;
    if (elEditOrigin) {
      elEditOrigin.hidden = !rec.edited;
      elEditOrigin.textContent = rec.edited
        ? '収録の文：' + rec.srcJa + ' / ' + rec.srcEn
        : '';
    }
    setEditStatus('', false);
    openDialog(elEditDialog, invoker);
    if (elEditJa) elEditJa.focus();
  }

  /* ---- つまずいた所のダイアログ --------------------------------
   * 語を直に触らせない理由: 英語は `.row-main`（1 枚のボタン）の中にあり、
   * そこを押すと行が閉じる。語をタップで選ばせると「閉じようとして印が付く」
   * ことになるので、**別のダイアログに出す**。
   */

  var gapEditingId = null;

  function openGapDialog(rec, invoker) {
    if (!rec || !elGapDialog) return;
    gapEditingId = rec.id;
    if (elGapJa) elGapJa.textContent = rec.ja;
    renderGapWords(rec);
    if (elGapStatus) elGapStatus.textContent = '';
    openDialog(elGapDialog, invoker);
  }

  /** 語のチップを並べ直す。いま付いているものを押された状態にする */
  function renderGapWords(rec) {
    if (!elGapWords) return;
    while (elGapWords.firstChild) elGapWords.removeChild(elGapWords.firstChild);
    var marked = gapsOf(currentDeckId(), rec.id);
    var words = splitWords(rec.en);
    for (var i = 0; i < words.length; i++) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'gap-word';
      b.textContent = words[i].text;          // 見せるのはもとのまま
      b.setAttribute('data-key', words[i].key); // 数えるのは均した形
      b.setAttribute('aria-pressed', marked.indexOf(words[i].key) >= 0 ? 'true' : 'false');
      elGapWords.appendChild(b);
    }
  }

  /** チップを押したら、その場で保存する（「保存」を押させない） */
  function toggleGapWord(btn) {
    if (!gapEditingId || !btn) return;
    var rec = state.byId[gapEditingId];
    if (!rec) return;
    var on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');

    var words = [];
    var all = elGapWords ? elGapWords.querySelectorAll('.gap-word') : [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('aria-pressed') === 'true') {
        words.push(all[i].getAttribute('data-key'));
      }
    }
    setGaps(currentDeckId(), rec.id, words);
    renderGap(rec);
    if (elGapStatus) {
      elGapStatus.textContent = words.length
        ? words.length + ' 語に印を付けています。'
        : '印はありません。';
    }
  }

  function clearGapWords() {
    if (!gapEditingId) return;
    var rec = state.byId[gapEditingId];
    if (!rec) return;
    setGaps(currentDeckId(), rec.id, []);
    renderGapWords(rec);
    renderGap(rec);
    if (elGapStatus) elGapStatus.textContent = '印はありません。';
  }

  /* ---- よくつまずく語（数えて見せるだけ）---------------------- */

  /**
   * 付けた語を**セットをまたいで**数える。どの語で詰まるかは
   * セットごとの話ではないので、分けて数えても仕方がない。
   */
  function countGaps() {
    var counts = {}, keys = [], deckId, itemId, i;
    for (deckId in state.gaps) {
      if (!Object.prototype.hasOwnProperty.call(state.gaps, deckId)) continue;
      var per = state.gaps[deckId];
      for (itemId in per) {
        if (!Object.prototype.hasOwnProperty.call(per, itemId)) continue;
        var w = per[itemId].w || [];
        for (i = 0; i < w.length; i++) {
          if (!counts[w[i]]) { counts[w[i]] = 0; keys.push(w[i]); }
          counts[w[i]]++;
        }
      }
    }
    keys.sort(function (a, b) {
      return counts[b] - counts[a] || (a < b ? -1 : a > b ? 1 : 0);
    });
    return { keys: keys, counts: counts };
  }

  function openGapsDialog(invoker) {
    if (!elGapsDialog) return;
    var got = countGaps();
    if (elGapsList) {
      while (elGapsList.firstChild) elGapsList.removeChild(elGapsList.firstChild);
      for (var i = 0; i < got.keys.length && i < 60; i++) {
        var li = document.createElement('li');
        var w = document.createElement('span');
        w.className = 'gaps-word';
        w.textContent = got.keys[i];
        var c = document.createElement('span');
        c.className = 'gaps-count';
        c.textContent = got.counts[got.keys[i]] + ' 文';
        li.appendChild(w);
        li.appendChild(c);
        elGapsList.appendChild(li);
      }
    }
    if (elGapsDesc) {
      elGapsDesc.textContent = got.keys.length
        ? '行の △ で付けた「言えなかった語」を、セットをまたいで数えています。多い順です。'
        : 'まだありません。英語を開いたあと、行の右の △ から、言えなかった語をタップして残します。';
    }
    openDialog(elGapsDialog, invoker);
  }

  /** 同じ (ja, en) が別の行にもあるか。二つ並ぶとどちらを直したのか分からなくなる */
  function hasSameSentence(exceptId, ja, en) {
    for (var i = 0; i < state.records.length; i++) {
      var rec = state.records[i];
      if (rec.id === exceptId) continue;
      if (rec.ja === ja && rec.en === en) return true;
    }
    return false;
  }

  function submitEditSentence() {
    var rec = editingId ? state.byId[editingId] : null;
    if (!rec) {
      setEditStatus('編集する文が見つかりません。', true);
      return;
    }
    var deckId = currentDeckId();
    var ja = elEditJa ? trim(elEditJa.value) : '';
    var en = elEditEn ? trim(elEditEn.value) : '';
    var note = elEditNote ? trim(elEditNote.value) : '';

    if (!ja || !en) {
      setEditStatus('日本語と英語の両方を入れてください。', true);
      (!ja && elEditJa ? elEditJa : elEditEn).focus();
      return;
    }
    if (hasSameSentence(rec.id, ja, en)) {
      setEditStatus('同じ文がすでにあります。', true);
      return;
    }

    if (rec.added) {
      var oldId = rec.id;
      var wasStarred = isStarred(deckId, oldId);
      var hadLevel = levelOf(deckId, oldId);
      var hadSrs = srsOf(deckId, oldId);
      var hadGaps = gapsOf(deckId, oldId);
      if (!updateAddedSentence(deckId, rec.ja, rec.en, ja, en, note)) {
        setEditStatus('編集する文が見つかりません。', true);
        return;
      }
      var newId = rebuildKeepingView(refreshCurrentDeck, { id: oldId, ja: ja, en: en });
      // ★は id に付いている。本文を直すと id ごと変わるので、付け替えないと外れて見える
      if (wasStarred && newId && newId !== oldId) {
        setStar(deckId, oldId, false);
        if (state.byId[newId]) toggleStar(state.byId[newId]);
      }
      // 段階も id に付いている。同じように付け替えないと、直した文だけ「まだ」に戻る
      if (hadLevel && newId && newId !== oldId) {
        setLevel(deckId, oldId, 0);
        setLevel(deckId, newId, hadLevel);
        if (state.byId[newId]) renderLevel(state.byId[newId]);
        renderLevelFilter();
      }
      // 復習の予定も id に付いている。付け替えないと、直した文だけ予定が消える
      if (hadSrs && newId && newId !== oldId) {
        setSrs(deckId, newId, hadSrs);
        if (state.drillSrs[deckId] && state.drillSrs[deckId][oldId]) {
          delete state.drillSrs[deckId][oldId];
          saveDrillSrs();
        }
      }
      // つまずいた所も同じ。英語を直したときは、もう無い語が残ることがあるが、
      // **捨てない**（直す前にどこで詰まっていたかは、それ自体が記録なので）
      if (hadGaps.length && newId && newId !== oldId) {
        setGaps(deckId, newId, hadGaps);
        if (state.gaps[deckId] && state.gaps[deckId][oldId]) {
          delete state.gaps[deckId][oldId];
          saveGaps();
        }
        if (state.byId[newId]) renderGap(state.byId[newId]);
      }
    } else if (ja === rec.srcJa && en === rec.srcEn && note === rec.srcNote) {
      // 元と同じ中身に戻した＝上書きを持つ意味がない。「元に戻す」と同じ扱いにする
      clearEdit(deckId, rec.id);
      rebuildKeepingView(refreshCurrentDeck);
    } else {
      setEdit(deckId, rec.id, ja, en, note);
      rebuildKeepingView(refreshCurrentDeck);
    }

    renderAddedList();   // 追加ダイアログの一覧にも直した文を出す
    editingId = null;
    var vanished = isFilteredOut(ja, en);
    closeDialog(elEditDialog);
    // 直した文が検索から外れると、表からすっと消える。理由を言わないと
    //「編集したら文が消えた」に見える。
    if (vanished) flashStatus('直しました。' + whyHidden());
  }

  /** 上書きを捨てて収録の文へ戻す */
  function revertEdit() {
    var rec = editingId ? state.byId[editingId] : null;
    if (!rec || rec.added || !rec.edited) return;
    clearEdit(currentDeckId(), rec.id);
    rebuildKeepingView(refreshCurrentDeck);
    editingId = null;
    closeDialog(elEditDialog);
  }

  /**
   * 版の表示。
   *
   * 出すのは「いま読み込まれている index.html の版」。ここを app.js の
   * 数字にしていたせいで、index.html だけが古いまま（本体は新しい）のときに
   * 「build 30」と出て、それでいて画面には新しいものが何も無い、という
   * いちばん困る状態を作っていた。版ずれの帯も出なかった。
   *
   * 2 つが食い違っていたら、それ自体が「途中まで新しくなっている」しるしなので、
   * 黙らずに言う。
   */
  function htmlBuild() {
    var m = document.querySelector('meta[name="sunkan-build"]');
    return m ? trim(m.getAttribute('content')) : '';
  }

  function renderVersionLine() {
    if (!elAppVersion) return;
    var page = htmlBuild();
    elAppVersion.textContent = page || APP_VERSION;
    // update.js が突き合わせに使う。読む側と作る側で取り違えないよう属性で渡す
    elAppVersion.setAttribute('data-app-build', APP_VERSION);
    elAppVersion.setAttribute('data-page-build', page);
    if (page && page !== APP_VERSION) {
      elAppVersion.textContent = page + '（本体は ' + APP_VERSION + '）';
    }
  }

  /* ============================================================
   * 17d. データの持ち出し（バックアップ・CSV）
   *
   * 機種変更のときに手ぶらで移れるようにするための出口。
   * バックアップ（JSON）は同期と同じ形なので、読み込めば★も上書きも戻る。
   * CSV は Excel などで開くためのもので、いま開いているセットの文だけ。
   * ========================================================== */

  function setDataStatus(msg, isError) {
    if (!elDataStatus) return;
    elDataStatus.textContent = msg || '';
    if (isError) elDataStatus.setAttribute('data-error', 'true');
    else elDataStatus.removeAttribute('data-error');
  }

  /** 中身をファイルとして落とす。押しても何も起きない、を作らないため戻り値で返す */
  function downloadText(name, text, mime) {
    try {
      var blob = new window.Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      var url = window.URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      // click() の直後に外すと、ブラウザが download 属性を拾う前に消えてしまい、
      // ファイル名が "download" になる。片付けは少し置いてから。
      window.setTimeout(function () {
        window.URL.revokeObjectURL(url);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 1000);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** CSV の 1 マス。区切り・引用符・改行が入っていても壊れないように包む */
  function csvCell(v) {
    var t = str(v);
    if (/[",\r\n]/.test(t)) return '"' + t.replace(/"/g, '""') + '"';
    return t;
  }

  /**
   * いま開いているセットを CSV に。
   * 先頭に BOM を付ける。付けないと Excel が UTF-8 と見てくれず、
   * 日本語が文字化けして「開ける」と言った意味がなくなる。
   * 改行も CRLF にしておく（Excel はそちらを好む）。
   */
  function deckToCSV(records) {
    var rows = ['日本語,英語,メモ'];
    for (var i = 0; i < records.length; i++) {
      rows.push(csvCell(records[i].ja) + ',' + csvCell(records[i].en) + ',' + csvCell(records[i].note));
    }
    return '\uFEFF' + rows.join('\r\n') + '\r\n';
  }

  /**
   * ファイル名に使う部分。
   * 日本語のままだと、ブラウザによっては名前ごと捨てられて「download」という
   * 拡張子なしのファイルになる（Excel で開けなくなる）。確実に開けるほうを取り、
   * 英数字だけ残す。どのセットを書き出したかは、画面のほうで名指しする。
   */
  function safeName(name) {
    var t = str(name).replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '');
    return t ? t.replace(/ /g, '-') : '';   // 使えるものが無ければ空。代わりは呼ぶ側で決める
  }

  function todayStamp() {
    var d = new Date();
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate());
  }

  function exportBackup() {
    var sync = window.SUNKAN_SYNC;
    if (!sync || typeof sync.backupText !== 'function') {
      setDataStatus('この画面では書き出せません。', true);
      return;
    }

    // 写真は IndexedDB にあり、取り出すのが非同期。**先にまとめてから**書き出す。
    // ここを飛ばすと、書き出したファイルに写真だけ入っていない状態になる。
    var media = window.SUNKAN_MEDIA;
    if (media && typeof media.dump === 'function' && media.supported()) {
      setDataStatus('写真をまとめています…', false);
      media.dump().then(finishExport, function () { finishExport(null); });
      return;
    }
    finishExport(null);
  }

  function finishExport(mediaBag) {
    var sync = window.SUNKAN_SYNC;
    var text, name;
    try {
      text = sync.backupText(mediaBag);
      name = sync.backupName();
    } catch (e) {
      setDataStatus('書き出せませんでした（' + (e && e.message ? e.message : '理由不明') + '）。', true);
      return;
    }

    var photos = 0;
    if (mediaBag) {
      for (var k in mediaBag) { if (Object.prototype.hasOwnProperty.call(mediaBag, k)) photos++; }
    }
    if (downloadText(name, text, 'application/json')) {
      setDataStatus(name + ' を書き出しました' +
        (photos ? '（写真 ' + photos + ' 枚を含む）' : '') +
        '。新しい端末で「読み込む」を押してください。', false);
    } else {
      setDataStatus('書き出せませんでした。', true);
    }
  }

  /**
   * 読み込んだファイルを取り込む。
   * バックアップ（JSON）と、書き出した CSV / TSV の両方を受ける。
   * 見分けは中身でする。名前だけで決めると、拡張子の付かない端末で読めなくなる。
   */
  function importBackup(file) {
    var reader = new window.FileReader();
    reader.onload = function () {
      var text = str(reader.result);
      var head = text.replace(/^\uFEFF/, '').replace(/^\s+/, '');
      if (head.charAt(0) === '{' || head.charAt(0) === '[') importBackupJSON(text);
      else importTableFile(file.name, text);
    };
    reader.onerror = function () { setDataStatus('このファイルは読めませんでした。', true); };
    try {
      reader.readAsText(file, 'utf-8');
    } catch (e) {
      setDataStatus('このファイルは読めませんでした。', true);
    }
  }

  function importBackupJSON(text) {
    var sync = window.SUNKAN_SYNC;
    if (!sync || typeof sync.takeBackupText !== 'function') {
      setDataStatus('この画面では読み込めません。', true);
      return;
    }
    var r = sync.takeBackupText(text);
    setDataStatus(r.message, !r.ok);

    // 写真は IndexedDB へ。時間がかかるので、済んだら言い足す
    var media = window.SUNKAN_MEDIA;
    var bag = r.media;
    if (!bag || !media || typeof media.restore !== 'function' || !media.supported()) return;

    var want = 0;
    for (var k in bag) { if (Object.prototype.hasOwnProperty.call(bag, k)) want++; }
    if (!want) return;

    setDataStatus(r.message + '\n写真 ' + want + ' 枚を戻しています…', !r.ok);
    media.restore(bag).then(function (put) {
      setDataStatus(r.message + '\n写真を ' + put + ' 枚戻しました。', !r.ok);
      // 写真を持つのは場面だけになった（カードは build 69 で畳んだ）
      var phrase = window.SUNKAN_PHRASE;
      if (phrase && typeof phrase.reload === 'function') phrase.reload();
    }, function () {
      setDataStatus(r.message + '\n⚠ 写真は戻せませんでした。', true);
    });
  }

  /**
   * ファイル名からセット名を作る。拡張子と、こちらが付けた sunkan- と日付を落とす。
   * 端末によっては元の名前ではなく、中身のない id を渡してくることがある
   * （そのままだと 8f3a-… という名前のセットができる）。使えない名前は諦める。
   */
  function deckNameFromFile(fileName) {
    var n = str(fileName).replace(/\.[A-Za-z0-9]+$/, '');
    n = n.replace(/^sunkan-/, '').replace(/-\d{8}$/, '');
    n = trim(n);
    if (!n) return '読み込んだ表';
    if (/^[0-9a-fA-F-]{16,}$/.test(n)) return '読み込んだ表';   // id を渡された
    if (/^(download|untitled|file|document)$/i.test(n)) return '読み込んだ表';
    return n;
  }

  /**
   * 書き出した CSV / TSV を読み戻す。
   * 貼り付けの取り込みと同じ道（parseImportText）を通すので、
   * 引用符も改行もそこの決まりのまま扱える。
   */
  function importTableFile(fileName, text) {
    var clean = str(text).replace(/^\uFEFF/, '');
    var parsed = parseImportText(clean);
    if (!parsed.items.length) {
      setDataStatus('読み込める行がありませんでした。1 列目に日本語、2 列目に英語（カンマまたはタブ区切り）になっているか確かめてください。', true);
      return;
    }
    var name = deckNameFromFile(fileName);
    var result = addSentencesToNamedDeck(name, parsed.items);
    var msg = '「' + result.deckName + '」に ' + result.added + ' 文を読み込みました。';
    if (result.skipped) msg += '（同じ文 ' + result.skipped + ' 件は飛ばしました）';
    setDataStatus(msg, false);
  }

  /** メニューを開くたびに、右側の補足をいまの状態に合わせる */
  function refreshMenuHints() {
    renderVoiceNow();

    // 「ぜんぶ」が何を指すのかを、実際の数で言う。
    // 数を出さないと「このセットだけでは？」と迷わせる（実際そう聞かれた）。
    if (elBackupOutHint) {
      var parts = [];
      var decks = state.userDecks.length;
      if (decks) parts.push('自作セット ' + decks);
      try {
        var phrase = JSON.parse(window.localStorage.getItem('sunkan:phrase:items') || '[]');
        if (phrase.length) parts.push('場面 ' + phrase.length);
        var listen = JSON.parse(window.localStorage.getItem('sunkan:listen:items') || '[]');
        if (listen.length) parts.push('リスニング ' + listen.length);
        // 畳んだモード（カード・パラフレ帳）は**数に出さない**。画面に無いものを
        // 数えると「どこで見るのか」を探させる。**書き出しからは外していない**ので、
        // 前の端末で作ったぶんは「ぜんぶ」にそのまま入って持ち出せる。
      } catch (e) { /* 読めなければ数は出さない */ }
      elBackupOutHint.textContent = parts.length ? parts.join('・') + ' など ぜんぶ' : 'ぜんぶ';
    }

    if (elCsvHint) {
      elCsvHint.textContent = state.deck ? '「' + state.deck.name + '」だけ' : 'Excel などで開ける';
    }
    if (elMenuSyncHint) {
      var on = false, set = false;
      try {
        set = !!window.localStorage.getItem('sunkan:sync:gistId');
        on = window.localStorage.getItem('sunkan:sync:auto') === '1';
      } catch (e) { set = false; on = false; }
      elMenuSyncHint.textContent = !set ? 'まだ設定していません' : (on ? '自動 ON' : '自動 OFF');
    }
    setDataStatus('', false);
  }

  function exportCSV() {
    if (!state.deck || !state.records.length) {
      setDataStatus('書き出せるセットがありません。', true);
      return;
    }
    // セット名が日本語だけだと safeName は空になる。そのときは並び順で番号を振る。
    // 以前は 'sunkan' を返していたので、**日本語名のセットが全部 sunkan-sunkan-日付.csv** になり、
    // 2 つ書き出すとどちらがどちらか分からなかった。
    var slug = safeName(state.deck.name);
    if (!slug) {
      var all = allDecks(), at = 0;
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === state.deck.id) { at = i + 1; break; }
      }
      slug = 'set' + (at || 1);
    }
    var name = 'sunkan-' + slug + '-' + todayStamp() + '.csv';
    if (downloadText(name, deckToCSV(state.records), 'text/csv;charset=utf-8')) {
      setDataStatus('「' + state.deck.name + '」を ' + state.records.length + ' 行、'
        + name + ' に書き出しました。', false);
    } else {
      setDataStatus('書き出せませんでした。', true);
    }
  }

  /* ============================================================
   * 17e. 音声の設定（声を選ぶ）
   *
   * 入っている声は端末ごとに違うので、この設定は同期しない。
   * 覚えておくのは speech.js（声のことは 1 か所に閉じ込める約束）。
   * ========================================================== */

  function speechPortOrNull() {
    var p = window.SUNKAN_SPEECH;
    return (p && typeof p.voices === 'function') ? p : null;
  }

  /** 設定の「音声の設定」の右に、いま使っている声を出す */
  function renderVoiceNow() {
    if (!elVoiceNow) return;
    var port = speechPortOrNull();
    if (!port || !port.supported()) { elVoiceNow.textContent = '使えません'; return; }
    var name = port.voiceName();
    if (!name) { elVoiceNow.textContent = port.chosenVoice() ? '選んだ声が見つかりません' : 'おまかせ'; return; }
    var lang = port.voiceLang();
    elVoiceNow.textContent = port.chosenVoice() ? (name + (lang ? '（' + lang + '）' : '')) : (name + '（おまかせ）');
  }

  function renderVoiceList() {
    if (!elVoiceSelect) return;
    var port = speechPortOrNull();
    elVoiceSelect.innerHTML = '';

    var auto = document.createElement('option');
    auto.value = '';
    auto.textContent = 'おまかせ（英語の声を自動で選ぶ）';
    elVoiceSelect.appendChild(auto);

    var list = port ? port.voices() : [];
    for (var i = 0; i < list.length; i++) {
      var opt = document.createElement('option');
      opt.value = list[i].id;
      opt.textContent = list[i].name + (list[i].lang ? '（' + list[i].lang + '）' : '');
      elVoiceSelect.appendChild(opt);
    }
    elVoiceSelect.value = port ? port.chosenVoice() : '';
    // 選んだ声が入っていない端末では value が空に落ちる。おまかせに戻して見せる
    if (elVoiceSelect.value !== (port ? port.chosenVoice() : '')) elVoiceSelect.value = '';

    if (!port || !port.supported()) {
      elVoiceSelect.disabled = true;
      setVoiceStatus('この端末（このブラウザ）は読み上げに対応していません。', true);
    } else if (!list.length) {
      elVoiceSelect.disabled = true;
      setVoiceStatus('英語の声が見つかりません。端末の設定で英語の音声を入れると選べます。', true);
    } else {
      elVoiceSelect.disabled = false;
      setVoiceStatus('', false);
    }
  }

  function setVoiceStatus(msg, isError) {
    if (!elVoiceStatus) return;
    elVoiceStatus.textContent = msg || '';
    if (isError) elVoiceStatus.setAttribute('data-error', 'true');
    else elVoiceStatus.removeAttribute('data-error');
  }

  /* ============================================================
   * 18. ステータスバー
   * ========================================================== */

  function updateStatusBar() {
    if (!elStatusBar) return;
    if (state.flashTimer) {
      window.clearTimeout(state.flashTimer);
      state.flashTimer = null;
    }
    if (!allDecks().length) {
      elStatusBar.textContent = 'セットがありません。「＋追加」から新しいセットを作れます。';
      return;
    }
    if (!state.deck || !state.records.length) {
      elStatusBar.textContent = (state.deck ? state.deck.name + ' ・ ' : '') + '文がありません。';
      return;
    }
    var parts = [state.deck.name];
    parts.push('全 ' + state.records.length + ' 文');
    if (state.visibleCount !== state.records.length) {
      parts.push('表示中 ' + state.visibleCount + ' 文');
    }
    if (state.settings.starredOnly) parts.push('もう一度のみ');
    if (state.settings.levelFilter !== 'all') {
      parts.push(LEVEL_FILTER_LABELS[state.settings.levelFilter]);
    }
    if (state.shuffled) parts.push('シャッフル中');
    elStatusBar.textContent = parts.join(' ・ ');
  }

  /** 知らせを status に少しのあいだ出す。次の描画でふつうの件数に戻る */
  function flashStatus(msg) {
    if (!elStatusBar) return;
    if (state.flashTimer) {
      window.clearTimeout(state.flashTimer);
      state.flashTimer = null;
    }
    elStatusBar.textContent = msg;
    state.flashTimer = window.setTimeout(function () {
      state.flashTimer = null;
      updateStatusBar();
    }, FLASH_MS);
  }

  /* ============================================================
   * 19. 行のイベント（#rows へのイベント委譲）
   * ========================================================== */

  function recordFromEvent(target) {
    var li = target.closest ? target.closest('.row') : null;
    if (!li) return null;
    return state.byId[li.getAttribute('data-id')] || null;
  }

  /** 行の中の「どれくらい言えるか」を選んだとき */
  function onRowsChange(e) {
    var target = e.target;
    if (!target || !target.closest) return;
    var sel = target.closest('.row-level');
    if (!sel || !elRows.contains(sel)) return;
    var rec = recordFromEvent(sel);
    if (rec) pickLevel(rec, Number(sel.value));
  }

  function onRowsClick(e) {
    var target = e.target;
    if (!target || !target.closest) return;

    var speakBtn = target.closest('.row-speak');
    if (speakBtn && elRows.contains(speakBtn)) {
      var recS = recordFromEvent(speakBtn);
      if (recS) speakRecord(recS);
      return;
    }

    var starBtn = target.closest('.row-star');
    if (starBtn && elRows.contains(starBtn)) {
      var recT = recordFromEvent(starBtn);
      if (recT) toggleStar(recT);
      return;
    }

    var gapBtn = target.closest('.row-gap');
    if (gapBtn && elRows.contains(gapBtn)) {
      var recG = recordFromEvent(gapBtn);
      if (recG) openGapDialog(recG, gapBtn);
      return;
    }

    var editBtn = target.closest('.row-edit');
    if (editBtn && elRows.contains(editBtn)) {
      var recE = recordFromEvent(editBtn);
      if (recE) openEditDialog(recE, editBtn);
      return;
    }

    var delBtn = target.closest('.row-delete');
    if (delBtn && elRows.contains(delBtn)) {
      var recD = recordFromEvent(delBtn);
      if (recD) deleteAddedRecord(recD);
      return;
    }

    var mainBtn = target.closest('.row-main');
    if (mainBtn && elRows.contains(mainBtn)) {
      var recM = recordFromEvent(mainBtn);
      if (recM) toggleRow(recM);
    }
  }

  function toggleStar(rec) {
    var deckId = state.deck ? state.deck.id : '';
    var on = !isStarred(deckId, rec.id);
    setStar(deckId, rec.id, on);
    if (rec.el) {
      if (on) rec.el.classList.add('is-starred');
      else rec.el.classList.remove('is-starred');
    }
    if (rec.starEl) {
      rec.starEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      rec.starEl.setAttribute('aria-label', on ? '「もう一度」から外す' : '「もう一度」に入れる');
    }
    if (on) {
      // ↻「もう一度」が、この画面での「言えなかった」。
      // 段階の欄は既定が「まだ」なので、**まだ の行では「まだ」を選べない**
      //（同じ値を選び直すことになり、change が起きない）。
      // 言えなかったことを記録できる操作はここしか無いので、ここで採点する。
      // 知らせは出さない。↻ の答えはいつも「今日」で、言うことが無い。
      recordReview(deckId, rec.id, 0);
      renderLevelFilter();   // 「今日やるぶん」の件数は増える
    }
    if (state.settings.starredOnly) applyFilter();
    // ふだんは「今日やるぶん」で絞っていても見た目は変わらない（今日の文を
    // 「もう一度」にしても今日のままなので）。効くのは日付が変わる直前だけ
    // ——23:55 に押すと 10 分後は明日になり、その行は今日のぶんから外れる。
    else if (state.settings.levelFilter === 'due') applyFilter();
  }

  /**
   * 一覧から選んだものを入れる。
   * 絞り込み中だと、付けた瞬間にその行が消えることがある。黙って消えると
   * 「どこへ行った」になるので、何に変えたかを知らせてから消す。
   */
  function pickLevel(rec, v) {
    var deckId = currentDeckId();
    if (LEVELS.indexOf(v) < 0) v = 0;
    if (v === levelOf(deckId, rec.id)) return;
    setLevel(deckId, rec.id, v);
    // 選んだことがそのまま自己採点。次にいつ出すかはここで決まる
    var when = recordReview(deckId, rec.id, v);
    renderLevel(rec);
    renderLevelFilter();

    var filter = state.settings.levelFilter;
    var stays = true;
    if (filter !== 'all') {
      stays = filterMatches(filter, deckId, rec.id, v);
      applyFilter();
    }
    // 予定が動いたことは必ず出す。出さないと、何が起きたのか分からないまま
    // 間隔だけが伸びていく（忘却曲線がユーザーから見えなくなる）
    flashStatus((v ? v + '% にしました。' : 'まだ にしました。')
      + (when ? '次は ' + when + '。' : '')
      + (stays ? '' : whyHidden()));
  }

  /* ============================================================
   * 20. キーボード（MacBook）
   * ========================================================== */

  function onKeyDown(e) {
    if (e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // ほかのモードを開いている間は表が画面に無い。キー操作はそちらに任せる。
    if (docEl.getAttribute('data-mode') !== 'drill') return;

    var target = e.target;
    var typing = isTypingTarget(target);

    // Escape: 検索を消して外す
    if (e.key === 'Escape') {
      if (elSearch && (target === elSearch || (!anyDialogOpen() && state.query))) {
        e.preventDefault();
        clearSearch(true);
      }
      return;
    }

    // '/' で検索へ（入力中は無視）
    if (e.key === '/' && !typing && !anyDialogOpen()) {
      e.preventDefault();
      if (elSearch) { elSearch.focus(); elSearch.select(); }
      return;
    }

    if (typing || anyDialogOpen()) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        moveCurrent(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        moveCurrent(-1);
        break;
      case ' ':
      case 'Spacebar':
      case 'Enter': {
        // 行ボタン・モードタブにフォーカスがあるときはブラウザの click に任せる（二重発火を防ぐ）
        var active = document.activeElement;
        if (active && active.closest) {
          if (active.closest('.row-main') && elRows.contains(active)) return;
          if (active.closest('.mode-tabs')) return;
        }
        var rec = currentRecord();
        if (rec) {
          e.preventDefault();
          toggleRow(rec);
        }
        break;
      }
      case 'a':
      case 'A':
        e.preventDefault();
        setAllRevealed(!anyRevealed());
        break;
      case 's':
      case 'S': {
        var recS = currentRecord();
        if (recS) {
          e.preventDefault();
          toggleStar(recS);
        }
        break;
      }
      default:
        break;
    }
  }

  /* ============================================================
   * 21. ダイアログ（<dialog> が無い環境でも壊れない）
   * ========================================================== */

  function openDialog(dialog, invoker) {
    if (!dialog) return;
    state.lastFocus = invoker || document.activeElement;
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return;
      } catch (e) { /* すでに open のときなど */ }
    }
    dialog.setAttribute('open', '');
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      try {
        dialog.close();
      } catch (e) {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
    restoreFocus();
  }

  function restoreFocus() {
    var el = state.lastFocus;
    state.lastFocus = null;
    if (el && el.focus && document.contains(el)) {
      try { el.focus(); } catch (e) { /* 無視 */ }
    }
  }

  /* ============================================================
   * 22. 取り込みダイアログ
   * ========================================================== */

  var lastParsed = null;

  function updateImportPreview() {
    if (!elImportPreview) return;
    var text = elImportText ? elImportText.value : '';
    if (!trim(text)) {
      lastParsed = null;
      elImportPreview.textContent = '';
      return;
    }
    var parsed = parseImportText(text);
    lastParsed = parsed;

    if (!parsed.items.length) {
      elImportPreview.textContent = parsed.format === 'block'
        ? '読み込める組がありません。JA: と EN: の両方が埋まっているか確認してください。'
        : '読み込める行がありません。1 列目に日本語、2 列目に英語（タブまたはカンマ区切り）になっているか確認してください。';
      return;
    }

    var targetId = elImportTarget ? trim(elImportTarget.value) : '';
    var targetDeck = targetId ? findDeck(targetId) : null;

    // 中身に「# セット: 〜」があれば、名前の欄に入れておく（新しく作るときだけ）
    if (!targetDeck && parsed.deckName && elImportName && !trim(elImportName.value)) {
      elImportName.value = parsed.deckName;
    }

    var first = parsed.items[0];
    var head = first.ja + ' / ' + first.en;
    if (head.length > 40) head = head.slice(0, 40) + '…';

    var unit = parsed.format === 'block' ? ' 組' : ' 行';
    // どこに入るのかを先に言う。押すまで分からないのがいちばん困る
    var where = targetDeck ? '「' + targetDeck.name + '」に ' : '';
    var msg = where + parsed.items.length + unit + 'を読み込めます（最初の1文: ' + head + '）';
    var extra = [];
    if (parsed.format === 'block') {
      extra.push('JA: EN: の書き方');
      // 単語カードの PDF をそのまま入れたときは、何が起きたのかを言う
      if (parsed.fromExample) extra.push(parsed.fromExample + ' 組は例文を出題に使用');
      if (parsed.skipped) extra.push(parsed.skipped + ' 組は文がそろわないため除外');
    } else {
      extra.push(parsed.delimiter === '\t' ? 'タブ区切り' : 'カンマ区切り');
      if (parsed.headerDropped) extra.push('見出し行は除外');
      if (parsed.skipped) extra.push(parsed.skipped + ' 行は列が足りないため除外');
    }
    msg += '［' + extra.join(' / ') + '］';
    elImportPreview.textContent = msg;
  }

  var runImportPreview = debounce(updateImportPreview, PREVIEW_DEBOUNCE);

  function defaultDeckName() {
    return '自作セット ' + (state.userDecks.length + 1);
  }

  /**
   * 「入れ先」の選択肢を作る。
   *
   * **いま開いているセットを初期値にする。** 毎回 新しいセットを作らせると、
   * 少し足したいだけでもセットが増えていって続かない。
   */
  function renderImportTarget() {
    if (!elImportTarget) return;
    var keep = elImportTarget.value;
    while (elImportTarget.firstChild) elImportTarget.removeChild(elImportTarget.firstChild);

    var fresh = document.createElement('option');
    fresh.value = '';
    fresh.textContent = '＋ 新しいセットを作る';
    elImportTarget.appendChild(fresh);

    function addGroup(label, decks) {
      if (!decks.length) return;
      var group = document.createElement('optgroup');
      group.label = label;
      for (var i = 0; i < decks.length; i++) {
        var opt = document.createElement('option');
        opt.value = decks[i].id;
        opt.textContent = decks[i].name;   // textContent で XSS を避ける
        group.appendChild(opt);
      }
      elImportTarget.appendChild(group);
    }
    addGroup('自作セット', state.userDecks);
    addGroup('収録セット', state.builtinDecks);

    // 前に選んでいたものが残っていればそのまま、無ければいま開いているセット。
    // ただし**収録セットは初期値にしない**。読み込んだものが収録の 360 文に
    // 混ざるのは、まず望んだ動きではない（選べばもちろん足せる）。
    var want = (keep && findDeck(keep)) ? keep : currentDeckId();
    elImportTarget.value = isUserDeck(want) ? want : '';
    syncImportTargetField();
  }

  /** 新しいセットを選んだときだけ、名前の欄を出す */
  function syncImportTargetField() {
    if (!elImportNameField) return;
    var makingNew = !(elImportTarget && elImportTarget.value);
    elImportNameField.hidden = !makingNew;
  }

  function saveImportedDeck() {
    var text = elImportText ? elImportText.value : '';
    var parsed = parseImportText(text);
    var typedName = trim(elImportName ? elImportName.value : '');

    if (!parsed.items.length) {
      // 名前**だけ**入れて「読み込む」を押した＝空のセットを作りたい、と受け取る。
      // ここで何も作らずに終わると、名前を付けたのに何も起きない行き止まりになる。
      if (typedName && !trim(text)) {
        createEmptyDeck(typedName);
        if (elImportName) elImportName.value = '';
        if (elImportPreview) elImportPreview.textContent = '';
        closeDialog(elDataDialog);
        return;
      }
      // 貼った中身があるのに 1 行も読めなかったときは、空のセットを作って
      // 閉じてはいけない。貼ったものが黙って捨てられたように見える。
      if (elImportPreview) {
        elImportPreview.textContent = (parsed.format === 'block'
          ? '読み込める組がありません。JA: と EN: の両方が埋まっているか確認してください。'
          : '読み込める行がありません。1 列目に日本語、2 列目に英語（タブまたはカンマ区切り）になっているか確認してください。')
          + ' 空のセットを作りたいときは、貼り付けた文字を消してから、上の「セット名」に名前を入れて「読み込む」を押してください。';
      }
      return;
    }

    // --- すでにあるセットに足す ---
    var targetId = elImportTarget ? trim(elImportTarget.value) : '';
    if (targetId && findDeck(targetId)) {
      var r = addSentencesToDeckId(targetId, parsed.items);
      selectDeck(targetId);
      if (elImportText) elImportText.value = '';
      if (elImportPreview) elImportPreview.textContent = '';
      closeDialog(elDataDialog);
      flashStatus('「' + r.deckName + '」に ' + r.added + ' 文足しました' +
        (r.skipped ? '（' + r.skipped + ' 文は同じものなので飛ばしました）' : '') + '。');
      return;
    }

    // --- 新しいセットを作る ---
    var name = typedName || trim(parsed.deckName);
    if (!name) name = defaultDeckName();

    var deck = {
      id: makeUserDeckId(),
      name: name,
      description: '',
      items: parsed.items.map(function (it) {
        return { ja: it.ja, en: it.en, note: it.note || '' };
      })
    };

    state.userDecks.push(deck);
    var ok = saveUserDecks();

    renderDeckSelect();
    renderDeckManageList();
    selectDeck(deck.id);

    if (elImportText) elImportText.value = '';
    if (elImportName) elImportName.value = '';
    if (elImportPreview) {
      elImportPreview.textContent = ok === false
        ? '読み込みました（この端末には保存できませんでした）。'
        : '';
    }
    closeDialog(elDataDialog);
  }

  /** 自作セットの一覧（名前・件数・削除ボタン） */
  function renderDeckManageList() {
    if (!elDeckManageList) return;
    while (elDeckManageList.firstChild) elDeckManageList.removeChild(elDeckManageList.firstChild);

    if (!state.userDecks.length) {
      var li0 = document.createElement('li');
      li0.className = 'deck-manage-empty';
      li0.textContent = 'まだありません。';
      elDeckManageList.appendChild(li0);
      return;
    }

    for (var i = 0; i < state.userDecks.length; i++) {
      var deck = state.userDecks[i];
      var li = document.createElement('li');
      li.className = 'deck-manage-item';
      li.setAttribute('data-deck-id', deck.id);

      var nameSpan = document.createElement('span');
      nameSpan.className = 'deck-manage-name';
      nameSpan.textContent = deck.name;

      var countSpan = document.createElement('span');
      countSpan.className = 'deck-manage-count';
      countSpan.textContent = deck.items.length + ' 文';

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn--ghost deck-manage-delete';
      del.textContent = '削除';
      del.setAttribute('data-deck-id', deck.id);
      del.setAttribute('aria-label', deck.name + ' を削除');

      li.appendChild(nameSpan);
      li.appendChild(countSpan);
      li.appendChild(del);
      elDeckManageList.appendChild(li);
    }
  }

  function deleteUserDeck(deckId) {
    var idx = -1, i;
    for (i = 0; i < state.userDecks.length; i++) {
      if (state.userDecks[i].id === deckId) { idx = i; break; }
    }
    if (idx < 0) return;

    var name = state.userDecks[idx].name;
    if (!window.confirm('「' + name + '」を削除します。よろしいですか？')) return;

    state.userDecks.splice(idx, 1);
    saveUserDecks();
    noteDelete('deck:' + deckId);

    // ★のデータも一緒に片付ける
    if (state.stars[deckId]) {
      delete state.stars[deckId];
      saveStars();
    }
    if (state.levels[deckId]) {
      delete state.levels[deckId];
      saveLevels();
    }
    if (state.drillSrs[deckId]) {
      delete state.drillSrs[deckId];
      saveDrillSrs();
    }
    if (state.gaps[deckId]) {
      delete state.gaps[deckId];
      saveGaps();
    }

    // このセットに足した文も、書き換えた文の上書きも一緒に片付ける
    if (state.added[deckId]) {
      delete state.added[deckId];
      saveAdded();
    }
    if (state.edits[deckId]) {
      delete state.edits[deckId];
      saveEdits();
    }

    renderDeckSelect();
    renderDeckManageList();

    if (state.deck && state.deck.id === deckId) {
      // 消したのが今のセットなら、収録セットの先頭に戻る
      var fallback = state.builtinDecks.length ? state.builtinDecks[0]
        : (state.userDecks.length ? state.userDecks[0] : null);
      selectDeck(fallback ? fallback.id : '');
      if (!fallback) {
        state.deck = null;
        state.records = [];
        state.order = [];
        state.byId = {};
        renderRows();
        applyFilter();
      }
    }
    updateStatusBar();
  }

  /** 今のセットを TSV でクリップボードへ */
  function exportCurrentDeck() {
    if (!state.deck || !state.records.length) {
      if (elImportPreview) elImportPreview.textContent = 'コピーできるセットがありません。';
      return;
    }
    // 表示されている全行（＝収録分＋自分で足した分）をそのまま書き出す
    var tsv = itemsToTSV(state.records);
    var rowCount = state.records.length;

    function done(ok) {
      if (!elImportPreview) return;
      elImportPreview.textContent = ok
        ? state.deck.name + ' を TSV でコピーしました（' + rowCount + ' 行）。'
        : 'コピーできませんでした。テキストを手動で選択してコピーしてください。';
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(tsv).then(function () {
        done(true);
      }, function () {
        done(legacyCopy(tsv));
      });
      return;
    }
    done(legacyCopy(tsv));
  }

  /** execCommand('copy') による古い環境向けのコピー */
  function legacyCopy(text) {
    var host = document.querySelector('dialog[open]') || document.body;
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    host.appendChild(ta);
    var ok = false;
    try {
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    if (ta.parentNode) ta.parentNode.removeChild(ta);
    return ok;
  }

  /* ============================================================
   * 23. 設定ダイアログ
   * ========================================================== */

  function syncSettingsForm() {
    var radios = document.querySelectorAll('input[name="mask-style"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = (radios[i].value === state.settings.maskStyle);
    }
    if (elOptAutoHide) elOptAutoHide.checked = state.settings.autoHide;
    if (elOptHideJa) elOptHideJa.checked = (state.settings.direction === 'en-ja');
    if (elOptStarredOnly) elOptStarredOnly.checked = state.settings.starredOnly;
    if (elOptAutoSpeak) {
      elOptAutoSpeak.checked = state.settings.autoSpeak;
      // 読み上げできない環境では触らせない。押せないだけだと理由が分からないので、下に書く
      elOptAutoSpeak.disabled = !state.speechOK;
    }
    if (elOptAutoSpeakNote) elOptAutoSpeakNote.hidden = state.speechOK;
    if (elOptAiVoice) elOptAiVoice.checked = !!state.settings.aiVoice;

    if (elOptFontSize) elOptFontSize.value = String(state.settings.fontSize);
    if (elOptFontOut) elOptFontOut.textContent = FONT_LABELS[state.settings.fontSize] || '標準';
  }

  function onMaskChange(e) {
    var v = inList(e.target.value, MASK_STYLES, null);
    if (!v) return;
    state.settings.maskStyle = v;
    docEl.setAttribute('data-mask', v);
    saveSettings();
  }

  function onFontChange() {
    var v = clampInt(elOptFontSize.value, 0, 4, 2);
    state.settings.fontSize = v;
    docEl.setAttribute('data-font', String(v));
    if (elOptFontOut) elOptFontOut.textContent = FONT_LABELS[v] || '標準';
    saveSettings();
  }

  function onAutoHideChange() {
    state.settings.autoHide = !!elOptAutoHide.checked;
    saveSettings();
  }

  function onHideJaChange() {
    state.settings.direction = elOptHideJa.checked ? 'en-ja' : 'ja-en';
    docEl.setAttribute('data-direction', state.settings.direction);
    syncToggleAllButton();
    saveSettings();
  }

  function onStarredOnlyChange() {
    state.settings.starredOnly = !!elOptStarredOnly.checked;
    saveSettings();
    applyFilter();
  }

  function onAutoSpeakChange() {
    state.settings.autoSpeak = !!elOptAutoSpeak.checked;
    saveSettings();
  }

  /** AI の音声の入／切。リスニングと同じ設定なので、あちらにも効く */
  function onAiVoiceChange() {
    state.settings.aiVoice = !!elOptAiVoice.checked;
    saveSettings();
    refreshAudioMarks();
    if (!state.settings.aiVoice) { flashStatus('端末の声に戻しました。'); return; }
    if (!audioStore()) {
      flashStatus('この端末では音をしまえないので、AI の音声は使えません。');
      state.settings.aiVoice = false;
      saveSettings();
      if (elOptAiVoice) elOptAiVoice.checked = false;
      return;
    }
    if (!ttsPort()) {
      flashStatus('AI の音声には置き場が要ります。⚙ → 同期の設定 で URL と合言葉を入れ、置き場に AI をつないでください。');
      return;
    }
    flashStatus('AI の音声にしました。見えている文のぶんを、いま用意します。');
    window.setTimeout(prefetchAudio, 300);
  }

  /* ============================================================
   * 24. イベント登録
   * ========================================================== */

  /**
   * 入力欄の Enter を止める。
   * **Enter では追加も保存もしない。** 日本語を変換して確定するときの Enter で
   * 勝手に追加されるのが、入れている途中でいちばん邪魔だったため。
   * preventDefault だけは残す（ダイアログの中は <form method="dialog"> なので、
   * そのままだと Enter で黙って閉じて、書いたものが消える）。
   */
  function blockEnter(input) {
    if (!input || !input.addEventListener) return;
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
    });
  }

  function bindEvents() {
    if (elRows) elRows.addEventListener('click', onRowsClick);
    if (elRows) elRows.addEventListener('change', onRowsChange);

    if (elToggleAll) {
      elToggleAll.addEventListener('click', function () {
        setAllRevealed(!anyRevealed());
      });
    }

    if (elShuffle) elShuffle.addEventListener('click', toggleShuffle);

    if (elSearch) {
      elSearch.addEventListener('input', runSearch);
      elSearch.addEventListener('search', runSearch); // type="search" の × ボタン
    }
    if (elSearchClear) {
      elSearchClear.addEventListener('click', function () {
        clearSearch(false);
        if (elSearch) elSearch.focus();
      });
    }

    if (elDeckSelect) {
      elDeckSelect.addEventListener('change', function () {
        if (!elDeckSelect.value) return;
        selectDeck(elDeckSelect.value);
      });
    }

    if (elLevelFilter) {
      elLevelFilter.addEventListener('change', function () {
        var v = inList(str(elLevelFilter.value), LEVEL_FILTERS, 'all');
        state.settings.levelFilter = v;
        saveSettings();
        applyFilter();   // 中で件数の表示まで直る
      });
    }

    document.addEventListener('keydown', onKeyDown);

    // --- 追加ダイアログ ---
    function openAddDialog(invoker) {
      prepareAddDialog();
      openDialog(elAddDialog, invoker);
      if (elAddJa) elAddJa.focus();
    }
    if (elBtnAdd) {
      elBtnAdd.addEventListener('click', function () { openAddDialog(elBtnAdd); });
    }
    if (elBtnAddRow) {
      elBtnAddRow.addEventListener('click', function () { openAddDialog(elBtnAddRow); });
    }
    if (elAddSave) elAddSave.addEventListener('click', submitAddSentence);
    if (elAddClose) elAddClose.addEventListener('click', function () { closeDialog(elAddDialog); });

    // Enter では追加しない（blockEnter の説明を見てください）。追加はボタンだけ。
    blockEnter(elAddJa);
    blockEnter(elAddEn);
    blockEnter(elAddNote);
    if (elNewDeck) elNewDeck.addEventListener('click', submitNewDeck);
    blockEnter(elNewDeckName);
    if (elAddedList) {
      elAddedList.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.added-delete') : null;
        if (!btn) return;
        var ja = btn.getAttribute('data-ja');
        var en = btn.getAttribute('data-en');
        if (!window.confirm('「' + ja + '」を削除します。よろしいですか？')) return;
        removeAddedSentence(currentDeckId(), ja, en);
        rebuildKeepingView(refreshCurrentDeck);
        renderAddedList();
        setAddStatus('削除しました。', false);
      });
    }

    // --- 編集ダイアログ ---
    if (elEditSave) elEditSave.addEventListener('click', submitEditSentence);
    if (elEditRevert) elEditRevert.addEventListener('click', revertEdit);
    if (elEditClose) {
      elEditClose.addEventListener('click', function () { closeDialog(elEditDialog); });
    }
    // ここも Enter では保存しない。保存は「保存する」ボタンだけ。
    blockEnter(elEditJa);
    blockEnter(elEditEn);
    blockEnter(elEditNote);
    if (elEditDialog) {
      // Esc で閉じたときに編集中の行を残さない（次に開いた行と取り違える）。
      // close は少し遅れて届くので、その間に別の行の ✎ を押されていたら消さない
      // （消すと開いたばかりの行を見失って「見つかりません」になる）。
      elEditDialog.addEventListener('close', function () {
        if (!elEditDialog.open) editingId = null;
      });
    }

    // --- データダイアログ ---
    function openDataDialog(from) {
      closeDialog(elAddDialog);   // 追加ダイアログの中から開かれることもある
      renderDeckManageList();
      renderImportTarget();       // セットは増えているかもしれないので毎回作り直す
      updateImportPreview();
      openDialog(elDataDialog, from);

      // いちばん上（入れ先）から見せる。中ほどの欄に焦点を当てると、
      // ダイアログがそこまでスクロールした状態で開き、**入れ先を見落とす**。
      if (elDataDialog) elDataDialog.scrollTop = 0;
      if (elImportTarget) elImportTarget.focus();
    }

    if (elBtnData) {
      elBtnData.addEventListener('click', function () { openDataDialog(elBtnData); });
    }
    // ヘッダーからも直に開ける。カードでは「PDF から」が最初の画面に出ているのに、
    // こちらだけ ＋追加 の 2 階層下にあると、同じ機能があると気づけない。
    if (elBtnDrillImport) {
      elBtnDrillImport.addEventListener('click', function () { openDataDialog(elBtnDrillImport); });
    }
    if (elImportTarget) {
      elImportTarget.addEventListener('change', function () {
        syncImportTargetField();
        updateImportPreview();     // 「どこに入るか」の言い方が変わる
      });
    }
    if (elImportCancel) {
      elImportCancel.addEventListener('click', function () { closeDialog(elDataDialog); });
    }
    if (elImportSave) {
      elImportSave.addEventListener('click', saveImportedDeck);
    }
    if (elImportText) {
      elImportText.addEventListener('input', runImportPreview);
      elImportText.addEventListener('paste', function () { setTimeout(updateImportPreview, 0); });
    }
    if (elExport) {
      elExport.addEventListener('click', exportCurrentDeck);
    }
    if (elDeckManageList) {
      elDeckManageList.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.deck-manage-delete') : null;
        if (!btn) return;
        e.preventDefault();
        deleteUserDeck(btn.getAttribute('data-deck-id'));
      });
    }

    // --- 設定ダイアログ ---
    if (elBtnSettings) {
      elBtnSettings.addEventListener('click', function () {
        syncSettingsForm();
        openDialog(elSettingsDialog, elBtnSettings);
      });
    }
    if (elSettingsClose) {
      elSettingsClose.addEventListener('click', function () { closeDialog(elSettingsDialog); });
    }

    var radios = document.querySelectorAll('input[name="mask-style"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].addEventListener('change', onMaskChange);
    }
    if (elOptFontSize) {
      elOptFontSize.addEventListener('input', onFontChange);
      elOptFontSize.addEventListener('change', onFontChange);
    }
    if (elOptAutoHide) elOptAutoHide.addEventListener('change', onAutoHideChange);
    if (elOptHideJa) elOptHideJa.addEventListener('change', onHideJaChange);
    if (elOptStarredOnly) elOptStarredOnly.addEventListener('change', onStarredOnlyChange);
    if (elOptAutoSpeak) elOptAutoSpeak.addEventListener('change', onAutoSpeakChange);
    if (elOptAiVoice) {
      // **押した指の中で**音を目覚めさせる（iOS 対策）
      elOptAiVoice.addEventListener('click', function () { wakeAudio(); });
      elOptAiVoice.addEventListener('change', onAiVoiceChange);
    }

    // --- メニュー ---
    if (elMenuOpen) {
      elMenuOpen.addEventListener('click', function () {
        refreshMenuHints();
        openDialog(elMenuDialog, elMenuOpen);
      });
    }
    if (elMenuClose) {
      elMenuClose.addEventListener('click', function () { closeDialog(elMenuDialog); });
    }
    if (elMenuSync) {
      elMenuSync.addEventListener('click', function () {
        // 同期の設定はもともと ⚙ の中にある。同じ扉をここからも開けるようにする
        var open = $('btn-sync-open');
        closeDialog(elMenuDialog);
        if (open) open.click();
        else setDataStatus('同期の設定を開けませんでした。', true);
      });
    }

    // --- つまずいた所 ---
    if (elGapWords) {
      elGapWords.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('.gap-word') : null;
        if (b && elGapWords.contains(b)) toggleGapWord(b);
      });
    }
    if (elGapClose) elGapClose.addEventListener('click', function () { closeDialog(elGapDialog); });
    if (elGapClear) elGapClear.addEventListener('click', clearGapWords);
    if (elGapDialog) {
      elGapDialog.addEventListener('close', function () {
        if (!elGapDialog.open) gapEditingId = null;
      });
    }
    if (elGapsOpen) {
      elGapsOpen.addEventListener('click', function () {
        closeDialog(elMenuDialog);   // シートを重ねない
        openGapsDialog(elMenuOpen);
      });
    }
    if (elGapsClose) elGapsClose.addEventListener('click', function () { closeDialog(elGapsDialog); });

    // --- データの持ち出し ---
    if (elBackupOut) elBackupOut.addEventListener('click', exportBackup);
    if (elBackupIn && elBackupFile) {
      elBackupIn.addEventListener('click', function () { elBackupFile.click(); });
      elBackupFile.addEventListener('change', function () {
        var f = elBackupFile.files && elBackupFile.files[0];
        elBackupFile.value = '';   // 同じファイルを選び直せるように
        if (f) importBackup(f);
      });
    }
    if (elCsvOut) elCsvOut.addEventListener('click', exportCSV);

    // --- 音声の設定 ---
    if (elVoiceOpen) {
      elVoiceOpen.addEventListener('click', function () {
        renderVoiceList();
        closeDialog(elMenuDialog);   // シートを重ねない
        openDialog(elVoiceDialog, elMenuOpen);
      });
    }
    if (elVoiceSelect) {
      elVoiceSelect.addEventListener('change', function () {
        var port = speechPortOrNull();
        if (!port) return;
        port.setVoice(elVoiceSelect.value);
        renderVoiceNow();
        setVoiceStatus(elVoiceSelect.value ? 'この声にしました。「聞いてみる」で確かめられます。'
                                           : 'おまかせに戻しました。', false);
      });
    }
    if (elVoiceTest) {
      // タップから同期で呼ぶ（あいだに何か挟むと iOS で鳴らない）
      elVoiceTest.addEventListener('click', function () {
        var port = speechPortOrNull();
        if (!port || !port.supported()) { setVoiceStatus('この端末では読み上げが使えません。', true); return; }
        port.speak('This is how the English will sound.');
        setVoiceStatus('鳴らしています…', false);
      });
    }
    if (elVoiceClose) {
      elVoiceClose.addEventListener('click', function () {
        var port = speechPortOrNull();
        if (port) port.cancel();   // 試し聞きを持ち越さない
        closeDialog(elVoiceDialog);
      });
    }

    // 古い一式が居座って更新が届かないときの逃げ道。update.js が実際の始末をする
    if (elForceUpdate) {
      elForceUpdate.addEventListener('click', function () {
        var u = window.SUNKAN_UPDATE;
        if (!u || typeof u.force !== 'function') {
          if (elForceUpdateStatus) elForceUpdateStatus.textContent = 'この画面では使えません。';
          return;
        }
        elForceUpdate.disabled = true;
        if (elForceUpdateStatus) elForceUpdateStatus.textContent = '新しくしています…';
        u.force();
      });
    }

    // Esc などで閉じたときもフォーカスを戻す
    [elDataDialog, elSettingsDialog, elEditDialog, elVoiceDialog, elMenuDialog,
     elGapDialog, elGapsDialog].forEach(function (d) {
      if (!d) return;
      d.addEventListener('close', restoreFocus);
      d.addEventListener('cancel', function () { /* 既定の閉じる動作に任せる */ });
    });
  }

  /* ============================================================
   * 25. 外から使う口（パラフレ帳のためだけに開けてある）
   *     ここ以外から app.js の中身は触らせない。
   * ========================================================== */

  /**
   * 名前でセットを探し（無ければ作って開き）、{ja,en,note} を足す。
   * 足し方は「＋追加」と同じ（sunkan:added 行き）なので、元データは無傷のまま。
   */
  /**
   * すでにあるセットに足す。**収録セットにも足せる**
   * （`sunkan:added` に積むだけなので、元データは無傷のまま）。
   */
  function addSentencesToDeckId(deckId, items) {
    var result = { added: 0, skipped: 0, deckId: '', deckName: '' };
    var deck = findDeck(deckId);
    if (!deck) return result;

    result.deckId = deck.id;
    result.deckName = deck.name;

    items = items || [];
    for (var i = 0; i < items.length; i++) {
      var ja = trim(items[i].ja);
      var en = trim(items[i].en);
      if (!ja || !en) { result.skipped++; continue; }
      if (addSentence(deck.id, ja, en, trim(items[i].note))) result.added++;
      else result.skipped++;   // 同じ文がすでにある
    }

    if (result.added) {
      rebuildKeepingView(refreshCurrentDeck);
      renderAddedList();
      renderDeckManageList();
      updateStatusBar();
    }
    return result;
  }

  function addSentencesToNamedDeck(deckName, items) {
    var name = trim(deckName) || 'パラフレ帳';
    var deck = null, i;

    for (i = 0; i < state.userDecks.length; i++) {
      if (state.userDecks[i].name === name) { deck = state.userDecks[i]; break; }
    }
    if (!deck) deck = createEmptyDeck(name);   // 作ったセットはそのまま開く
    return addSentencesToDeckId(deck.id, items);
  }

  /** 貼り付けテキストを行×列に割る（TSV / CSV 自動判定。空行は落とす） */
  function splitTable(text) {
    var src = str(text).replace(/^\uFEFF/, '');
    var out = { rows: [], delimiter: '\t' };
    if (!trim(src)) return out;

    out.delimiter = detectDelimiter(src);
    var rows = parseDelimited(src, out.delimiter);
    for (var i = 0; i < rows.length; i++) {
      var cells = [], nonEmpty = 0;
      for (var j = 0; j < rows[i].length; j++) {
        var cell = trim(rows[i][j]);
        cells.push(cell);
        if (cell) nonEmpty++;
      }
      if (!nonEmpty) continue;
      out.rows.push(cells);
    }
    return out;
  }

  /**
   * localStorage を読み直して画面を作り直す（同期で中身が入れ替わったとき用）。
   * 開いているセットは、まだ在れば開いたままにする。
   */
  function reloadFromStorage() {
    // 同期は裏で走る。表を作り直すと、開いていた行の答えが読んでいる最中に
    // 消えてしまうので、開いている行・見ている行・並べ方・見ている位置は
    // rebuildKeepingView に預けて元に戻す。
    rebuildKeepingView(function () {
      loadStars();
      loadLevels();
      loadDrillSrs();
      loadGaps();
      loadAdded();
      loadEdits();
      state.userDecks = loadUserDecks();

      renderDeckSelect();
      renderDeckManageList();
      renderAddedList();

      var keep = state.deck ? state.deck.id : state.settings.deckId;
      selectDeck(keep, { persist: false });
    });
  }

  window.SUNKAN_DRILL = {
    /** AI の音声を使うか。**瞬間英作文とリスニングで同じ 1 つの設定**を見る
        （モードごとに別だと、片方で入れたのにもう片方が切のままになる） */
    aiVoice: function () { return !!state.settings.aiVoice; },
    /** 入／切を変える。変えた側の画面は自分で描き直すこと */
    setAiVoice: function (on) {
      state.settings.aiVoice = !!on;
      saveSettings();
      if (elOptAiVoice) elOptAiVoice.checked = !!on;
      refreshAudioMarks();
      if (on) window.setTimeout(prefetchAudio, 300);
    },
    addSentences: addSentencesToNamedDeck,
    splitTable: splitTable,

    /** セットの一覧 `[{id, name, count}]`。取り込みの「入れ先」を作るのに使う */
    decks: function () {
      var list = allDecks(), out = [];
      for (var i = 0; i < list.length; i++) {
        out.push({
          id: list[i].id,
          name: list[i].name,
          count: buildRecords(list[i]).length
        });
      }
      return out;
    },

    /** そのセットの文 `{name, items:[{ja,en,note}]}`（足した文・直した文を当てたあと） */
    sentencesOf: function (deckId) {
      var deck = findDeck(deckId);
      if (!deck) return { name: '', items: [] };
      var recs = buildRecords(deck), out = [];
      for (var i = 0; i < recs.length; i++) {
        out.push({ ja: recs[i].ja, en: recs[i].en, note: recs[i].note || '' });
      }
      return { name: deck.name, items: out };
    },

    /** 同期が中身を入れ替えたあとに呼ぶ */
    reload: reloadFromStorage,
    /** クリップボードへ。非同期なので結果は done(ok) で返す */
    copyText: function (text, done) {
      done = done || function () {};
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          done(true);
        }, function () {
          done(legacyCopy(text));
        });
        return;
      }
      done(legacyCopy(text));
    }
  };

  /* ============================================================
   * 26. 起動
   * ========================================================== */

  function init() {
    if (!elRows || !elRowTemplate) return; // DOM が想定と違うときは何もしない

    renderVersionLine();

    initSpeech();
    loadStars();
    loadLevels();
    loadDrillSrs();
    loadGaps();
    loadAdded();
    loadEdits();

    state.builtinDecks = loadBuiltinDecks();
    state.userDecks = loadUserDecks();

    renderDeckSelect();
    renderDeckManageList();
    syncSettingsForm();

    selectDeck(state.settings.deckId, { persist: false });
    syncToggleAllButton();
    updateStatusBar();

    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
