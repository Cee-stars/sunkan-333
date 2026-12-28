/* テストをまとめて走らせる（何本かいっぺんに）。
 *
 * 使い方:
 *   node tests/run.mjs                            全部（同時は CPU の数 ＋ 2、上限 6 本）
 *   node tests/run.mjs --jobs 6                   同時の本数を変える（JOBS=6 でも同じ）
 *   node tests/run.mjs grouptest emptysettest     名前を並べると、そのぶんだけ
 *
 * していること。
 *   ・`tests/*.mjs` を自分で見つける（`fake-worker.mjs` と自分は外す）。
 *     テストを 1 本足しても、ここを直さなくていい。
 *   ・置き場（8599 の静的配信と 8600 の確かめ用置き場）は、まだ上がっていなければ
 *     自分で上げる。**自分で上げたぶんだけ**終わりに落とす（Ctrl-C でも、落ちたときでも）。
 *     別の作業が先に上げていたら、それをそのまま借りる（取り合いにしない）。
 *   ・出てくる字は 1 本ごとに溜めておいて、その 1 本が終わった時にまとめて出す
 *     （同時に走らせると、混ざったまま出てきて読めなくなるため）。
 *   ・終わりに、1 本ごとの PASS / FAIL とかかった秒、合計、実時間を並べる。
 *   ・1 本でも落ちたら、終了コードは 0 以外。
 *
 * **どのテストの中身にも手を出さない。**ここは走らせ役だけ。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');          // 配信するのはリポジトリの根
const TIMES = path.join(HERE, '.runtimes.json'); // かかった秒の覚え書き（git には入れない）
const APP_PORT = 8599;                           // 静的配信（テストが見に行く先）
const WORKER_PORT = 8600;                        // 確かめ用の置き場（同期まわりが使う）

const HELP = `node tests/run.mjs [--jobs N] [テスト名 ...]

  --jobs N, -j N   同時に走らせる本数（既定は CPU の数 ＋ 2、上限 6／JOBS=N でも指定できる）
  --help, -h       これ

  テスト名は tests/ のファイル名から .mjs を取ったもの（例: grouptest）。
  何も書かなければ tests/*.mjs を全部走らせる。`;

/* ---- 言われたこと（引数）を読む ---- */
const argv = process.argv.slice(2);
let jobs = Number(process.env.JOBS) || 0;
const want = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
  if (a === '--jobs' || a === '-j') { jobs = Number(argv[++i]); continue; }
  if (a.startsWith('--jobs=')) { jobs = Number(a.slice(7)); continue; }
  if (a.startsWith('-')) { console.error('知らない指定です: ' + a + '\n\n' + HELP); process.exit(2); }
  want.push(a.replace(/^tests\//, '').replace(/\.mjs$/, ''));
}

/* 既定の本数。テストは**ほとんど待っている時間**（画面の落ち着きや読み上げを待つ）なので、
 * CPU の数ぴったりより少し多く走らせたほうが速く終わる。実測（4 コア・16GB）では
 * 1 本 343 秒 → 2 本 176 秒 → 4 本 98 秒 → 6 本 66 秒 で、6 本までは素直に縮む。
 * そこで **CPU の数 ＋ 2、上限 6**。
 * Chromium は 1 本あたり 0.4〜0.6GB 使うので、メモリ（1 本 0.7GB 見ておく）でも頭を打つ。 */
if (!Number.isFinite(jobs) || jobs < 1) {
  jobs = Math.max(1, Math.min(6, os.cpus().length + 2,
    Math.floor(os.totalmem() / (0.7 * 1024 * 1024 * 1024))));
}

/* ---- 走らせるものを見つける ---- */
const SKIP = new Set(['fake-worker.mjs', 'run.mjs']);
const all = fs.readdirSync(HERE)
  .filter(f => f.endsWith('.mjs') && !SKIP.has(f))
  .map(f => f.slice(0, -4));
let files = all;
if (want.length) {
  const miss = want.filter(w => !all.includes(w));
  if (miss.length) {
    console.error('そんなテストはありません: ' + miss.join(', ') +
      '\n  あるのは: ' + all.join(' '));
    process.exit(2);
  }
  files = [...new Set(want)];
}

/* ---- 遅いものから先に出す ---- */
/* 最後に長いのが 1 本だけ残ると、そのあいだ他の枠が遊ぶ。だから重い順に投げる。
 * 走らせたあとは tests/.runtimes.json に秒を書いておき、次からはそれで並べ替える
 * （テストが増えても、ここを書き直さなくて済むように）。
 * 下の表は、その覚え書きがまだ無いとき用（2026-12-28 に 1 本ずつ測った秒）。
 * 覚え書きにも表にも無いテスト（＝足したばかり）は、いちばん遅いものとみなして先に出す。 */
const KNOWN = {
  chunkplaytest: 59, playlisttest: 50, drillttstest: 28, ttstest: 23, synctest: 21,
  gramtest: 20, grouptest: 16, phrasetest: 16, modetest: 15, gramsynctest: 14,
  scenetest: 14, listensynctest: 12, listentest: 11, roomswitchtest: 9,
  emptysettest: 8, gaptest: 8, entertest: 8, listenseedtest: 6, srstest: 5,
  voicetest: 1
};
const UNKNOWN = 1e9;
let recorded = {};
try { recorded = JSON.parse(fs.readFileSync(TIMES, 'utf8')); } catch { /* 無くてよい */ }
const cost = n => Number(recorded[n]) || KNOWN[n] || UNKNOWN;
files = files.slice().sort((a, b) => cost(b) - cost(a) || a.localeCompare(b));

/* ---- 置き場を上げる（上がっていれば借りる） ---- */
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** その口がもう開いているか。開いていれば誰かが先に上げている。 */
function listening(port) {
  return new Promise(res => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const end = v => { if (!done) { done = true; s.destroy(); res(v); } };
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
    s.setTimeout(800, () => end(false));
  });
}

const started = [];   // 自分で上げたぶんだけ入れる。落とすのもこれだけ。

async function ensure(port, label, cmd, args) {
  if (await listening(port)) {
    console.log(`  ${label}（${port}）は先に上がっていました。そのまま借ります。`);
    return;
  }
  const ch = spawn(cmd, args, { cwd: ROOT, stdio: 'ignore' });
  started.push({ port, label, ch });
  for (let i = 0; i < 150; i++) {            // 15 秒まで待つ
    await sleep(100);
    if (await listening(port)) { console.log(`  ${label}（${port}）を上げました。`); return; }
    if (ch.exitCode !== null) break;
  }
  throw new Error(`${label}（${port}）が上がりませんでした`);
}

/** 自分で上げたぶんを落とす。借りたものには触らない。 */
let stopped = false;
function stopStarted() {
  if (stopped) return;
  stopped = true;
  for (const s of started) { try { s.ch.kill('SIGTERM'); } catch { /* もう居ない */ } }
}

const running = new Set();   // いま走っているテスト（Ctrl-C のとき一緒に止める）
function stopAll() {
  for (const ch of running) { try { ch.kill('SIGTERM'); } catch { /* もう居ない */ } }
  stopStarted();
}
process.on('exit', stopStarted);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { console.log('\n中断しました。'); stopAll(); process.exit(130); });
}

/* ---- 1 本走らせる ---- */
function runOne(name) {
  return new Promise(res => {
    const t0 = Date.now();
    const ch = spawn(process.execPath, [path.join(HERE, name + '.mjs')],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(ch);
    const buf = [];
    ch.stdout.on('data', d => buf.push(d));
    ch.stderr.on('data', d => buf.push(d));
    const finish = (code, extra) => {
      running.delete(ch);
      const out = Buffer.concat(buf).toString() + (extra || '');
      /* 各テストは終わりに「N PASS / M FAIL」と出す。そこを数える。
       * 出る前に落ちたときのために、行数からも数えられるようにしておく。 */
      const m = [...out.matchAll(/(\d+)\s*PASS\s*\/\s*(\d+)\s*FAIL/g)].pop();
      const pass = m ? Number(m[1]) : (out.match(/^\s*PASS\s/gm) || []).length;
      const fail = m ? Number(m[2]) : (out.match(/^\s*FAIL\s/gm) || []).length;
      res({ name, code, out, pass, fail, sec: (Date.now() - t0) / 1000 });
    };
    ch.once('error', e => finish(null, '\n走らせられませんでした: ' + e.message + '\n'));
    ch.once('close', code => finish(code));
  });
}

/* ---- 出し方 ---- */
/* 日本語は 1 字で 2 字ぶんの幅を取る。そのぶんを見ないと表の桁が揃わない。 */
const width = s => [...String(s)]
  .reduce((n, c) => n + (/[\u3000-\u30ff\u4e00-\u9fff\uff01-\uff60]/.test(c) ? 2 : 1), 0);
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));
const padL = (s, n) => ' '.repeat(Math.max(0, n - width(s))) + String(s);
const mmss = sec => (sec >= 60 ? Math.floor(sec / 60) + ' 分 ' + Math.round(sec % 60) + ' 秒'
  : sec.toFixed(1) + ' 秒');

function report(r, n, total) {
  const bad = r.code !== 0 || r.fail > 0;
  console.log(`\n${'─'.repeat(64)}\n[${n}/${total}] ${r.name}  ` +
    `${r.pass} PASS / ${r.fail} FAIL  ${r.sec.toFixed(1)}s  ` +
    `${bad ? '← ここが落ちています' : 'ok'}\n${'─'.repeat(64)}`);
  process.stdout.write(r.out.replace(/\n*$/, '\n'));
  if (r.code !== 0) console.log(`  （終了コード ${r.code}）`);
}

/* ---- ここから本番 ---- */
const wall0 = Date.now();
console.log(`同時 ${jobs} 本で ${files.length} 本を走らせます（${os.cpus().length} コア）。`);

try {
  await ensure(APP_PORT, '静的配信', 'python3',
    ['-m', 'http.server', String(APP_PORT), '--bind', '127.0.0.1']);
  await ensure(WORKER_PORT, '確かめ用の置き場', process.execPath,
    [path.join(HERE, 'fake-worker.mjs'), String(WORKER_PORT)]);
} catch (e) {
  console.error('  ' + e.message);
  stopStarted();                 // 片方だけ上がっていたら、それは落とす
  process.exit(1);
}

/* 借りた配信が**別の作業場**の根を配っていることがある（版が食い違って、
 * 直したはずのものが直っていないように見える）。止めるほどではないので、言うだけ。 */
try {
  const got = (await (await fetch(`http://127.0.0.1:${APP_PORT}/version.json`)).text()).trim();
  const mine = fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8').trim();
  if (got !== mine) {
    console.log(`  ※ ${APP_PORT} が配っているのは別の作業場のようです。` +
      `\n     配信: ${got}\n     手元: ${mine}`);
  }
} catch { /* 見られなくても走らせる */ }

const results = [];
let next = 0, done = 0;
async function slot() {
  while (next < files.length) {
    const r = await runOne(files[next++]);
    results.push(r);
    report(r, ++done, files.length);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, slot));
const wall = (Date.now() - wall0) / 1000;

stopStarted();

/* ---- 次に並べ替えるための覚え書き ---- */
try {
  for (const r of results) if (r.code === 0) recorded[r.name] = Number(r.sec.toFixed(1));
  fs.writeFileSync(TIMES, JSON.stringify(recorded, null, 1) + '\n');
} catch { /* 書けなくても困らない */ }

/* ---- まとめ ---- */
const order = new Map(files.map((f, i) => [f, i]));
results.sort((a, b) => order.get(a.name) - order.get(b.name));
const w = Math.max(12, ...results.map(r => r.name.length));
console.log(`\n${'='.repeat(64)}\nまとめ（同時 ${jobs} 本）\n${'='.repeat(64)}`);
console.log(`  ${pad('テスト', w)}  ${padL('PASS', 5)} ${padL('FAIL', 5)} ${padL('秒', 7)}`);
let pass = 0, fail = 0, bad = [];
for (const r of results) {
  pass += r.pass; fail += r.fail;
  const ng = r.code !== 0 || r.fail > 0;
  if (ng) bad.push(r.name);
  console.log(`  ${pad(r.name, w)}  ${padL(r.pass, 5)} ${padL(r.fail, 5)} ${padL(r.sec.toFixed(1), 7)}` +
    (ng ? `   ← 落ちた（終了コード ${r.code}）` : ''));
}
console.log(`  ${'-'.repeat(w + 22)}`);
console.log(`  ${pad('合計', w)}  ${padL(pass, 5)} ${padL(fail, 5)} ` +
  `${padL(results.reduce((s, r) => s + r.sec, 0).toFixed(1), 7)}`);
console.log(`\n  実時間 ${mmss(wall)}（走らせた合計は ` +
  `${mmss(results.reduce((s, r) => s + r.sec, 0))}）`);
if (bad.length) console.log(`\n  落ちたのは ${bad.length} 本: ${bad.join(' ')}`);
else console.log('\n  ぜんぶ通りました。');

process.exit(bad.length ? 1 : 0);
