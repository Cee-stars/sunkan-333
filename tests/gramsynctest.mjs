/* 文法予測が 2 台で揃うか（規則・例文・予定・記録・段・消す）。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/fake-worker.mjs 8600 &
 *   node tests/gramsynctest.mjs
 *
 * **ここは CONTRACT の「項目を足すときに必ず 4 か所そろえる」の見張り。**
 * 実際にカードは `clean()` への書き忘れで「書き出しには入っているのに
 * 読み込むと 0 枚」になった。同じことを文法予測で起こさないためのもの。
 *
 * とくに見ているのは次の 3 つ。
 *   ・予定（srs）の添字は**規則 id**なので、例文を消しても予定が消えない
 *   ・記録（log）は**両方の端末のぶんを混ぜる**。片方を捨てると段が巻き戻る
 *   ・同じ時刻の記録は 1 つだけ（2 台で二重に数えない）
 *
 * 置き場は `cloudflare/worker.mjs` をそのまま動かしている（tests/fake-worker.mjs）。
 * **部屋は走らせるたびに別にする**（使い回すと前の回のぶんが残って件数が合わない）。
 */
const { chromium } = await import('/opt/node-tools/node_modules/playwright/index.mjs');
const W = `http://127.0.0.1:${process.env.WPORT || '8600'}`;
const ROOM = 'gramsync-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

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
const ok = (n, c, e = '') => {
  c ? (pass++, console.log('  PASS  ' + n)) : (bad++, console.log('  FAIL  ' + n + (e ? '  → ' + e : '')));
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

const state = d => d.p.evaluate(() => ({
  rules: JSON.parse(localStorage.getItem('sunkan:gram:rules') || '[]').map(x => x.id).sort(),
  items: JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]').map(x => x.id).sort(),
  srs: JSON.parse(localStorage.getItem('sunkan:gram:srs') || '{}'),
  seen: JSON.parse(localStorage.getItem('sunkan:gram:seen') || '{}'),
  log: JSON.parse(localStorage.getItem('sunkan:gram:log') || '{}')
}));

const A = await dev(1180), B = await dev(390);

/* ---------------------------------------------------------------
 * 1. A で答える → B に渡る
 * ------------------------------------------------------------- */
await A.p.evaluate(() => {
  // 予定と記録を直に置く（画面を通さず、同期だけを見たいので）
  localStorage.setItem('sunkan:gram:srs', JSON.stringify({
    'gr-there': { s: 3, d: 5, due: Date.now() + 3 * 86400000, last: 1000, reps: 1, lapses: 0, streak: 1, step: 0, state: 'review' }
  }));
  localStorage.setItem('sunkan:gram:log', JSON.stringify({
    'gr-there': [{ at: 1000, g: 3, iv: 3 }]
  }));
  localStorage.setItem('sunkan:gram:seen', JSON.stringify({
    'gi-13': { at: 1000, g: 3, q: 1 }
  }));
});

console.log('A 同期1:', await sync(A));
const msgB1 = await sync(B);
console.log('B 同期1:', msgB1);
const b1 = await state(B);

/* **文法予測だけが届いた回に、ちゃんと「取り込みました」と言うか。**
 * 「何か届いたか」の旗の式が 3 か所に写してあり、gram を足したとき 1 か所
 * 書き落としていた。中身は入るので、言わないことに誰も気付けない。
 * いまは `anyHit()` 1 本にまとめてあるが、戻ったらここで落ちる。 */
ok('文法予測だけ届いた回も「取り込みました」と言う', /取り込みました/.test(msgB1), msgB1);

ok('規則が B に渡る（5 個）', b1.rules.length === 5, JSON.stringify(b1.rules));
ok('例文が B に渡る（38 文）', b1.items.length === 38, String(b1.items.length));
ok('予定（srs）が B に渡る', !!b1.srs['gr-there'], JSON.stringify(Object.keys(b1.srs)));
ok('予定の添字は**規則 id**', Object.keys(b1.srs).every(k => /^gr/.test(k)),
   JSON.stringify(Object.keys(b1.srs)));
ok('記録（log）が B に渡る', (b1.log['gr-there'] || []).length === 1,
   JSON.stringify(b1.log['gr-there']));
ok('「最後に出した」が B に渡る', !!b1.seen['gi-13'], JSON.stringify(Object.keys(b1.seen)));
ok('「これでもいい?」の旗も渡る', b1.seen['gi-13'] && b1.seen['gi-13'].q === 1,
   JSON.stringify(b1.seen['gi-13']));

/* ---------------------------------------------------------------
 * 2. 両方の端末で別々に答える → 記録が混ざる（片方が消えない）
 * ------------------------------------------------------------- */
await A.p.evaluate(() => {
  const log = JSON.parse(localStorage.getItem('sunkan:gram:log') || '{}');
  log['gr-there'] = (log['gr-there'] || []).concat([{ at: 2000, g: 4, iv: 9 }]);
  localStorage.setItem('sunkan:gram:log', JSON.stringify(log));
});
await B.p.evaluate(() => {
  const log = JSON.parse(localStorage.getItem('sunkan:gram:log') || '{}');
  log['gr-there'] = (log['gr-there'] || []).concat([{ at: 3000, g: 3, iv: 20 }]);
  localStorage.setItem('sunkan:gram:log', JSON.stringify(log));
});
console.log('A 同期2:', await sync(A));
console.log('B 同期2:', await sync(B));
console.log('A 同期3:', await sync(A));

const a2 = await state(A), b2 = await state(B);
const ats = (s) => (s.log['gr-there'] || []).map(e => e.at).sort((x, y) => x - y);

ok('両方の端末のぶんが混ざる（1000・2000・3000）',
   JSON.stringify(ats(a2)) === JSON.stringify([1000, 2000, 3000]), JSON.stringify(ats(a2)));
ok('2 台の記録が一致する', JSON.stringify(ats(a2)) === JSON.stringify(ats(b2)),
   JSON.stringify(ats(a2)) + ' / ' + JSON.stringify(ats(b2)));
ok('記録は古い順に並ぶ（段をこれから数えるので順が要る）',
   ats(a2).every((v, i, arr) => i === 0 || arr[i - 1] <= v), JSON.stringify(ats(a2)));

// 同じ時刻の記録は 1 つだけ（2 台で二重に数えない）
await B.p.evaluate(() => {
  const log = JSON.parse(localStorage.getItem('sunkan:gram:log') || '{}');
  log['gr-there'] = (log['gr-there'] || []).concat([{ at: 2000, g: 4, iv: 9 }]);
  localStorage.setItem('sunkan:gram:log', JSON.stringify(log));
});
console.log('B 同期4:', await sync(B));
const b3 = await state(B);
ok('同じ時刻の記録は二重にならない',
   JSON.stringify(ats(b3)) === JSON.stringify([1000, 2000, 3000]), JSON.stringify(ats(b3)));

/* ---------------------------------------------------------------
 * 3. 段（二択 → タイプ）が 2 台でそろう
 * ------------------------------------------------------------- */
const stageOf = d => d.p.evaluate(() => {
  const log = JSON.parse(localStorage.getItem('sunkan:gram:log') || '{}')['gr-there'] || [];
  let m = 'pick', run = 0;
  for (const e of log) {
    const ok2 = e.g >= 3;
    if (m === 'pick') { run = ok2 ? run + 1 : 0; if (run >= 3) { m = 'type'; run = 0; } }
    else { run = ok2 ? 0 : run + 1; if (run >= 2) { m = 'pick'; run = 0; } }
  }
  return m;
});
const sa = await stageOf(A), sb = await stageOf(B);
ok('3 回続けて出たので、段がタイプに上がっている', sa === 'type', sa);
ok('段が 2 台でそろう', sa === sb, sa + ' / ' + sb);

/* ---------------------------------------------------------------
 * 4. 消したものが戻ってこない
 * ------------------------------------------------------------- */
await A.p.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]');
  const gone = items.filter(x => x.id !== 'gi-13');
  localStorage.setItem('sunkan:gram:items', JSON.stringify(gone));
  window.SUNKAN_SYNC.recordDelete('gramitem:gi-13');
});
console.log('A 同期5:', await sync(A));
console.log('B 同期5:', await sync(B));
const b4 = await state(B);
ok('消した例文が B からも消える', b4.items.indexOf('gi-13') < 0, String(b4.items.length));
ok('消した例文の記録も連れて戻らない', !b4.seen['gi-13'], JSON.stringify(Object.keys(b4.seen)));
ok('例文を 1 つ消しても、規則の予定は残る', !!b4.srs['gr-there'],
   JSON.stringify(Object.keys(b4.srs)));

console.log('A 同期6:', await sync(A));
const a4 = await state(A);
ok('消したものが A に戻らない', a4.items.indexOf('gi-13') < 0, String(a4.items.length));

/* ---------------------------------------------------------------
 * 4b. 消した規則にぶら下がった例文を、連れて戻らない
 *
 * 規則を消した端末は**自分の例文**に墓標を立てるが、もう片方が
 * その規則に足した例文には墓標が無い。そのまま残すと、出題もされず
 * ✎ でも開けず消すこともできない例文が居座り、件数だけ合わなくなる。
 * ------------------------------------------------------------- */
await B.p.evaluate(() => {
  // B がその規則に 1 つ足した（A はこれを知らない）
  const items = JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]');
  items.push({ id: 'gi-orphan', rule: 'gr-oneof', en: 'One of / my friends / lives here.',
               ja: '友だちの 1 人 / がここに住んでいる', a: 0, created: Date.now() });
  localStorage.setItem('sunkan:gram:items', JSON.stringify(items));
});
console.log('B 同期6:', await sync(B));

await A.p.evaluate(() => {
  // A が規則ごと消す（自分の例文には墓標が立つ）
  const items = JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]');
  const rules = JSON.parse(localStorage.getItem('sunkan:gram:rules') || '[]');
  items.filter(x => x.rule === 'gr-oneof').forEach(function (it) {
    window.SUNKAN_SYNC.recordDelete('gramitem:' + it.id);
  });
  localStorage.setItem('sunkan:gram:items', JSON.stringify(items.filter(x => x.rule !== 'gr-oneof')));
  localStorage.setItem('sunkan:gram:rules', JSON.stringify(rules.filter(x => x.id !== 'gr-oneof')));
  window.SUNKAN_SYNC.recordDelete('gramrule:gr-oneof');
});
console.log('A 同期7:', await sync(A));
console.log('B 同期7:', await sync(B));

const a5 = await state(A), b5 = await state(B);
ok('消した規則が 2 台から消える',
   a5.rules.indexOf('gr-oneof') < 0 && b5.rules.indexOf('gr-oneof') < 0,
   JSON.stringify(a5.rules) + ' / ' + JSON.stringify(b5.rules));
ok('★ 相手が足した例文も、規則ごと消える（行き先の無い例文を残さない）',
   a5.items.indexOf('gi-orphan') < 0 && b5.items.indexOf('gi-orphan') < 0,
   'A=' + a5.items.length + ' B=' + b5.items.length);
ok('ほかの規則の例文は巻き添えにしない',
   a5.items.length === b5.items.length && a5.items.length >= 25,
   'A=' + a5.items.length + ' B=' + b5.items.length);

/* ---------------------------------------------------------------
 * 5. 文法予測を知らない古い版と同期しても消えない
 * ------------------------------------------------------------- */
// **件数は決め打ちにしない。** 上の段で規則を 1 つ消しているので、
// ここで見たいのは「数が変わらないこと」であって、特定の数ではない
const survives = await A.p.evaluate(() => {
  const before = {
    rules: JSON.parse(localStorage.getItem('sunkan:gram:rules') || '[]').length,
    items: JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]').length
  };
  const text = window.SUNKAN_SYNC.backupText({});
  const d = JSON.parse(text);
  delete d.gram;                       // 古い版のつもり
  window.SUNKAN_SYNC.takeBackupText(JSON.stringify(d));
  return {
    before: before,
    rules: JSON.parse(localStorage.getItem('sunkan:gram:rules') || '[]').length,
    items: JSON.parse(localStorage.getItem('sunkan:gram:items') || '[]').length
  };
});
ok('gram を知らない古い版と同期しても規則が消えない',
   survives.rules === survives.before.rules && survives.rules > 0, JSON.stringify(survives));
ok('gram を知らない古い版と同期しても例文が消えない',
   survives.items === survives.before.items && survives.items > 0, JSON.stringify(survives));

ok('A にエラーが出ていない', A.errs.length === 0, A.errs.join(' / '));
ok('B にエラーが出ていない', B.errs.length === 0, B.errs.join(' / '));

await A.ctx.close(); await B.ctx.close();
await b.close();
console.log(`\n==== ${pass} PASS / ${bad} FAIL ====`);
process.exit(bad ? 1 : 0);
