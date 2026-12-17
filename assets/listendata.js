/* リスニング — 内蔵の文（収録）
   瞬間英作文の assets/data.js と同じ役目。ここに書いた文は、
   アプリを更新するだけで両方の端末に入る（ファイルの取り込みは要らない）。

   入れ方の決まりは CONTRACT.md の「リスニングの収録」を見ること。要点だけ：
   - `id` は**二度と変えない**。消した文が更新のたびに戻らないための拠り所。
   - 文を足すときは**新しい id で下に足す**。並べ替えや上書きはしない。
   - `en` と `ja` はスラッシュ（ / ）入りのまま書く。かたまりの数をそろえる。
   - `deck` はプレイリストの**名前**、`deckId` はその保存用の id。
     **`deckId` も二度と変えない** — 2 台が別々に作ると、同じ名前の
     プレイリストが 2 つ並んでしまう（両方の端末で同じ id にするため）。
     同じ名前のプレイリストがすでにあれば、そちらへ入れる（作らない）。 */

window.SUNKAN_LISTEN_SEED = [

  /* --- Video（動画から拾った言い回し） --- */
  {
    id: 'video',
    deck: 'Video',
    deckId: 'listendeck-seed-video',
    items: [
      {
        id: 'lseed-video-1',
        en: "Well, / I don't like milk that much, / but I like custard.",
        ja: 'えっとね、 / 牛乳はそんなに好きじゃない、 / でもカスタードは好き。',
        note: 'that much＝そんなに（否定文で使う）'
      },
      {
        id: 'lseed-video-2',
        en: 'So, / mostly / I eat custard.',
        ja: 'だから、 / だいたいは / カスタードを食べてる。',
        note: 'mostly＝だいたいは、たいてい'
      },
      {
        id: 'lseed-video-3',
        en: "I don't like milk, / so I use my portion of milk / to make custard / or some other sweet things to eat.",
        ja: '牛乳が好きじゃない、 / だから自分の分の牛乳を使う / カスタードを作るために / または、ほかの甘い食べ物を（作るために）。',
        note: 'my portion of 〜＝自分の分の〜／to make＝作るために（目的）'
      },

      /* heads up（事前のお知らせ）の説明。音声メッセージ 2 本ぶん。
         言いよどみ（uh）だけ落としてある。文法の崩れは**直さない** —
         話し言葉のまま聞き取れるようにするのがねらいなので、
         気になる所は note で断る。 */
      {
        id: 'lseed-video-4',
        en: "It's like giving someone information / in advance.",
        ja: 'それは誰かに情報をあげるような感じ / 前もって。',
        note: 'in advance＝前もって。heads up の説明'
      },
      {
        id: 'lseed-video-5',
        en: "If I give the information to you / in advance, / it's called heads up.",
        ja: 'もし僕が情報を君にあげたら / 前もって、 / それは heads up と呼ばれる。',
        note: "it's called 〜＝それは〜と呼ばれる"
      },
      {
        id: 'lseed-video-6',
        en: 'Just a heads up.',
        ja: 'ちょっとお知らせだけど。',
        note: '本題の前に置く一言。「先に言っておくね」'
      },
      {
        id: 'lseed-video-7',
        en: 'If the meeting is tomorrow, / I will say / just a heads up, the meeting is tomorrow.',
        ja: 'もしミーティングが明日なら、 / 僕はこう言う / 「ちょっとお知らせだけど、明日ミーティングだよ」。',
        note: 'I will say 〜＝（そういうときは）〜と言う'
      },
      {
        id: 'lseed-video-8',
        en: 'I was just informing you in advance / that meeting is tomorrow.',
        ja: '僕はただ前もって知らせていただけ / 明日ミーティングがあることを。',
        note: 'inform 人 that 〜＝人に〜と知らせる。話し言葉なので that のあとの the が落ちている'
      },
      {
        id: 'lseed-video-9',
        en: 'So if you wanted to tell someone something in advance, / you will use heads up.',
        ja: 'だから、もし誰かに何かを前もって伝えたいなら、 / heads up を使うことになる。',
        note: 'tell 人 something＝人に何かを伝える'
      },
      {
        id: 'lseed-video-10',
        en: "It's a phrase.",
        ja: 'それはフレーズだよ。',
        note: 'phrase＝いくつかの語がまとまった言い回し'
      },
      {
        id: 'lseed-video-11',
        en: 'Phrases are something like / you used in place of some words.',
        ja: 'フレーズっていうのは / いくつかの言葉の代わりに使うようなもの。',
        note: 'in place of 〜＝〜の代わりに。話し言葉なので used は use のつもり'
      }
    ]
  }

];
