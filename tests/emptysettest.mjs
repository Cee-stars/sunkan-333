/* 中身の無い収録セット「１文瞬間英作文」が、ちゃんと入れ物として使えるか。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/emptysettest.mjs
 *
 * 文を持たない収録セットはここだけなので、「0 件でも落ちない」「＋ で足せる」
 * 「足したぶんが読み直しても残る」を見張る。足した文は `sunkan:added` に入る
 * （収録セットそのものは書き換えない）ので、そこも確かめる。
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

const DECK = 'one-sentence';
const NAME = '１文瞬間英作文';

async function run(w) {
  console.log('\n=== 幅 ' + w + ' ===');
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://127.0.0.1:8599/', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#rows .row', { state: 'attached' });

  /* --- 収録セットとして並んでいるか --- */
  const opt = await p.$$eval('#deck-select option', els => els.map(e => ({
    v: e.value, t: e.textContent.trim(), g: e.parentNode.label || ''
  })));
  const mine = opt.filter(o => o.v === DECK)[0];
  ok('セットの一覧にある', !!mine, JSON.stringify(opt.map(o => o.t)));
  ok('名前が「' + NAME + '」', !!mine && mine.t.indexOf(NAME) >= 0, mine && mine.t);
  ok('収録セットの側に並んでいる', !!mine && mine.g === '収録セット', mine && mine.g);

  /* --- 空でも落ちない --- */
  await p.selectOption('#deck-select', DECK);
  await p.waitForTimeout(600);
  ok('行が 0 件', (await p.$$eval('#rows .row', e => e.length)) === 0);
  const body = await p.$eval('#view-drill', e => e.textContent);
  ok('「文がありません」と出る', /文がありません/.test(body));
  ok('足し方の案内が出る', /文を追加/.test(body));
  ok('ここまで JS のエラーが無い', errs.length === 0, errs.join(' / '));

  /* --- ＋ から 1 文足せるか --- */
  await p.click('#btn-add');
  await p.waitForTimeout(300);
  ok('追加ダイアログが開く', await p.$eval('#add-dialog', e => e.open));
  ok('足し先がこのセットになっている',
    (await p.$eval('#add-deck-name', e => e.textContent)).indexOf(NAME) >= 0,
    await p.$eval('#add-deck-name', e => e.textContent));
  await p.fill('#add-ja', 'きょう足した 1 文です。');
  await p.fill('#add-en', 'This is the sentence I added today.');
  await p.fill('#add-note', 'ためしに足したもの');
  await p.click('#btn-add-save');
  await p.waitForTimeout(400);
  await p.click('#btn-add-close').catch(() => {});
  await p.waitForTimeout(300);
  ok('1 行になる', (await p.$$eval('#rows .row', e => e.length)) === 1,
    String(await p.$$eval('#rows .row', e => e.length)));

  /* --- 足したぶんは sunkan:added に入る（収録セットは書き換えない） --- */
  const added = await p.evaluate(() => JSON.parse(localStorage.getItem('sunkan:added') || '{}'));
  ok('sunkan:added に入る', !!added[DECK], JSON.stringify(Object.keys(added)));
  ok('入ったのは 1 件', ((added[DECK] || []).length) === 1, JSON.stringify(added[DECK] || []));

  /* --- 読み直しても残るか --- */
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#rows .row', { state: 'attached' });
  await p.selectOption('#deck-select', DECK);
  await p.waitForTimeout(600);
  ok('読み直しても 1 行', (await p.$$eval('#rows .row', e => e.length)) === 1,
    String(await p.$$eval('#rows .row', e => e.length)));
  ok('日本語がそのまま',
    (await p.$eval('#rows .row', e => e.textContent)).indexOf('きょう足した 1 文です。') >= 0);
  ok('最後まで JS のエラーが無い', errs.length === 0, errs.join(' / '));

  await ctx.close();
}

await run(390);
await run(1180);
await b.close();
console.log(`\n==== ${pass} PASS / ${bad} FAIL ====`);
process.exit(bad ? 1 : 0);
