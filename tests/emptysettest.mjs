/* 収録セット「１文瞬間英作文」が、ちゃんと足していける入れ物になっているか。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/emptysettest.mjs
 *
 * 見張るのは 3 つ。
 *   1. 0 件でも落ちない（収録セットは items が空でもよい、という決まり）
 *   2. ＋ から足せる
 *   3. 足したぶんが読み直しても残る（`sunkan:added` に入る＝収録セットは
 *      書き換えない。だからアプリを更新しても消えない）
 *
 * 1 は、いまは中身が入っているので**収録を空にすり替えて**見る
 * （data.js の中身が増えてもこのテストを直さなくて済むように）。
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
let pass = 0, bad = 0;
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

const DECK = 'one-sentence';
const NAME = '１文瞬間英作文';

async function run(w) {
  console.log('\n=== 幅 ' + w + ' ===');
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#rows .row', { state: 'attached' });

  /* --- 収録セットとして並んでいるか --- */
  const opt = await p.$$eval('#deck-select option', els => els.map(e => ({
    v: e.value, t: e.textContent.trim(), g: e.parentNode.label || ''
  })));
  const mine = opt.filter(o => o.v === DECK)[0];
  ok('セットの一覧にある', !!mine, JSON.stringify(opt.map(o => o.t)));
  ok('名前が「' + NAME + '」', !!mine && mine.t.indexOf(NAME) >= 0, mine && mine.t);
  ok('収録セットの側に並んでいる', !!mine && mine.g === '収録セット', mine && mine.g);

  /* --- 収録の 3 文が出るか。構文の帯は出ない（ここは構文でまとめない） --- */
  await p.selectOption('#deck-select', DECK);
  // 並べ直しが終わる（行の数が動かなくなる）まで
  await calm(p);
  await quiet(() => p.$$eval('#rows .row', e => e.length), 300);
  const seeded = await p.evaluate(() =>
    (window.SUNKAN_DECKS.filter(d => d.id === 'one-sentence')[0] || { items: [] }).items);
  ok('収録のぶんが出ている',
    (await p.$$eval('#rows .row', e => e.length)) === seeded.length,
    (await p.$$eval('#rows .row', e => e.length)) + ' / ' + seeded.length);
  const jas = await p.$$eval('#rows .row', e => e.map(x => x.textContent));
  ok('日本語がそのまま並ぶ',
    seeded.every((it, i) => jas[i] && jas[i].indexOf(it.ja) >= 0), JSON.stringify(jas));
  ok('構文の帯は出ない', (await p.$$eval('#rows .row-group', e => e.length)) === 0);
  ok('ここまで JS のエラーが無い', errs.length === 0, errs.join(' / '));

  /* --- ＋ から 1 文足せるか --- */
  await p.click('#btn-add');
  await until(() => p.$eval('#add-dialog', e => !!e.open));
  await calm(p);
  ok('追加ダイアログが開く', await p.$eval('#add-dialog', e => e.open));
  ok('足し先がこのセットになっている',
    (await p.$eval('#add-deck-name', e => e.textContent)).indexOf(NAME) >= 0,
    await p.$eval('#add-deck-name', e => e.textContent));
  await p.fill('#add-ja', 'きょう足した 1 文です。');
  await p.fill('#add-en', 'This is the sentence I added today.');
  await p.fill('#add-note', 'ためしに足したもの');
  await p.click('#btn-add-save');
  // しまわれるまで待つ（入らなければそのまま落ちる）
  await until(() => p.evaluate(k =>
    (JSON.parse(localStorage.getItem('sunkan:added') || '{}')[k] || []).length === 1, DECK), 5000);
  await p.click('#btn-add-close').catch(() => {});
  await until(() => p.$eval('#add-dialog', e => e.open === false).catch(() => true));
  await calm(p);
  ok('1 行増える', (await p.$$eval('#rows .row', e => e.length)) === seeded.length + 1,
    String(await p.$$eval('#rows .row', e => e.length)));

  /* --- 足したぶんは sunkan:added に入る（収録セットは書き換えない） --- */
  const added = await p.evaluate(() => JSON.parse(localStorage.getItem('sunkan:added') || '{}'));
  ok('sunkan:added に入る', !!added[DECK], JSON.stringify(Object.keys(added)));
  ok('入ったのは 1 件', ((added[DECK] || []).length) === 1, JSON.stringify(added[DECK] || []));

  /* --- 読み直しても残るか --- */
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#rows .row', { state: 'attached' });
  await p.selectOption('#deck-select', DECK);
  // 並べ直しが終わる（行の数が動かなくなる）まで
  await calm(p);
  await quiet(() => p.$$eval('#rows .row', e => e.length), 300);
  ok('読み直しても増えたまま',
    (await p.$$eval('#rows .row', e => e.length)) === seeded.length + 1,
    String(await p.$$eval('#rows .row', e => e.length)));
  ok('足した文が残っている',
    (await p.$eval('#view-drill', e => e.textContent)).indexOf('きょう足した 1 文です。') >= 0);
  ok('最後まで JS のエラーが無い', errs.length === 0, errs.join(' / '));

  await ctx.close();
}

/** 収録を空にすり替えて、0 件でも落ちないかを見る */
async function runEmpty(w) {
  console.log('\n=== 幅 ' + w + '（収録を空にして） ===');
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  // data.js の代入を横取りして、このセットだけ中身を空にする
  await ctx.addInitScript(() => {
    var held = null;
    Object.defineProperty(window, 'SUNKAN_DECKS', {
      get: function () { return held; },
      set: function (v) {
        held = (v || []).map(function (d) {
          return d && d.id === 'one-sentence'
            ? { id: d.id, name: d.name, description: d.description, items: [] } : d;
        });
      },
      configurable: false
    });
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#rows .row', { state: 'attached' });
  await p.selectOption('#deck-select', DECK);
  // 並べ直しが終わる（行の数が動かなくなる）まで
  await calm(p);
  await quiet(() => p.$$eval('#rows .row', e => e.length), 300);
  ok('行が 0 件', (await p.$$eval('#rows .row', e => e.length)) === 0,
    String(await p.$$eval('#rows .row', e => e.length)));
  const body = await p.$eval('#view-drill', e => e.textContent);
  ok('「文がありません」と出る', /文がありません/.test(body));
  ok('足し方の案内が出る', /文を追加/.test(body));
  ok('0 件でも JS のエラーが無い', errs.length === 0, errs.join(' / '));
  await ctx.close();
}

await run(390);
await run(1180);
await runEmpty(390);
await runEmpty(1180);
await b.close();
console.log(`\n==== ${pass} PASS / ${bad} FAIL ====`);
process.exit(bad ? 1 : 0);
