/* 構文の見出し（同じ構文の文をひとかたまりに見せる）。
 *
 * 使い方:
 *   python3 -m http.server 8599 --bind 127.0.0.1 &
 *   node tests/grouptest.mjs
 *
 * **390px と 1180px の両方**で走る。見ているのは次の 7 こと。
 *   ・メモの先頭「構文名（意味）：」から、大きい字と小さい字の見出しができる
 *   ・見出しは**続けて 2 文以上**のときだけ出る（1 文だけなら出さない）
 *   ・件数が合う
 *   ・絞り込みで行が消えたら、そのかたまりの見出しも消える／件数が減る
 *   ・シャッフル中は見出しを出さない（並びが崩れているため）
 *   ・見出しは行として数えられない（番号がずれない）
 *   ・どこでもエラーが出ない
 */
const PLAYWRIGHT = process.env.PLAYWRIGHT_PKG || '/opt/node-tools/node_modules/playwright/index.mjs';
const { chromium } = await import(PLAYWRIGHT);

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

/* 2 文ずつの 2 かたまり ＋ 1 文だけのかたまり（見出しを出さないほう）＋ メモなし */
const SRC = [
  'JA: もっと早く寝ていたら、今こんなに眠くないのに。',
  "EN: If I'd gone to bed earlier, I wouldn't be so sleepy now.",
  'MEMO: 混合仮定法（あの時〜していたら、今〜なのに）：If + 過去完了 → would + 原形',
  '---',
  'JA: 傘を持ってきていたら、今濡れていないのに。',
  "EN: If I'd brought an umbrella, I wouldn't be wet now.",
  'MEMO: 混合仮定法（あの時〜していたら、今〜なのに）：前半は過去、後半は今',
  '---',
  'JA: もっと寝る時間があればいいのに。',
  'EN: I wish I had more time to sleep.',
  'MEMO: I wish（〜ならいいのに）：I wish + 過去形',
  '---',
  'JA: あんなこと言わなければよかった。',
  "EN: I wish I hadn't said that.",
  "MEMO: I wish（〜ならいいのに）：hadn't + 過去分詞",
  '---',
  'JA: 彼女は母親に似ている。',
  'EN: She takes after her mother.',
  'MEMO: take after：〜に似ている',
  '---',
  'JA: 今どこにいますか。',
  'EN: Where are you now?'
].join('\n');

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

  /* 画面が変わりきるのを待つ道具。決め打ちで寝るかわりに、
     **見えている行や見出しの数が動くまで**待つ（絞り込みは 120ms 溜めてから効く）。 */
  const nRows = () => p.$$eval('#rows .row', els => els.length);
  const nShown = () => p.$$eval('#rows .row:not([hidden])', els => els.length);
  const nHeads = () => p.$$eval('#rows .row-group', els => els.length);
  /** read() の値が動くまで待ってから、描き直しの終わりまで待つ */
  const changed = async (read, act) => {
    const was = await read();
    await act();
    await until(async () => (await read()) !== was, 15000);
    await calm(p);
  };

  // 入れる
  await p.click('#btn-drill-import');
  await p.waitForSelector('#import-text', { state: 'visible' });
  await calm(p);
  await p.selectOption('#import-target', '');
  await p.fill('#import-name', 'GrammarSchool');
  await p.fill('#import-text', SRC);
  await changed(nRows, () => p.click('#btn-import-save'));
  await quiet(nRows, 300);

  const heads = () => p.$$eval('#rows .row-group', els => els.map(e => ({
    title: (e.querySelector('.row-group-title').childNodes[0].textContent || '').trim(),
    count: (e.querySelector('.row-group-count') || {}).textContent || '',
    sub: (e.querySelector('.row-group-sub') || {}).textContent || ''
  })));

  let h = await heads();
  ok('見出しは 2 つ（1 文だけのかたまりには出さない）', h.length === 2, JSON.stringify(h));
  ok('1 つめの大きい字が「混合仮定法」', h[0] && h[0].title === '混合仮定法', JSON.stringify(h[0]));
  ok('1 つめの小さい字がかっこの中', h[0] && h[0].sub === 'あの時〜していたら、今〜なのに', JSON.stringify(h[0]));
  ok('1 つめの件数が 2 文', h[0] && h[0].count === '2 文', JSON.stringify(h[0]));
  ok('2 つめが「I wish」', h[1] && h[1].title === 'I wish', JSON.stringify(h[1]));
  ok('take after（1 文だけ）には見出しが無い',
    !h.some(x => /take after/.test(x.title)), JSON.stringify(h));

  // 見出しは行として数えない（番号がずれない）
  const nums = await p.$$eval('#rows .row:not([hidden]) .cell--num', els => els.map(e => e.textContent));
  ok('番号が 1 から順に振られている', nums.join(',') === '1,2,3,4,5,6', nums.join(','));
  ok('行の数は 6（見出しは .row ではない）',
    (await p.$$eval('#rows .row', e => e.length)) === 6);

  // 見出しは押せない（押しても行が開かない）
  const before = await p.$$eval('#rows .row.is-revealed', e => e.length);
  await p.click('#rows .row-group');
  await calm(p);
  ok('見出しを押しても行は開かない',
    (await p.$$eval('#rows .row.is-revealed', e => e.length)) === before);

  // 絞り込み（検索）で、残った文のぶんだけになる
  await changed(nShown, () => p.fill('#search', 'wish'));
  h = await heads();
  ok('検索すると「I wish」だけが残る', h.length === 1 && h[0].title === 'I wish', JSON.stringify(h));
  ok('検索後の件数も合う', h[0] && h[0].count === '2 文', JSON.stringify(h[0]));

  await changed(nShown, () => p.fill('#search', '眠くない'));
  h = await heads();
  ok('1 文しか残らない絞り込みでは見出しを出さない', h.length === 0, JSON.stringify(h));

  await changed(nShown, () => p.fill('#search', ''));
  ok('検索を消すと見出しが戻る', (await heads()).length === 2);

  // シャッフル中は出さない
  await changed(nHeads, () => p.click('#btn-shuffle'));
  ok('シャッフル中は見出しを出さない', (await heads()).length === 0);
  await changed(nHeads, () => p.click('#btn-shuffle'));
  ok('元の順に戻すと見出しも戻る', (await heads()).length === 2);

  /* 行のメモは、見出しに出したぶん（「〜：」）を省く。
     シャッフルで見出しが消えたら、元のメモに戻す（構文名が行から消えないように） */
  const firstNote = () => p.$eval('#rows .row .note', e => e.textContent.trim());
  ok('見出しがある行のメモは、構文名を省いた残りだけ',
    (await firstNote()) === 'If + 過去完了 → would + 原形', await firstNote());
  await changed(nHeads, () => p.click('#btn-shuffle'));
  const anyFull = await p.$$eval('#rows .note', els => els.some(e => /^混合仮定法/.test(e.textContent.trim())));
  ok('シャッフル中は元のメモ（構文名つき）に戻る', anyFull);
  await changed(nHeads, () => p.click('#btn-shuffle'));
  ok('元の順に戻すとまた省かれる',
    (await firstNote()) === 'If + 過去完了 → would + 原形', await firstNote());

  /* 縞模様は**見えている行の順**。見出しや、絞り込みで消えた行を数に入れると崩れる */
  const stripes = () => p.$$eval('#rows .row:not([hidden])',
    els => els.map(e => e.classList.contains('is-alt') ? 1 : 0).join(''));
  ok('見出しがあっても縞が 1 行おき', (await stripes()) === '010101', await stripes());
  await changed(nShown, () => p.fill('#search', 'wish'));
  ok('絞り込んでも縞が 1 行おき', (await stripes()) === '01', await stripes());
  await changed(nShown, () => p.fill('#search', ''));
  ok('検索を消すと縞も戻る', (await stripes()) === '010101', await stripes());

  /* 収録セット「GrammarSchool」が入っていて、構文ごとの帯に分かれて出る */
  const gsValue = await p.$$eval('#deck-select option', els => {
    const hit = els.filter(e => /GrammarSchool/.test(e.textContent))
      .filter(e => e.value !== '')[0];
    return hit ? hit.value : '';
  });
  ok('収録セットに GrammarSchool がある', !!gsValue, gsValue);
  if (gsValue) {
    await changed(nRows, () => p.selectOption('#deck-select', gsValue));
    await quiet(nRows, 300);
    ok('63 文ある', (await p.$$eval('#rows .row', e => e.length)) === 63,
      String(await p.$$eval('#rows .row', e => e.length)));
    const gh = await heads();
    ok('帯は 13 こ', gh.length === 13, JSON.stringify(gh));
    ok('見出しが構文の名前になっている',
      gh.map(x => x.title).join('|')
        === '混合仮定法|I wish|as if / like|with + O + 分詞|If S should V|If S were to V'
          + '|関係副詞 where|関係副詞 when|関係副詞 why|関係副詞 how'
          + "|Why can't you 〜?|Why don't you 〜?|Why didn't you 〜?",
      JSON.stringify(gh.map(x => x.title)));
    ok('かっこの中は 付帯状況（4 つめ）', gh[3] && gh[3].sub === '付帯状況', JSON.stringify(gh[3]));
    ok('かっこの中は 万一〜したら（5 つめ）', gh[4] && gh[4].sub === '万一〜したら', JSON.stringify(gh[4]));
    ok('かっこの中は 仮に〜するとしたら（6 つめ）',
      gh[5] && gh[5].sub === '仮に〜するとしたら', JSON.stringify(gh[5]));
    ok('関係副詞のかっこの中',
      gh.slice(6, 10).map(x => x.sub).join('|') === '〜する場所|〜する時|〜する理由|〜のやり方',
      JSON.stringify(gh.slice(6, 10).map(x => x.sub)));
    ok('Why 〜? のかっこの中',
      gh.slice(10).map(x => x.sub).join('|')
        === 'できない理由をきく|しない理由をきく|しなかった理由をきく',
      JSON.stringify(gh.slice(10).map(x => x.sub)));
    ok('with の帯は 6 文、Why 〜? の 3 つは 4 文、ほかは 5 文ずつ',
      gh.map(x => x.count).join('|')
        === '5 文|5 文|5 文|6 文|5 文|5 文|5 文|5 文|5 文|5 文|4 文|4 文|4 文',
      JSON.stringify(gh.map(x => x.count)));
  }

  /* 収録セット「構文」も、5 つの帯に分かれて出る */
  const kbValue = await p.$$eval('#deck-select option', els => {
    const hit = els.filter(e => e.textContent.trim() === '構文').filter(e => e.value !== '')[0];
    return hit ? hit.value : '';
  });
  ok('収録セットに 構文 がある', !!kbValue, kbValue);
  if (kbValue) {
    await changed(nRows, () => p.selectOption('#deck-select', kbValue));
    await quiet(nRows, 300);
    ok('25 文ある', (await p.$$eval('#rows .row', e => e.length)) === 25,
      String(await p.$$eval('#rows .row', e => e.length)));
    const kh = await heads();
    ok('帯は 5 つ', kh.length === 5, JSON.stringify(kh));
    ok('見出しが構文の形になっている',
      kh.map(x => x.title).join('|')
        === "I don't V that much|Mostly, I V|I don't like N, so V|my portion of N|some other N to V",
      JSON.stringify(kh.map(x => x.title)));
    ok('かっこの中（1 つめ）は そんなに〜しない', kh[0] && kh[0].sub === 'そんなに〜しない',
      JSON.stringify(kh[0]));
    ok('どの帯も 5 文', kh.every(x => x.count === '5 文'), JSON.stringify(kh.map(x => x.count)));
  }

  /* 収録セット「シャンチー」は、わざと疑問文の形が混ざっているので帯を出さない */
  const scValue = await p.$$eval('#deck-select option', els => {
    const hit = els.filter(e => e.textContent.trim() === 'シャンチー').filter(e => e.value !== '')[0];
    return hit ? hit.value : '';
  });
  ok('収録セットに シャンチー がある', !!scValue, scValue);
  if (scValue) {
    await changed(nRows, () => p.selectOption('#deck-select', scValue));
    await quiet(nRows, 300);
    ok('30 文ある', (await p.$$eval('#rows .row', e => e.length)) === 30,
      String(await p.$$eval('#rows .row', e => e.length)));
    const sh = await heads();
    ok('帯は 1 つも出ない', sh.length === 0, JSON.stringify(sh));
    const first = await p.$eval('#rows .row', e => e.innerText);
    ok('1 文めが出ている', /Is there a driver on the bus\?/.test(first), first);
  }

  ok('最後までエラーなし', errs.length === 0, errs.join(' / '));
  await ctx.close();
}

await b.close();
console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
