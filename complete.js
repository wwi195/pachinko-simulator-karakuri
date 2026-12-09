'use strict';
// ============================================================
// コンプリート機能（全パチンコ機種共通・2026-12-04）
//
// 判定：差玉（実質の持ち玉 − 投資した玉）の「これまでの最低点」を記録し続け、
//       現在の差玉 − 最低点 ≥ 95,000発 になったら終了（強制退店）。
//       当たりの払い出しを全部足してから判定するので、
//       94,500発で1500当たり(+1400) → 95,900発でコンプリート。
//       RUSHが途切れていてもOK（最低点からの通算）。
//       残り10,000発（最低点から+85,000発）を超えると画面上部に「コンプリートまで あと○発」を出す。
//       発動画面の「コンプリートを無視して続ける」を押すと、その台はリセットまでコンプリートなしで続けられる（2026-12-09 オーナー指示）。
//       日またぎ（営業日が変わる）機種は、実機どおり新しい日の開始で Complete.reset()（最低点を取り直す）。
//
// 組み込み方（各機種）：
//   1) index.html で script.js より前に <script src="complete.js"></script>
//   2) script.js の最後で
//        Complete.setup({ getDiff: () => 差玉, onResult: () => handleTaiten(), onRestart: () => resetGame() });
//      onResult（退店のリザルト画面を出す関数）があれば発動画面のボタンは「結果を見る」になる。
//      adjust: n => {持ち玉を n 減らして再表示}（決めた当たりが1500超のとき、上限超過分を戻すため）
//   3) 玉を使う関数（1回転ぶん引く所）の最後と render() の最後で Complete.update();
//   4) resetGame() の中で Complete.reset();
// ============================================================

const COMPLETE_TARGET = 95000;
// 実機と同じく、到達が近づいたら画面に予告を出す（残り10,000発から）
const COMPLETE_NOTICE_AT = 85000;
// コンプリートを決めた当たりの払い出しは「1500当たり（実質1,400発）」が上限（2026-12-04 オーナー指示）
// 例：94,000発で3000当たり(+2,800) → 95,400発で止める。93,000発で3000当たり → 95,000発で止める
const COMPLETE_BONUS_CAP = 1400;

// ---- 判定ロジック（テスト可能な純粋部分） ----
function createCompleteTracker(target = COMPLETE_TARGET, cap = COMPLETE_BONUS_CAP) {
  let low = null;
  let last = null;
  let completed = false;
  let excess = 0;
  return {
    // 現在の差玉を渡す。今回コンプリートに達したら true を返す（1回だけ）。
    // その時、上限を超えて払い出した分を excess に入れる（呼び出し側で持ち玉から引く）
    update(diff) {
      if (completed) return false;
      const prev = last;
      last = diff;
      if (low === null || diff < low) low = diff;
      if (diff - low >= target) {
        completed = true;
        let finalGain = diff - low;
        if (prev !== null && diff - prev > cap) {
          finalGain = Math.min(finalGain, Math.max(target, prev - low + cap));
        }
        excess = (diff - low) - finalGain;
        return true;
      }
      return false;
    },
    reset() { low = null; last = null; completed = false; excess = 0; },
    get low() { return low; },
    get completed() { return completed; },
    get excess() { return excess; },
  };
}

// ---- 画面（ブラウザのみ） ----
const Complete = (() => {
  const tracker = createCompleteTracker();
  let getDiff = null;
  let onRestart = null;
  let onResult = null;
  let adjust = null;
  let overlay = null;

  function injectStyle() {
    if (document.getElementById('complete-style')) return;
    const st = document.createElement('style');
    st.id = 'complete-style';
    st.textContent = `
#complete-overlay{position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:18px;text-align:center;padding:24px;
  background:#000;overflow:hidden;
  font-family:inherit;user-select:none;-webkit-user-select:none;touch-action:none;}
/* 黒ベースに、暗く沈んだレインボーがゆっくり流れる */
#complete-overlay::before{content:"";position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(120deg,#ff004c,#ff8a00,#ffe600,#00e05a,#00c8ff,#3a3bff,#c400ff,#ff004c);
  background-size:300% 300%;animation:cp-flow 8s ease-in-out infinite alternate;opacity:.22;}
#complete-overlay::after{content:"";position:absolute;inset:0;background:#fff;
  animation:cp-flash 1.2s ease-out forwards;pointer-events:none;}
#complete-overlay>*{position:relative;z-index:1;}
.cp-title{font-size:clamp(40px,12vw,96px);font-weight:900;line-height:1.1;
  background:linear-gradient(90deg,#ff3b6b,#ffa53b,#ffe93b,#3bff8a,#3bcfff,#7a6bff,#e03bff,#ff3b6b);
  background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;
  filter:drop-shadow(0 0 14px rgba(255,255,255,.35));
  animation:cp-pop .7s cubic-bezier(.2,1.6,.4,1) both,cp-flow 6s linear infinite alternate,cp-pulse 1.4s ease-in-out .7s infinite;}
.cp-sub{font-size:clamp(18px,5vw,30px);font-weight:900;color:#ddd;}
.cp-balls{font-size:clamp(28px,8vw,56px);font-weight:900;color:#ffe600;
  text-shadow:0 0 16px rgba(255,230,0,.45);}
.cp-msg{font-size:clamp(15px,4vw,20px);font-weight:bold;color:#eee;background:rgba(255,255,255,.07);
  border:1px solid rgba(255,255,255,.15);padding:10px 16px;border-radius:10px;}
.cp-btn{margin-top:8px;font-size:20px;font-weight:900;padding:14px 32px;border-radius:40px;
  border:2px solid rgba(255,255,255,.8);background:#111;color:#fff;cursor:pointer;
  box-shadow:0 0 16px rgba(160,120,255,.6);}
.cp-btn-sub{margin-top:0;font-size:15px;padding:10px 22px;border:1px solid rgba(255,255,255,.45);
  background:transparent;color:#ccc;box-shadow:none;}
@keyframes cp-flow{0%{background-position:0% 50%}100%{background-position:100% 50%}}
@keyframes cp-flash{0%{opacity:1}100%{opacity:0}}
@keyframes cp-pop{0%{transform:scale(3);opacity:0}100%{transform:scale(1);opacity:1}}
@keyframes cp-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
#complete-notice{position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99998;
  pointer-events:none;padding:3px;border-radius:999px;max-width:calc(100vw - 16px);
  background:linear-gradient(90deg,#ff004c,#ff8a00,#ffe600,#00e05a,#00c8ff,#3a3bff,#c400ff,#ff004c);
  background-size:300% 100%;animation:cp-flow 2s linear infinite,cp-blink 1.2s ease-in-out infinite;
  box-shadow:0 2px 12px rgba(0,0,0,.4);}
#complete-notice span{display:block;background:#111;color:#fff;font-weight:900;font-size:15px;
  padding:7px 16px;border-radius:999px;white-space:nowrap;text-align:center;}
#complete-notice b{color:#ffe600;font-size:18px;}
@keyframes cp-blink{0%,100%{opacity:1}50%{opacity:.75}}
`;
    document.head.appendChild(st);
  }

  function show(diff) {
    injectStyle();
    const gained = Math.floor(diff - tracker.low);
    overlay = document.createElement('div');
    overlay.id = 'complete-overlay';
    overlay.innerHTML = `
      <div class="cp-title">コンプリート<br>発動！</div>
      <div class="cp-sub">最低点から</div>
      <div class="cp-balls">＋${gained.toLocaleString()}発</div>
      <div class="cp-msg">おめでとうございます！<br>95,000発を出し切りました。本日の遊技は終了です。</div>
      <button class="cp-btn" type="button">${onResult ? '結果を見る' : '最初からやり直す'}</button>
      <button class="cp-btn cp-btn-sub" type="button">コンプリートを無視して続ける</button>`;
    const btns = overlay.querySelectorAll('.cp-btn');
    btns[0].addEventListener('click', onResult ? toResult : restart);
    btns[1].addEventListener('click', ignoreAndContinue);
    // 下の画面を触れないようにする
    ['click', 'pointerdown', 'touchstart', 'keydown'].forEach(ev =>
      overlay.addEventListener(ev, e => { if (!e.target.closest('.cp-btn')) e.stopPropagation(); }));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', blockKeys, true);
  }

  function blockKeys(e) {
    if (overlay && !(e.target && e.target.closest && e.target.closest('.cp-btn'))) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  let notice = null;
  function showNotice(remaining) {
    injectStyle();
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'complete-notice';
      notice.setAttribute('role', 'status');
      document.body.appendChild(notice);
    }
    notice.innerHTML = `<span>コンプリートまで あと <b>${Math.ceil(remaining).toLocaleString()}</b> 発</span>`;
  }
  function hideNotice() {
    if (notice) notice.remove();
    notice = null;
  }

  function hide() {
    if (overlay) overlay.remove();
    overlay = null;
    document.removeEventListener('keydown', blockKeys, true);
  }

  // 退店した時と同じリザルト画面へ（遊技は再開できない。リザルトの「最初から」で全リセット）
  function toResult() {
    hide();
    hideNotice();
    onResult();
  }

  // コンプリートを無視して、そのまま打ち続ける（リセットするまで再発動しない）
  let ignored = false;
  function ignoreAndContinue() {
    hide();
    hideNotice();
    ignored = true;
  }

  function restart() {
    hide();
    tracker.reset();
    if (onRestart) onRestart();
    tracker.reset();
    update();
  }

  function update() {
    if (!getDiff || ignored) return;
    let diff = getDiff();
    if (tracker.update(diff)) {
      hideNotice();
      if (tracker.excess > 0 && adjust) {
        adjust(tracker.excess);   // 上限を超えた払い出し分を持ち玉から戻す
        diff -= tracker.excess;
      }
      show(diff);
      return;
    }
    if (tracker.completed || tracker.low === null) return;
    const gained = diff - tracker.low;
    if (gained >= COMPLETE_NOTICE_AT) showNotice(COMPLETE_TARGET - gained);
    else hideNotice();
  }

  return {
    setup(opts) {
      getDiff = opts.getDiff;
      onRestart = opts.onRestart;
      onResult = opts.onResult || null;
      adjust = opts.adjust || null;
      update();
    },
    update,
    reset() { hide(); hideNotice(); tracker.reset(); ignored = false; },
    get completed() { return tracker.completed; },
    get ignored() { return ignored; },
    tracker,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { COMPLETE_TARGET, COMPLETE_NOTICE_AT, COMPLETE_BONUS_CAP, createCompleteTracker };
}
