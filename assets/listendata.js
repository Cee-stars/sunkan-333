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
      }
    ]
  }

];
