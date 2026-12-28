/* AI の音声（置き場で作って、端末にしまう）。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/fake-worker.mjs 8600 &
 *   node tests/ttstest.mjs
 *
 * 置き場は `cloudflare/worker.mjs` をそのまま動かしている（tests/fake-worker.mjs）。
 * Workers AI の口だけ偽物で、**それらしい大きさの音**を返す。
 * ここで見るのは「何回 作らせに行ったか」と「しまったぶんで鳴るか」。
 * 音そのものの良し悪しは、端末に入っているものと Cloudflare 側の都合なので見ない。
 *
 * **iPhone 幅 390 と Mac 幅 1180 の両方**で通します。
 */
const PLAYWRIGHT = process.env.PLAYWRIGHT_PKG || '/opt/node-tools/node_modules/playwright/index.mjs';
const { chromium } = await import(PLAYWRIGHT);
const APP = `http://127.0.0.1:${process.env.PORT || '8599'}/`;
const WORKER = `http://127.0.0.1:${process.env.WPORT || '8600'}`;
/* Chromium の置き場は、入れ物（コンテナ）が替わると動く。決め打ちにすると
   中身とは関係ないところでテストが落ちるので、**あるものを探してから使う**。
   どれも無ければ Playwright に任せる（executablePath を渡さない）。 */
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

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log('  PASS  ' + n)) : (fail++, console.log('  FAIL  ' + n + (e ? '  → ' + e : ''))); };

const SENTENCE = 'Could you say that again / a little more slowly?';

const browser = await chromium.launch(LAUNCH);

/* 収録（assets/listendata.js）は、このテストでは入れない。
   入れてしまうと「まっさらな端末に 1 件足したら 1 件」のような数の
   確かめが合わなくなる。収録そのものは tests/listenseedtest.mjs で見ている。
   listendata.js の代入を黙って捨てて、いつも空の配列を返すようにする
   （収録に文を足しても、このテストを直さなくて済むように）。 */
const NO_SEED = () => {
  Object.defineProperty(window, 'SUNKAN_LISTEN_SEED', {
    get: function () { return []; },
    set: function () {},
    configurable: false
  });
};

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

for (const [label, width] of [['iPhone 390', 390], ['Mac 1180', 1180]]) {
  console.log(`\n=== ${label} ===`);
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(NO_SEED);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));

  // 置き場へ「作って」と行った回数を数える
  let made = 0;
  await page.route('**/*', async route => {
    const req = route.request();
    if (req.method() === 'POST' && req.url().indexOf(WORKER) === 0) {
      let body = {};
      try { body = JSON.parse(req.postData() || '{}'); } catch (e) { /* 形が違えば数えない */ }
      if (body.op === 'tts') made++;
    }
    await route.continue();
  });

  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.row');

  // 置き場をつないで、文を 1 つ入れる
  await page.evaluate(w => {
    localStorage.setItem('sunkan:sync:cfUrl', w);
    localStorage.setItem('sunkan:sync:cfRoom', 'ttstest-room-abcdefgh');
  }, WORKER);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.row');
  await page.evaluate(s => window.SUNKAN_LISTEN.addItems([{ en: s, ja: '', note: '' }]), SENTENCE);
  await page.click('#tab-listen');
  await page.waitForSelector('#listen-rows .row');
  await calm(page);

  // --- 切のままなら、置き場には行かない（端末の声のまま）---
  ok('はじめは AI の音声は切', (await page.$eval('#btn-listen-ai', e => e.getAttribute('aria-pressed'))) === 'false');
  await page.click('#listen-rows .row:nth-child(1) .listen-speak');
  await quiet(() => made, 600);
  ok('切のときは置き場に行かない', made === 0, '行った回数 ' + made);

  // --- 入にする。**押される前に用意しはじめる**（押してから作ると待たされる）---
  await page.click('#btn-listen-ai');
  // 用意が終わると「用意しました」が出る。出たあと、もう増えないことも見る
  await until(() => page.$eval('#listen-status', e => /用意しました/.test(e.textContent)), 20000);
  await quiet(() => made, 600);
  ok('入にすると札が光る', (await page.$eval('#btn-listen-ai', e => e.getAttribute('aria-pressed'))) === 'true');
  ok('押す前に用意しておく', made === 1, '行った回数 ' + made);
  ok('用意したことを知らせる', /用意しました/.test(await page.$eval('#listen-status', e => e.textContent)),
    await page.$eval('#listen-status', e => e.textContent));
  ok('音がある行は 🔈 に印が付く',
    await page.$eval('#listen-rows .row:nth-child(1) .listen-speak', e => e.classList.contains('has-audio')));

  const saved = await page.evaluate(() => window.SUNKAN_AUDIO.usage());
  ok('作った音を端末にしまう', saved.count === 1 && saved.bytes > 256, JSON.stringify(saved));

  // --- 押しても、もう作らせない（しまってあるぶんで鳴らす＝待たされない）---
  await page.click('#listen-rows .row:nth-child(1) .listen-speak');
  await quiet(() => made, 700);
  ok('押しても作らせない（しまってあるぶんで鳴らす）', made === 1, '行った回数 ' + made);

  // --- 読み直しても残る（無料枠を二度使わない）---
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#listen-rows .row', { timeout: 15000 });
  await calm(page);
  ok('読み直しても入のまま', (await page.$eval('#btn-listen-ai', e => e.getAttribute('aria-pressed'))) === 'true');
  // 読み直しのあとの先読み（300ms 後に走る）が**何もせずに終わる**のを見届ける
  await quiet(() => made, 700);
  await page.click('#listen-rows .row:nth-child(1) .listen-speak');
  await quiet(() => made, 700);
  ok('読み直しても作らせない（しまってあるぶんを使う）', made === 1, '行った回数 ' + made);
  ok('読み直しても 🔈 の印が残る',
    await page.$eval('#listen-rows .row:nth-child(1) .listen-speak', e => e.classList.contains('has-audio')));

  // --- 文を直したら、古い音は鳴らさない（鍵が変わる）---
  await page.evaluate(() => {
    const k1 = window.SUNKAN_AUDIO.keyFor('Could you say that again a little more slowly?', 'ai');
    const k2 = window.SUNKAN_AUDIO.keyFor('Could you say that again a little faster?', 'ai');
    window.__k = { k1, k2 };
  });
  const keys = await page.evaluate(() => window.__k);
  ok('文が違えば鍵も違う', keys.k1 !== keys.k2, JSON.stringify(keys));

  // --- 置き場が無いときは、黙って端末の声に戻る ---
  await page.evaluate(() => {
    localStorage.removeItem('sunkan:sync:cfUrl');
    localStorage.removeItem('sunkan:sync:cfRoom');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#listen-rows .row', { timeout: 15000 });
  await calm(page);
  await page.evaluate(s => window.SUNKAN_LISTEN.addItems([{ en: s, ja: '', note: '' }]),
    'This one has no audio yet.');
  await page.waitForSelector('#listen-rows .row:nth-child(2) .listen-speak');
  const before = made;
  await page.click('#listen-rows .row:nth-child(2) .listen-speak');
  // 置き場が要ることの知らせが出るまで（出ないままならここから先が落ちる）
  await until(() => page.$eval('#listen-status', e => /置き場/.test(e.textContent)), 10000);
  await quiet(() => made, 600);
  ok('置き場が無ければ作りに行かない', made === before, '行った回数 ' + (made - before));
  ok('置き場が要ることを知らせる',
    /置き場/.test(await page.$eval('#listen-status', e => e.textContent)),
    await page.$eval('#listen-status', e => e.textContent));

  ok('JS のエラーが出ていない', errs.length === 0, errs.join(' / '));
  await ctx.close();
}

await browser.close();
console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
