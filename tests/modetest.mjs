/* モードの確かめ — タブの数と、開いた画面だけが見えること。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/modetest.mjs
 *
 * **390px と 1180px の両方**で走る。見ているのは次の 7 こと。
 *   ・タブが 4 つで、畳んだパラフレ帳とカードがタブも画面も残っていない
 *   ・開いたモードの画面**だけ**が見える（出し分けの総当たりの数が合っているか）
 *   ・← → で端から端まで回って戻る
 *   ・畳んだモードを覚えている端末でも真っ白にならず、覚え直す
 *   ・口（window.SUNKAN_*）が、消したぶんだけ無くなっている
 *   ・畳んだぶんの**預かりは消していない**（「同期は後で」の約束）
 *   ・どこでもエラーが出ない
 */
const PLAYWRIGHT = process.env.PLAYWRIGHT_PKG || '/opt/node-tools/node_modules/playwright/index.mjs';
const { chromium } = await import(PLAYWRIGHT);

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

const APP = `http://127.0.0.1:${process.env.PORT || '8599'}/index.html`;
let pass = 0, fail = 0;
const ok = (n, c, e = '') => {
  c ? (pass++, console.log('  PASS  ' + n))
    : (fail++, console.log('  FAIL  ' + n + (e ? '  → ' + e : '')));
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

const b = await chromium.launch(LAUNCH);

for (const [label, width] of [['iPhone 390', 390], ['Mac 1180', 1180]]) {
  console.log('\n=== ' + label + ' ===');
  const ctx = await b.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto(APP, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row');

  ok('タブは 4 つ', await p.locator('.mode-tab').count() === 4,
     String(await p.locator('.mode-tab').allInnerTexts()));
  ok('パラフレ帳のタブが無い', await p.locator('#tab-para').count() === 0);
  ok('カードのタブが無い', await p.locator('#tab-cards').count() === 0);
  ok('パラフレ帳の画面が無い', await p.locator('#view-para').count() === 0);
  ok('カードの画面が無い', await p.locator('#view-cards').count() === 0);

  /** いま開いているモード（タブを押したあとは、これが変わるまで待てばよい） */
  const modeNow = () => p.evaluate(() => document.documentElement.getAttribute('data-mode'));
  /** タブを押して、そのモードになりきるまで待つ */
  const openTab = async id => {
    const want = id.replace(/^#?tab-/, '');
    await p.click('#' + id.replace(/^#/, ''));
    await until(async () => (await modeNow()) === want, 10000);
    await calm(p);
  };

  for (const id of ['tab-listen', 'tab-phrase', 'tab-gram', 'tab-drill', 'tab-listen']) {
    await openTab(id);
  }
  ok('モードを行き来してもエラーが出ない', errs.length === 0, errs.join(' / '));

  // 開いているモードの画面だけが見えているか（総当たりの数が合っているかの検算）
  for (const [mode, view] of [['drill', '#view-drill'], ['phrase', '#phrase-view'],
                              ['gram', '#gram-view'], ['listen', '#listen-view']]) {
    await openTab('tab-' + mode);
    const shown = await p.locator(view).isVisible();
    let leak = '';
    for (const o of ['#view-drill', '#phrase-view', '#gram-view', '#listen-view']) {
      if (o !== view && await p.locator(o).isVisible()) leak += o + ' ';
    }
    ok(mode + ' を開くと ' + view + ' だけが見える', shown && !leak,
       (shown ? '' : '本体が見えない ') + leak);
    ok(mode + ' のタブが選ばれている',
       await p.getAttribute('#tab-' + mode, 'aria-selected') === 'true');
  }

  // ← → でタブを行き来する（端で折り返す）
  await p.click('#tab-drill');
  await p.focus('#tab-drill');
  for (let i = 0; i < 4; i++) {
    const was = await modeNow();
    await p.keyboard.press('ArrowRight');
    await until(async () => (await modeNow()) !== was, 10000);
    await calm(p);
  }
  const after = await p.evaluate(() => document.documentElement.getAttribute('data-mode'));
  ok('→ を 4 回で一周して drill に戻る', after === 'drill', String(after));

  // 畳んだモードを覚えている端末で開いても真っ白にならないか
  await p.evaluate(() => localStorage.setItem('sunkan:mode', 'cards'));
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row');
  ok('カードを覚えている端末でも drill が開く',
     await p.evaluate(() => document.documentElement.getAttribute('data-mode')) === 'drill');
  ok('覚え直してある（次からは読みに行かせない）',
     await p.evaluate(() => localStorage.getItem('sunkan:mode')) === 'drill');

  const ports = await p.evaluate(() => ({
    para: !!window.SUNKAN_PARA, cards: !!window.SUNKAN_CARDS,
    mode: !!window.SUNKAN_MODE, drill: !!window.SUNKAN_DRILL,
    phrase: !!window.SUNKAN_PHRASE, listen: !!window.SUNKAN_LISTEN,
    gram: !!window.SUNKAN_GRAM,
    imp: !!window.SUNKAN_IMPORT, sync: !!window.SUNKAN_SYNC, srs: !!window.SUNKAN_SRS
  }));
  ok('SUNKAN_PARA / SUNKAN_CARDS が無い', !ports.para && !ports.cards, JSON.stringify(ports));
  ok('残りの口はぜんぶ在る',
     ports.mode && ports.drill && ports.phrase && ports.listen && ports.gram &&
     ports.imp && ports.sync && ports.srs,
     JSON.stringify(ports));

  // 畳んだぶんの預かりは消していない（「同期は後で」の約束）
  const known = await p.evaluate(() => {
    localStorage.setItem('sunkan:cards:items', JSON.stringify([{ id: 'keep-1', deck: 'd', en: 'a', ja: 'b' }]));
    localStorage.setItem('sunkan:para:cards', JSON.stringify([{ id: 'keep-2', en: 'a', lines: [] }]));
    return window.SUNKAN_SYNC.backupText({});
  });
  ok('書き出しにカードとパラフレが残っている（消していない）',
     known.indexOf('keep-1') >= 0 && known.indexOf('keep-2') >= 0,
     known ? '見つからない' : 'backupText が空');

  /* ☰ と ⚙ は**どのモードでも**押せること。
     build 74 までは瞬間英作文の操作列の中にあり、リスニング・場面・文法予測からは
     設定（同期・声・書き出し）にたどり着く道が無かった。 */
  for (const [tab, name] of [['#tab-drill', '瞬間英作文'], ['#tab-phrase', '場面'],
                             ['#tab-gram', '文法予測'], ['#tab-listen', 'リスニング']]) {
    await openTab(tab);
    ok(name + ' で ⚙ が見える', await p.locator('#btn-settings').isVisible());
    ok(name + ' で ☰ が見える', await p.locator('#btn-menu').isVisible());
    await p.click('#btn-settings');
    await until(() => p.evaluate(() => !!document.querySelector('dialog[open]')), 10000);
    await calm(p);
    const open = await p.evaluate(() => {
      const d = document.querySelector('dialog[open]');
      return d ? d.id : '';
    });
    ok(name + ' から設定が開く', open === 'settings-dialog', open);
    await p.keyboard.press('Escape');
    await until(() => p.evaluate(() => !document.querySelector('dialog[open]')), 10000);
  }
  await openTab('tab-drill');

  ok('最後までエラーなし', errs.length === 0, errs.join(' / '));
  await p.screenshot({ path: '/tmp/claude-0/-home-user-sunkan-333/d66a3ed4-89ad-527a-b1fe-8ea58c430df8/scratchpad/mode-' + width + '.png' });
  await ctx.close();
}

await b.close();
console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
