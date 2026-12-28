/* リスニングの「収録」（assets/listendata.js）が、
 *   1. 初めて開いたときに入るか
 *   2. 消したあと、開き直しても戻ってこないか
 *   3. 自分で同じ英文を取り込んである人のぶんと重ならないか
 *   4. 何度開いても増えないか
 * を見る。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/listenseedtest.mjs
 *
 * 「消したのに更新したら戻ってきた」はいちばん困るので、そこを重点的に見る。
 */
const { chromium } = await import('/opt/node-tools/node_modules/playwright/index.mjs');
/* Chromium の置き場は、入れ物（コンテナ）が替わると動く。あるものを探してから使う。 */
import fs from 'node:fs';
const EXEC = [process.env.CHROMIUM]
  .concat(fs.existsSync('/opt/pw-browsers')
    ? fs.readdirSync('/opt/pw-browsers')
        .filter(d => /^chromium-/.test(d))
        .map(d => ['/opt/pw-browsers/' + d + '/chrome-linux64/chrome',
                   '/opt/pw-browsers/' + d + '/chrome-linux/chrome'])
        .reduce((a, b) => a.concat(b), [])
    : [])
  .concat(['/usr/bin/google-chrome', '/usr/bin/chromium'])
  .filter(x => x && fs.existsSync(x))[0];
const LAUNCH = EXEC ? { executablePath: EXEC } : {};

const b = await chromium.launch(LAUNCH);
let bad = 0, pass = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log('  PASS  ' + n)) : (bad++, console.log('  FAIL  ' + n + (e ? '  → ' + e : ''))); };

/* ---- 待ち方 --------------------------------------------------------------
 * 決め打ちで寝るのをやめ、**ほしい形になるまで**細かく見に行く。
 * 確かめていることは同じで、そろった時点で先へ進むぶんだけ速い。
 * ------------------------------------------------------------------------ */
/** cond() が真になるまで待つ。だめでも止めない（false を返して確かめに任せる） */
const until = async (cond, ms = 10000, step = 25) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() >= end) return false;
    await new Promise(r => setTimeout(r, step));
  }
};
/** 描き直しが終わるまで（2 こま分）。押したあとの見た目を見る前に */
const settle = p => p.evaluate(() => new Promise(r =>
  requestAnimationFrame(() => requestAnimationFrame(r))));
/** 画面の動き（CSS の移り変わり。--dur は 120ms）が終わるまで。
 *  ぼけ具合や色を数える前に挟む（決め打ちで寝るより短く、確かに終わっている） */
const calm = async p => {
  await settle(p);
  await p.waitForFunction(() => !document.getAnimations
    || document.getAnimations().every(a => a.playState !== 'running'),
    null, { timeout: 5000 }).catch(() => {});
};
/** read() の値が ms のあいだ変わらなくなるまで待つ（もう増えないことの確かめ） */
const quiet = async (read, ms = 600, step = 25) => {
  let last = await read(), since = Date.now();
  while (Date.now() - since < ms) {
    await new Promise(r => setTimeout(r, step));
    const now = await read();
    if (now !== last) { last = now; since = Date.now(); }
  }
  return last;
};

/** localStorage の中身（文・プレイリスト・入れた印） */
const state = p => p.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('sunkan:listen:items') || '[]');
  const decks = JSON.parse(localStorage.getItem('sunkan:listen:decks') || '[]');
  const seeded = JSON.parse(localStorage.getItem('sunkan:listen:seeded') || 'null');
  const byId = {};
  decks.forEach(d => { byId[d.id] = d.name; });
  return {
    n: items.length,
    ids: items.map(x => x.id),
    ens: items.map(x => x.en),
    jas: items.map(x => x.ja),
    notes: items.map(x => x.note),
    deckNames: items.map(x => byId[x.deck] || '(未分類)'),
    decks: decks.map(d => d.name),
    seeded: seeded
  };
});

/** 収録に書いてある中身（画面を通さず、直に読む） */
async function seedData(p) {
  return p.evaluate(() => {
    const out = [];
    (window.SUNKAN_LISTEN_SEED || []).forEach(g => {
      (g.items || []).forEach(it => out.push({ deck: g.deck, deckId: g.deckId, id: it.id, en: it.en, ja: it.ja, note: it.note }));
    });
    return out;
  });
}

async function open(w, before) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  if (before) {
    // localStorage に先に書くには、一度どこかを開いておく必要がある
    await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/version.json`, { waitUntil: 'domcontentloaded' });
    await p.evaluate(before);
  }
  await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row', { state: 'attached' });
  // 起動のときの既定は瞬間英作文。リスニングの行は、開いたときに作られる
  await p.click('#tab-listen');
  await until(() => p.evaluate(() =>
    document.documentElement.getAttribute('data-mode') === 'listen'));
  await calm(p);
  return { ctx, p, errs };
}

async function run(w) {
  console.log('\n=== 幅 ' + w + ' ===');

  /* --- 1. まっさらな端末 --- */
  let d = await open(w, null);
  const seed = await seedData(d.p);
  ok('収録が 1 件以上ある', seed.length > 0, '件数 ' + seed.length);

  let s = await state(d.p);
  ok('収録のぶんが入っている', s.n === seed.length, '入った ' + s.n + ' / 収録 ' + seed.length);
  ok('id が収録のまま', seed.every(x => s.ids.indexOf(x.id) >= 0), s.ids.join(','));
  ok('英文がそのまま（スラッシュ込み）', seed.every(x => s.ens.indexOf(x.en) >= 0));
  ok('日本語がそのまま', seed.every(x => s.jas.indexOf(x.ja) >= 0));
  ok('メモがそのまま', seed.every(x => !x.note || s.notes.indexOf(x.note) >= 0));
  ok('かたまりの数が英日でそろっている',
    s.ens.every((en, i) => en.split(' / ').length === s.jas[i].split(' / ').length));
  const wantDecks = seed.map(x => x.deck).filter((v, i, a) => v && a.indexOf(v) === i);
  ok('入れ先のプレイリストができている', wantDecks.every(n => s.decks.indexOf(n) >= 0), s.decks.join(','));
  ok('文がそのプレイリストに入っている',
    seed.every(x => s.deckNames[s.ids.indexOf(x.id)] === (x.deck || '(未分類)')), s.deckNames.join(','));
  const deckIds = await d.p.evaluate(() =>
    JSON.parse(localStorage.getItem('sunkan:listen:decks') || '[]').map(x => x.id));
  ok('プレイリストの id も収録のまま（2 台で同じになるように）',
    seed.filter(x => x.deckId).every(x => deckIds.indexOf(x.deckId) >= 0),
    deckIds.join(','));
  ok('入れた印が残っている', Array.isArray(s.seeded) && seed.every(x => s.seeded.indexOf(x.id) >= 0),
    JSON.stringify(s.seeded));
  ok('画面に行が出ている', (await d.p.$$eval('#listen-rows .row', e => e.length)) === seed.length);
  ok('JS のエラーが無い', d.errs.length === 0, d.errs.join(' / '));

  /* --- 2. 開き直しても増えない --- */
  await d.p.reload({ waitUntil: 'domcontentloaded' });
  await d.p.waitForSelector('.row', { state: 'attached' });
  let s2 = await state(d.p);
  ok('開き直しても増えない', s2.n === seed.length, '→ ' + s2.n);
  ok('開き直してもプレイリストが増えない', s2.decks.length === s.decks.length, s2.decks.join(','));
  await d.ctx.close();

  /* --- 3. 画面から消したら、開き直しても戻ってこない --- */
  d = await open(w, null);
  await d.p.evaluate(() => { window.confirm = function () { return true; }; });
  // 行の ✎ → 「削除」。アプリと同じ道を通す（同期の「消した記録」も残る）
  await d.p.evaluate(id => {
    const btn = document.querySelector('#listen-rows .row[data-id="' + id + '"] .row-edit');
    if (btn) btn.click();
  }, seed[0].id);
  await until(() => d.p.$eval('#listen-edit-dialog', e => !!e.open).catch(() => false));
  await calm(d.p);
  await d.p.evaluate(() => { document.getElementById('btn-listen-delete').click(); });
  // 消えるまで待つ（消えなければそのまま落ちる）
  await until(() => d.p.evaluate(id =>
    JSON.parse(localStorage.getItem('sunkan:listen:items') || '[]')
      .every(x => x.id !== id), seed[0].id), 5000);
  await calm(d.p);
  let s3 = await state(d.p);
  ok('画面から消せる', s3.ids.indexOf(seed[0].id) < 0, s3.ids.join(','));
  ok('消したことが同期にも残る',
    (await d.p.evaluate(() => (JSON.parse(localStorage.getItem('sunkan:sync:tombs') || '[]')).map(x => x.k)))
      .indexOf('listenitem:' + seed[0].id) >= 0);
  await d.p.reload({ waitUntil: 'domcontentloaded' });
  await d.p.waitForSelector('.row', { state: 'attached' });
  let s3b = await state(d.p);
  ok('消した文は更新しても戻ってこない', s3b.ids.indexOf(seed[0].id) < 0, s3b.ids.join(','));
  ok('ほかの文は残っている', s3b.n === seed.length - 1, '→ ' + s3b.n);
  ok('JS のエラーが無い（削除）', d.errs.length === 0, d.errs.join(' / '));
  await d.ctx.close();

  /* --- 4. 自分で取り込んである人のぶんと重ならない --- */
  const mine = seed[0];
  d = await open(w, `
    localStorage.setItem('sunkan:listen:items', JSON.stringify([
      { id: 'mine-1', en: ${JSON.stringify(mine.en)}, ja: 'じぶんの訳', note: '', deck: '', created: 1 }
    ]));
  `);
  let s4 = await state(d.p);
  ok('同じ英文は二重に入らない', s4.ens.filter(x => x === mine.en).length === 1,
    JSON.stringify(s4.ens));
  ok('自分で入れたぶんは書き換えない', s4.jas.indexOf('じぶんの訳') >= 0, JSON.stringify(s4.jas));
  ok('残りの収録は入る', s4.n === seed.length, '→ ' + s4.n);
  ok('重なったぶんにも印は付く', Array.isArray(s4.seeded) && s4.seeded.indexOf(mine.id) >= 0,
    JSON.stringify(s4.seeded));
  ok('JS のエラーが無い（重なり）', d.errs.length === 0, d.errs.join(' / '));
  await d.ctx.close();

  /* --- 5. 同じ名前のプレイリストがもう在るなら、そこへ入れる --- */
  if (wantDecks.length) {
    d = await open(w, `
      localStorage.setItem('sunkan:listen:decks', JSON.stringify([
        { id: 'listendeck-mine', name: ${JSON.stringify(wantDecks[0])}, created: 1 }
      ]));
    `);
    let s5 = await state(d.p);
    ok('同じ名前のプレイリストを作り直さない',
      s5.decks.filter(x => x === wantDecks[0]).length === 1, s5.decks.join(','));
    const inMine = await d.p.evaluate(() => {
      const items = JSON.parse(localStorage.getItem('sunkan:listen:items') || '[]');
      return items.filter(x => x.deck === 'listendeck-mine').length;
    });
    ok('もとからあるプレイリストに入る', inMine > 0, '→ ' + inMine);
    ok('JS のエラーが無い（同名）', d.errs.length === 0, d.errs.join(' / '));
    await d.ctx.close();
  }
}

await run(390);
await run(1180);
await b.close();
console.log('\n' + pass + ' PASS / ' + bad + ' FAIL');
process.exit(bad ? 1 : 0);
