/* 自分の置き場（Cloudflare Worker）で 2 台が揃うか。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/fake-worker.mjs 8600 &
 *   node tests/synctest.mjs
 *
 * 置き場は `cloudflare/worker.mjs` をそのまま動かしている（tests/fake-worker.mjs）。
 * つまりここで通れば、Cloudflare に置いたものも同じように動く。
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

const browser = await chromium.launch(LAUNCH);

/** 1 台ぶんを開く。端末ごとに別の入れ物にする（localStorage を分けるため） */
async function device(label, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(label + ': ' + e));
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.row');
  return { ctx, page, errs, label };
}

async function openSync(d) {
  await d.page.click('#btn-settings');
  await d.page.waitForSelector('#btn-sync-open', { state: 'visible' });
  await d.page.click('#btn-sync-open');
  await d.page.waitForSelector('#sync-dialog[open]');
  await calm(d.page);
}

async function syncNow(d) {
  await d.page.click('#btn-sync-now');
  // 往復を待つ（「同期しています」が引っ込むまで）
  await until(async () => {
    const t = await d.page.$eval('#sync-status', e => e.textContent.trim());
    return !!t && !/同期しています/.test(t);
  }, 20000);
  return await d.page.$eval('#sync-status', e => e.textContent.trim());
}

const A = await device('A（iPhone 想定）', 390);
const B = await device('B（Mac 想定）', 1180);

// --- A：フレーズを 2 件入れて、置き場に繋ぐ ---
await A.page.evaluate(() => window.SUNKAN_PHRASE.addPhrases([
  { ja: 'ちょっと待って', en: 'Hold on a second.', scene: '電話', note: '' },
  { ja: 'お会計をお願いします', en: 'Could I get the check?', scene: '食事', note: '' }
]));
await calm(A.page);

await openSync(A);
await A.page.fill('#sync-cf-url', WORKER);
await A.page.click('#btn-sync-cf-make');
await until(async () => (await A.page.inputValue('#sync-cf-room')).length > 0, 5000);
const room = await A.page.inputValue('#sync-cf-room');
ok('合言葉ができる', /^[a-z0-9-]{16,64}$/.test(room), room);
ok('合言葉は紛らわしい文字を使わない', !/[l1o0]/.test(room), room);

const msgA = await syncNow(A);
ok('A が同期できる', /同期しました/.test(msgA), msgA);

// --- B：同じ URL と合言葉を入れるだけ ---
await openSync(B);
await B.page.fill('#sync-cf-url', WORKER);
await B.page.fill('#sync-cf-room', room);
const msgB = await syncNow(B);
ok('B が同期できる', /同期しました/.test(msgB), msgB);

const gotB = await B.page.evaluate(() => JSON.parse(localStorage.getItem('sunkan:phrase:items') || '[]'));
ok('B に A のフレーズが届く', gotB.length === 2, JSON.stringify(gotB.map(x => x.ja)));
ok('中身が壊れていない', gotB.some(x => x.ja === 'ちょっと待って' && x.en === 'Hold on a second.'), JSON.stringify(gotB[0]));
ok('場面も届く', gotB.some(x => x.scene === '食事'), JSON.stringify(gotB.map(x => x.scene)));

// --- B で足して、A へ戻るか ---
await B.page.evaluate(() => window.SUNKAN_PHRASE.addPhrases([
  { ja: 'また連絡します', en: "I'll get back to you.", scene: '仕事', note: '' }
]));
await calm(B.page);
ok('B の 2 回目の同期', /同期しました/.test(await syncNow(B)));
const msgA2 = await syncNow(A);
ok('A の 2 回目の同期', /同期しました/.test(msgA2), msgA2);
const gotA = await A.page.evaluate(() => JSON.parse(localStorage.getItem('sunkan:phrase:items') || '[]'));
ok('A に B のぶんが戻る（3 件）', gotA.length === 3, JSON.stringify(gotA.map(x => x.ja)));

// --- どちらで足したものも消えない（同時に足して、両方残るか）---
await A.page.evaluate(() => window.SUNKAN_PHRASE.addPhrases([
  { ja: 'Aだけの文', en: 'Only on A.', scene: '', note: '' }
]));
await B.page.evaluate(() => window.SUNKAN_PHRASE.addPhrases([
  { ja: 'Bだけの文', en: 'Only on B.', scene: '', note: '' }
]));
await calm(A.page);
await calm(B.page);
await syncNow(A);
await syncNow(B);
await syncNow(A);
const finalA = await A.page.evaluate(() => JSON.parse(localStorage.getItem('sunkan:phrase:items') || '[]'));
const finalB = await B.page.evaluate(() => JSON.parse(localStorage.getItem('sunkan:phrase:items') || '[]'));
const jaA = finalA.map(x => x.ja).sort().join(',');
const jaB = finalB.map(x => x.ja).sort().join(',');
ok('両方の端末で足したものが、どちらにも残る', finalA.length === 5, jaA);
ok('2 台の中身が一致する', jaA === jaB, jaA + '  /  ' + jaB);

// --- 設定は同期に載せない（鍵を配らない）---
const leaked = await A.page.evaluate(() => {
  const s = window.SUNKAN_SYNC.backupText();
  return s.indexOf('cfRoom') >= 0 || s.indexOf('sync:cf') >= 0;
});
ok('合言葉と URL は同期データに入らない', leaked === false);

// --- 状態の表示には、合言葉の末尾だけを出す（丸ごとは出さない）---
// 入力欄には出す（本人が読んで 2 台目に入れるため）。出してはいけないのは
// 「いまの状態」の文で、ここは人に画面を見せることがある。
// 「いまの状態」はダイアログを開いた瞬間に出る。同期直後は結果の文が出ているので、
// 一度閉じて開き直してから読む
await A.page.click('#btn-sync-close');
await until(() => A.page.$eval('#sync-dialog', e => !e.open));
await openSync(A);
const whenText = await A.page.evaluate(() => {
  const el = document.getElementById('sync-status');
  return el ? el.textContent : '';
});
ok('状態の文に合言葉を丸ごと出さない', whenText.indexOf(room) < 0, whenText.slice(0, 120));
ok('同じものを入れたか照合できる末尾は出す',
   whenText.indexOf(room.slice(-4)) >= 0 || whenText === '', whenText.slice(0, 120));

/* --- **どちらの道を使うのかを必ず出す** ---------------------------------
 * 同期には道が 2 つある（置き場 と GitHub の Gist）。使うほうを黙って選ぶので、
 * 2 台が別の道だと**どちらも「同期しました」と出たまま一生すれ違う**。
 * エラーは一度も出ない。実際にこれで「同期が壊れている」ことになっていた。
 * だから、どの道を使うのかと、どこへ書いたのかを必ず画面に出す。
 * ------------------------------------------------------------------- */
ok('使う道が「この道を使います」と出る', /この道を使います/.test(whenText), whenText.slice(0, 240));
ok('もう 1 台と見比べるよう促す', /もう 1 台/.test(whenText), whenText.slice(0, 240));

// 置き場と GitHub の両方が入っているとき、使わないほうに「使いません」と書く
await A.page.evaluate(() => {
  localStorage.setItem('sunkan:sync:token', 'ghp_' + 'x'.repeat(36));
  localStorage.setItem('sunkan:sync:gistId', 'a'.repeat(32));
});
await A.page.click('#btn-sync-close');
await until(() => A.page.$eval('#sync-dialog', e => !e.open));
await openSync(A);
const bothText = await A.page.$eval('#sync-status', e => e.textContent);
ok('両方入れても、使うのは置き場だと分かる', /置き場[\s\S]*この道を使います/.test(bothText), bothText.slice(0, 300));
ok('使わないほうには「使いません」と書く', /使いません/.test(bothText), bothText.slice(0, 300));

// 置き場を外すと、GitHub のほうが「使う道」に変わる
await A.page.evaluate(() => localStorage.removeItem('sunkan:sync:cfUrl'));
await A.page.click('#btn-sync-close');
await until(() => A.page.$eval('#sync-dialog', e => !e.open));
await openSync(A);
const gistText = await A.page.$eval('#sync-status', e => e.textContent);
ok('置き場を外すと GitHub が使う道になる',
   /保存先[\s\S]*この道を使います/.test(gistText) && !/使いません/.test(gistText),
   gistText.slice(0, 300));

// 元に戻す（このあとの検査がまた置き場を使うので）
await A.page.evaluate(u => {
  localStorage.setItem('sunkan:sync:cfUrl', u);
  localStorage.removeItem('sunkan:sync:token');
  localStorage.removeItem('sunkan:sync:gistId');
}, WORKER);
await A.page.click('#btn-sync-close');
await until(() => A.page.$eval('#sync-dialog', e => !e.open));
await openSync(A);

// 同期の知らせにも、どこへ書いたのかを出す
const whereMsg = await syncNow(A);
ok('同期の知らせに、どこへ書いたのかが出る', /置き場（…/.test(whereMsg), whereMsg.slice(0, 160));
ok('知らせにも合言葉を丸ごと出さない', whereMsg.indexOf(room) < 0, whereMsg.slice(0, 160));

// --- 置き場を調べる：2 台で見比べられるものが出るか ---
// 繋がらないときに知りたいのは「向こうに何件あるか」と「合言葉が同じか」。
await A.page.click('#btn-sync-cf-check');
// 置き場との往復が終わって、調べた結果が出るまで
await until(() => A.page.$eval('#sync-cf-status', e => /向こう:/.test(e.textContent)), 20000);
const report = await A.page.$eval('#sync-cf-status', e => e.textContent);
ok('調べた結果が、置き場の欄のすぐ下に出る', report.length > 0, report.slice(0, 80));
ok('向こうの件数が出る', /向こう: 場面 5/.test(report), report.slice(0, 200));
ok('こちらの件数が出る', /こちら: 場面 5/.test(report), report.slice(0, 200));
ok('合言葉の末尾が出る（2 台で見比べられる）', report.indexOf(room.slice(-4)) >= 0);
ok('調べた結果にも合言葉を丸ごと出さない', report.indexOf(room) < 0);

// --- 見張りの穴：カードを直したときも自動で同期するか ---
// fingerprint にカードとシャドーが入っていなかったので、カードだけ直しても
// 自動同期が動かなかった。直したものが、押さずに向こうへ渡るかを見る。
//
// **カードのモードは build 69 で畳んだが、この確かめは残す。** 預かりと
// 突き合わせはそのままにしてあり（画面だけ無くした）、前の端末に残っている
// カードが同期の往復で消えないことを、ここが見張っている。
await A.page.check('#opt-sync-auto');
await until(() => A.page.evaluate(() => localStorage.getItem('sunkan:sync:auto') === '1'), 5000);
// 入にしたこと自体で走る同期が終わるまで待ってから、書き終えた印を控える
const lastOf = () => A.page.evaluate(() => localStorage.getItem('sunkan:sync:last') || '');
await quiet(lastOf, 1500);
const lastBefore = await lastOf();
await A.page.evaluate(() => {
  const k = 'sunkan:cards:items';
  const list = JSON.parse(localStorage.getItem(k) || '[]');
  list.push({ id: 'card-watch-test', deck: 'test', en: 'bring up', ja: '話を持ち出す', ex: '', exja: '', note: '' });
  localStorage.setItem(k, JSON.stringify(list));
});
/* 見張りは 3 秒おき。見つけてから溜めて、それから往復する。
   **書き終えた印（sunkan:sync:last）が進むまで**待つ（決め打ちの 9 秒より短い）。 */
await until(async () => (await lastOf()) !== lastBefore, 25000);
await syncNow(B);
const cardsB = await B.page.evaluate(() => JSON.parse(localStorage.getItem('sunkan:cards:items') || '[]'));
ok('カードを直したときも自動で同期する', cardsB.some(x => x.id === 'card-watch-test'),
   JSON.stringify(cardsB.map(x => x.id)));

// --- URL の打ち間違い（https:// を書かない）---
await A.page.fill('#sync-cf-url', 'sunkan-sync.example.workers.dev');
await A.page.click('#btn-sync-cf-check');
// 足すのは叩いてすぐ。そのあと、この 1 回ぶんの知らせが落ち着くまで見届ける
await until(async () => (await A.page.inputValue('#sync-cf-url')) === 'https://sunkan-sync.example.workers.dev', 10000);
await quiet(() => A.page.$eval('#sync-cf-status', e => e.textContent), 400);
ok('https:// が抜けていたら足す',
   (await A.page.inputValue('#sync-cf-url')) === 'https://sunkan-sync.example.workers.dev',
   await A.page.inputValue('#sync-cf-url'));
// 手元で試すときの 127.0.0.1 は http のまま（https は無い）
await A.page.fill('#sync-cf-url', WORKER + '/');
await A.page.click('#btn-sync-cf-check');
await until(() => A.page.$eval('#sync-cf-status', e => /つながりました/.test(e.textContent)), 20000);
ok('127.0.0.1 は http のまま・末尾の / は落とす',
   (await A.page.inputValue('#sync-cf-url')) === WORKER, await A.page.inputValue('#sync-cf-url'));
ok('戻せばまた繋がる', /つながりました/.test(await A.page.$eval('#sync-cf-status', e => e.textContent)),
   (await A.page.$eval('#sync-cf-status', e => e.textContent)).slice(0, 80));

// --- 置き場の作り方が、画面の中にそろっているか ---
// iPhone から GitHub を開いてコードを選んで写すのは、まず無理。
// 貼り付けるコードは画面が持っていて、cloudflare/worker.mjs と**同じ中身**でなければならない。
const howto = await A.page.$eval('#cf-howto', e => e.textContent);
ok('置き場の作り方が画面にある', howto.length > 0);
ok('D1 の変数名を DB にすると書いてある', /変数名/.test(howto) && /DB/.test(howto), howto.slice(0, 60));
ok('作り方はふだん畳んである', (await A.page.$eval('#cf-howto', e => e.open)) === false);

const shown = await A.page.$eval('#cf-worker-code', e => e.textContent);
const real = fs.readFileSync(new URL('../cloudflare/worker.mjs', import.meta.url), 'utf8');
ok('貼り付けるコードが worker.mjs と同じ', shown.trim() === real.trim(),
   '画面 ' + shown.length + ' 文字 / ファイル ' + real.length + ' 文字');
ok('コピーのボタンがある', (await A.page.$('#btn-cf-code')) !== null);
// 番号が消えていると、どこまでやったか分からなくなる（ul, ol は全体で none にしてある）
await A.page.click('#cf-howto > summary');
await until(() => A.page.$eval('#cf-howto', e => e.open === true));
await calm(A.page);
ok('手順に番号が出る',
   (await A.page.$eval('.dialog-steps', e => getComputedStyle(e).listStyleType)) === 'decimal',
   await A.page.$eval('.dialog-steps', e => getComputedStyle(e).listStyleType));

ok('JS エラーが出ていない', A.errs.length === 0 && B.errs.length === 0, A.errs.concat(B.errs).join(' / '));

await A.ctx.close(); await B.ctx.close();
await browser.close();
console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
