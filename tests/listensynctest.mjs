/* リスニングが 2 台で揃うか（文・プレイリスト・足す・消す）。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/fake-worker.mjs 8600 &
 *   node tests/listensynctest.mjs
 *
 * synctest は場面（phrase）の往復を見ているが、**リスニングの往復を見るものが
 * 無かった**。「iPhone とパソコンでリスニングだけ中身が違う」と言われたときに、
 * アプリ側か端末側かを切り分けられるようにするためのもの。
 * 置き場は `cloudflare/worker.mjs` をそのまま動かしている（tests/fake-worker.mjs）。
 */
const { chromium } = await import('/opt/node-tools/node_modules/playwright/index.mjs');
const W = `http://127.0.0.1:${process.env.WPORT || '8600'}`;
// 置き場は走らせるたびに別の部屋にする。同じ部屋を使い回すと、
// 前の回の文が残っていて件数が合わなくなる（実際に 53 → 106 になった）
const ROOM = 'listensync-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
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
const b = await chromium.launch(LAUNCH);
let bad = 0;
let pass = 0;
const ok = (n, c, e='') => { c ? (pass++, console.log('  PASS  ' + n)) : (bad++, console.log('  FAIL  ' + n + (e ? '  → ' + e : ''))); };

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

async function dev(w) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(NO_SEED);
  /* 置き場のつなぎ先は、**読み込みの前に**入れておく。
     あとから入れて読み直すと、そのぶん 1 回よけいに開くことになる。 */
  await ctx.addInitScript(a => {
    localStorage.setItem('sunkan:sync:cfUrl', a.w);
    localStorage.setItem('sunkan:sync:cfRoom', a.r);
  }, { w: W, r: ROOM });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row');
  return { ctx, p, errs };
}
const sync = async d => {
  await d.p.click('#btn-settings');
  await d.p.waitForSelector('#btn-sync-open', { state: 'visible' });
  await d.p.click('#btn-sync-open');
  await d.p.waitForSelector('#sync-dialog[open]');
  await calm(d.p);
  await d.p.click('#btn-sync-now');
  // 往復を待つ（「同期しています」が引っ込むまで）
  await until(async () => {
    const t = await d.p.$eval('#sync-status', e => e.textContent.trim());
    return !!t && !/同期しています/.test(t);
  }, 25000);
  const t = await d.p.$eval('#sync-status', e => e.textContent.trim());
  await d.p.click('#btn-sync-close').catch(() => {});
  await until(() => d.p.$eval('#sync-dialog', e => !e.open).catch(() => true));
  return t.split('\n')[0];
};
const state = d => d.p.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('sunkan:listen:items') || '[]');
  const decks = JSON.parse(localStorage.getItem('sunkan:listen:decks') || '[]');
  return {
    n: items.length,
    decks: decks.map(x => x.name),
    deckOf: items.reduce((m, x) => { const k = x.deck || '(未分類)'; m[k] = (m[k]||0)+1; return m; }, {}),
    ens: items.map(x => x.en).sort()
  };
});

const A = await dev(1180), B = await dev(390);

// A（パソコンのつもり）に 53 件ぶんを入れる
await A.p.evaluate(() => {
  localStorage.setItem('sunkan:listen:decks', JSON.stringify([{ id: 'pl-e', name: 'Elliot choy', created: 1 }]));
});
await A.p.reload({ waitUntil: 'domcontentloaded' });
await A.p.waitForSelector('.row');
await A.p.evaluate(() => {
  const list = [];
  for (let i = 1; i <= 53; i++) list.push({ en: 'Sentence number ' + i + ' / goes here', ja: '文 ' + i + ' / です', note: 'Block', deck: 'pl-e' });
  window.SUNKAN_LISTEN.addItems(list);
});
console.log('A 最初:', JSON.stringify(await state(A)).slice(0, 120));
console.log('A 同期:', await sync(A));
console.log('B 同期:', await sync(B));
const sb = await state(B);
ok('B に 53 件とも届く', sb.n === 53, 'B=' + sb.n);
ok('B にプレイリストが届く', sb.decks.join() === 'Elliot choy', sb.decks.join());
ok('B でも同じプレイリストに入っている', (sb.deckOf['pl-e'] || 0) === 53, JSON.stringify(sb.deckOf));

// B で 2 件足して、A へ戻るか
await B.p.evaluate(() => window.SUNKAN_LISTEN.addItems([
  { en: 'Added on the phone / one', ja: '電話で足した / 1', note: '', deck: 'pl-e' },
  { en: 'Added on the phone / two', ja: '電話で足した / 2', note: '', deck: '' }
]));
console.log('B 同期2:', await sync(B));
console.log('A 同期2:', await sync(A));
const sa = await state(A);
ok('A に B のぶんが戻る（55 件）', sa.n === 55, 'A=' + sa.n);
const sb2 = await state(B);
ok('2台の中身が一致する', sa.ens.join('|') === sb2.ens.join('|'),
   'A=' + sa.n + ' B=' + sb2.n);

// A で 1 件消したら、B からも消えるか
await A.p.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('sunkan:listen:items') || '[]');
  const gone = items.find(x => /number 1 /.test(x.en));
  if (gone && window.SUNKAN_SYNC) window.SUNKAN_SYNC.recordDelete('listenitem:' + gone.id);
  localStorage.setItem('sunkan:listen:items', JSON.stringify(items.filter(x => x !== gone)));
});
await A.p.reload({ waitUntil: 'domcontentloaded' }); await A.p.waitForSelector('.row');
console.log('A 同期3:', await sync(A));
console.log('B 同期3:', await sync(B));
const sb3 = await state(B);
ok('消した 1 件が B からも消える', sb3.n === 54, 'B=' + sb3.n);
ok('消したものが A に戻らない', (await state(A)).n === 54, 'A=' + (await state(A)).n);
ok('JS のエラーが出ていない', A.errs.length === 0 && B.errs.length === 0,
   A.errs.concat(B.errs).join(' / '));

/* --- 収録（assets/listendata.js）が 2 台で二重にならないか ---
   収録の id は 2 台とも同じなので、別々に入っても同期で 1 件に揃うはず。
   ここだけは NO_SEED を外して、本物の収録を入れた端末どうしで見る。 */
const ROOM2 = 'listenseed-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
async function devSeeded(w) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(`http://127.0.0.1:${process.env.PORT || '8599'}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row', { state: 'attached' });
  await p.evaluate(a => { localStorage.setItem('sunkan:sync:cfUrl', a.w); localStorage.setItem('sunkan:sync:cfRoom', a.r); }, { w: W, r: ROOM2 });
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.row', { state: 'attached' });
  return { ctx, p, errs };
}
const C = await devSeeded(1180), D = await devSeeded(390);
const seedN = await C.p.evaluate(() =>
  (window.SUNKAN_LISTEN_SEED || []).reduce((n, g) => n + (g.items || []).length, 0));
ok('2 台とも収録が入っている', (await state(C)).n === seedN && (await state(D)).n === seedN,
   'C=' + (await state(C)).n + ' D=' + (await state(D)).n + ' 収録=' + seedN);
console.log('C 同期:', await sync(C));
console.log('D 同期:', await sync(D));
console.log('C 同期2:', await sync(C));
const sc = await state(C), sd = await state(D);
ok('収録が二重にならない（C）', sc.n === seedN, 'C=' + sc.n);
ok('収録が二重にならない（D）', sd.n === seedN, 'D=' + sd.n);
ok('収録のプレイリストも増えない', sc.decks.length === sd.decks.length && sc.decks.length <= 1,
   'C=' + sc.decks.join() + ' D=' + sd.decks.join());
ok('JS のエラーが出ていない（収録）', C.errs.length === 0 && D.errs.length === 0,
   C.errs.concat(D.errs).join(' / '));

await b.close();
console.log(`\n==== ${pass} PASS / ${bad} FAIL ====`);
process.exit(bad ? 1 : 0);
