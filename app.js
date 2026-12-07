// 小人物吐苦水：市民用的網頁（第三版：下架通知與申覆、待審文可編輯刪除、點子與回應）
(function () {
  'use strict';

  const C = window.TKS_CONFIG;
  const app = document.getElementById('app');
  const fab = document.getElementById('fab');
  const who = document.getElementById('who');
  const FULL_COLS = 'id,created_at,citizen_no,category,village,body,body_preview,photo_path,status,hold_reason,me_too_count,comment_count,reply_count,reflected_note,reflected_at,reported_to,reported_other,official_reply,first_public_at';
  // 沒登入只能讀摘要（資料庫也只開放這些欄位）
  const PREVIEW_COLS = 'id,created_at,citizen_no,category,village,body_preview,status,me_too_count,comment_count,reply_count,reflected_at';
  const postCols = () => (me ? FULL_COLS : PREVIEW_COLS);
  const bodyText = p => (p.body != null ? p.body : (p.body_preview || '') + '…');
  const COMMENT_COLS = 'id,created_at,citizen_no,body,status,like_count';
  // 文章下面的兩區：點子照讚數排，回應照時間排
  const KINDS = {
    idea: { icon: '💡', name: '點子', title: '💡 大家的點子', open: '💡 我有點子', byLikes: true,
      placeholder: '你的解方或經驗，例如：可以打 1999 請清潔隊來通；我們里長之前這樣處理…',
      empty: '還沒有點子。你有解法或經驗嗎？按「💡 我有點子」分享！' },
    reply: { icon: '💬', name: '回應', title: '💬 大家的回應', open: '💬 我要回應', byLikes: false,
      placeholder: '想對發文的人說什麼？打氣、分享你的感受或看法都可以。',
      empty: '還沒有回應。按「💬 我要回應」給發文的人一點回饋吧！' }
  };

  if (!window.supabase) {
    app.textContent = '網頁載入失敗，請檢查網路後重新整理。';
    return;
  }
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'tks-auth', detectSessionInUrl: false }
  });

  // ---------- 小工具 ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  function render(...nodes) {
    app.replaceChildren(...nodes.flat(Infinity).filter(n => n != null && n !== false));
    window.scrollTo(0, 0);
  }
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3200);
  }
  const store = {
    get(k, d) { try { const v = localStorage.getItem('tks-' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tks-' + k, JSON.stringify(v)); } catch (e) { /* 私密視窗可能不能存，沒關係 */ } }
  };
  const once = {
    get(k) { try { return JSON.parse(sessionStorage.getItem('tks-' + k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem('tks-' + k, JSON.stringify(v)); } catch (e) { /* 不能存也沒關係 */ } },
    del(k) { try { sessionStorage.removeItem('tks-' + k); } catch (e) { /* 沒關係 */ } }
  };
  // LINE 登入暫存：手機上 LINE App 登入完，常會「開新分頁」回到網站，
  // 新分頁讀不到 sessionStorage，所以改存 localStorage（同網站的分頁都讀得到），15 分鐘後失效
  const loginStash = {
    get() {
      try {
        const v = JSON.parse(localStorage.getItem('tks-login') || 'null')
          || JSON.parse(sessionStorage.getItem('tks-login') || 'null'); // 舊版存在這裡
        return v && (!v.at || Date.now() - v.at < 15 * 60000) ? v : null;
      } catch (e) { return null; }
    },
    set(v) {
      try { localStorage.setItem('tks-login', JSON.stringify(v)); }
      catch (e) { once.set('login', v); } // localStorage 不能用時退回這個分頁
    },
    del() {
      try { localStorage.removeItem('tks-login'); } catch (e) { /* 沒關係 */ }
      once.del('login');
    }
  };
  const catOf = id => C.categories.find(c => c.id === id) || { name: '其他', icon: '💬' };
  function timeAgo(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return '剛剛';
    if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
    if (s < 86400 * 7) return Math.floor(s / 86400) + ' 天前';
    const d = new Date(iso);
    return (d.getMonth() + 1) + '/' + d.getDate();
  }
  function friendlyError(err) {
    const m = (err && err.message) || '';
    if (/[一-鿿]/.test(m)) return m; // 資料庫給的中文訊息直接顯示
    if (/fetch|network/i.test(m)) return '網路好像不太穩，請稍後再試。';
    return '發生錯誤，請稍後再試。';
  }
  async function signedUrls(paths) {
    const list = [...new Set(paths.filter(Boolean))];
    if (!list.length) return {};
    const { data } = await sb.storage.from('photos').createSignedUrls(list, 3600);
    const map = {};
    (data || []).forEach(x => { if (x.signedUrl) map[x.path] = x.signedUrl; });
    return map;
  }

  // ---------- LINE 登入 ----------
  let me = null; // { userId, citizenNo }
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
  function b64url(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomStr(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
  async function startLineLogin(next) {
    const state = randomStr(16), nonce = randomStr(16), verifier = randomStr(48);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    loginStash.set({ state, nonce, verifier, next: next || location.hash || '#/', at: Date.now() });
    const q = new URLSearchParams({
      response_type: 'code', client_id: C.lineChannelId, redirect_uri: redirectUri(),
      state, scope: 'openid profile', nonce, code_challenge: challenge, code_challenge_method: 'S256'
    });
    location.href = 'https://access.line.me/oauth2/v2.1/authorize?' + q.toString();
  }
  async function finishLineLoginIfAny() {
    const qs = new URLSearchParams(location.search);
    if (!qs.has('code') && !qs.has('error')) return;
    const saved = loginStash.get();
    loginStash.del();
    const next = (saved && saved.next) || '#/';
    history.replaceState(null, '', redirectUri() + next);
    if (qs.has('error')) { toast('LINE 登入沒有完成'); return; }
    if (!saved || saved.state !== qs.get('state')) { toast('登入逾時，請再按一次「用 LINE 登入」'); return; }
    render(h('p', { class: 'empty' }, '登入中…'));
    try {
      const { data, error } = await sb.functions.invoke('line-login', {
        body: { code: qs.get('code'), redirectUri: redirectUri(), codeVerifier: saved.verifier, nonce: saved.nonce }
      });
      if (error || !data || !data.token_hash) {
        let msg = 'LINE 登入失敗，請再試一次';
        try { const j = error && error.context && await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* 用預設訊息 */ }
        throw new Error(msg);
      }
      const v = await sb.auth.verifyOtp({ token_hash: data.token_hash, type: 'magiclink' });
      if (v.error) throw new Error('LINE 登入失敗，請再試一次');
      toast('登入成功！');
    } catch (e) { toast(friendlyError(e)); }
  }
  async function loadMe() {
    me = null;
    const { data } = await sb.auth.getSession();
    const s = data.session;
    if (s && s.user && s.user.is_anonymous) { await sb.auth.signOut({ scope: 'local' }); }
    else if (s) {
      const r = await sb.from('devices').select('citizen_no').eq('user_id', s.user.id).maybeSingle();
      if (r.error && /JWT|token/i.test(r.error.message)) { await sb.auth.signOut({ scope: 'local' }); }
      else me = { userId: s.user.id, citizenNo: r.data ? r.data.citizen_no : null };
    }
    drawWho();
  }
  function drawWho() {
    if (me) {
      who.replaceChildren(
        h('div', {}, me.citizenNo ? '花蓮市民 #' + me.citizenNo : '已登入'),
        h('div', { class: 'who-row' },
          h('a', { class: 'btn small', href: '#/mine' }, '我的發文',
            hasNews ? h('span', { class: 'dot', role: 'img', 'aria-label': '有新通知' }) : null),
          h('button', { class: 'btn small', onclick: async () => { await sb.auth.signOut(); me = null; hasNews = false; drawWho(); toast('已登出'); route(); } }, '登出')));
    } else {
      who.replaceChildren(h('button', { class: 'btn line', onclick: () => startLineLogin() }, 'LINE 登入'));
    }
  }

  // ---------- 下架／申覆通知（右上角紅點） ----------
  let hasNews = false;
  // 每一則通知給一個代號，看過的記在這支手機裡
  function newsKeys(hiddenIds, takedowns) {
    const byId = new Map(takedowns.map(t => [t.post_id, t]));
    return hiddenIds.map(id => { const t = byId.get(id); return 'h' + id + ':' + (t && t.reason ? t.hidden_at : ''); })
      .concat(takedowns.filter(t => t.decided_at).map(t => 'd' + t.post_id + ':' + t.decided_at));
  }
  async function refreshNews() {
    if (!me || !me.citizenNo) return;
    // 只查自己的文章（管理員登入時讀得到所有人的紀錄，要自己濾掉）
    const own = await sb.from('posts').select('id,status').eq('citizen_no', me.citizenNo);
    if (!me || own.error || !own.data.length) return;
    const td = await sb.from('takedowns').select('post_id,reason,hidden_at,decided_at').in('post_id', own.data.map(p => p.id));
    if (!me || td.error) return;
    const seen = new Set(store.get('seen-' + me.citizenNo, []));
    hasNews = newsKeys(own.data.filter(p => p.status === 'hidden').map(p => p.id), td.data).some(k => !seen.has(k));
    drawWho();
  }

  // ---------- 本人的待審／下架狀態 ----------
  const canChange = p => p.status === 'held' && !p.first_public_at;
  async function removePhoto(path) {
    if (path) await sb.storage.from('photos').remove([path]); // 刪不掉只是多留一個沒人看得到的檔案
  }
  // 回傳本人才看得到的狀態框；沒事就回傳 null
  function ownerStatus(p, td, reload, afterDelete) {
    if (p.status === 'held') {
      if (!canChange(p)) return h('div', { class: 'notice warn' }, '⏳ 這篇暫時收起來，等岳志重新看過（' + (p.hold_reason || '需要再看一下') + '）。公開過的文章不能再改或刪除。');
      const del = h('button', { class: 'btn small danger', onclick: async () => {
        if (!confirm('確定要刪除這篇嗎？\n刪掉後救不回來。')) return;
        del.disabled = true;
        const { data: path, error } = await sb.rpc('delete_my_post', { pid: p.id });
        if (error) { del.disabled = false; toast(friendlyError(error)); reload(); return; }
        await removePhoto(path);
        toast('已刪除');
        afterDelete();
      } }, '🗑️ 刪除');
      return h('div', { class: 'notice warn' },
        h('div', {}, '⏳ 等岳志看過才公開（' + (p.hold_reason || '需要再看一下') + '）。審核前你可以修改或刪除。'),
        h('div', { class: 'actions' }, h('a', { class: 'btn small', href: '#/edit/' + p.id }, '✏️ 編輯'), del));
    }
    const appealed = td && td.appealed_at;
    if (p.status === 'public') {
      if (!appealed || td.result !== 'restored') return null;
      return h('div', { class: 'notice ok' }, h('b', {}, '✅ 申覆結果：已恢復公開'),
        td.admin_reply ? h('div', { class: 'body' }, '岳志回覆：' + td.admin_reply) : null);
    }
    const box = h('div', { class: 'notice err' },
      h('b', {}, '🙈 這篇已被管理員下架'),
      td && td.reason ? h('div', {}, '下架原因：' + td.reason) : null,
      h('div', {}, '目前只有你和管理者看得到。'));
    if (!appealed) {
      const ta = h('textarea', { placeholder: '請說明為什麼你覺得這篇可以公開（5 到 300 字）', style: 'min-height:110px' });
      const msg = h('div', {});
      const send = h('button', { type: 'submit', class: 'btn primary small' }, '送出申覆');
      const form = h('form', { hidden: true, onsubmit: async (ev) => {
        ev.preventDefault(); msg.replaceChildren();
        const text = ta.value.trim();
        if (text.length < 5 || text.length > C.appealMax) { msg.append(h('div', { class: 'notice err' }, '申覆內容請寫 5 到 ' + C.appealMax + ' 個字')); return; }
        send.disabled = true;
        const { error } = await sb.rpc('appeal_post', { pid: p.id, p_text: text });
        if (error) { send.disabled = false; msg.append(h('div', { class: 'notice err' }, friendlyError(error))); return; }
        toast('申覆已送出');
        reload();
      } }, ta, counterFor(ta, C.appealMax), h('p', { class: 'hint' }, '每篇只能申覆一次，送出前請寫清楚。'), msg, send);
      box.append(h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => { form.hidden = !form.hidden; if (!form.hidden) ta.focus(); } }, '📣 我要申覆')), form);
    } else {
      box.append(h('div', { class: 'appeal' },
        h('div', { class: 'body' }, h('b', {}, '你的申覆：'), td.appeal_text),
        !td.decided_at ? h('div', {}, '⏳ 已送出，等岳志回覆。')
          : td.result === 'upheld' ? h('div', {}, h('b', {}, '申覆結果：維持下架'), h('div', { class: 'body' }, '岳志回覆：' + (td.admin_reply || '')))
            : h('div', {}, '上次申覆結果是恢復公開，之後又被下架。每篇只能申覆一次。')));
    }
    return box;
  }
  // 要登入才能做的事：沒登入就帶去登入頁
  function needLogin(next, why) {
    if (me) return false;
    pageLogin(next, why);
    return true;
  }
  // 沒登入時的「登入看更多」框
  function loginTeaser(next, text) {
    return h('div', { class: 'notice warn' },
      h('p', {}, '🔒 ' + text),
      h('button', { class: 'btn line', onclick: () => startLineLogin(next) }, '用 LINE 登入'));
  }
  function pageLogin(next, why) {
    fab.hidden = true;
    render(h('section', { class: 'card' },
      h('h1', {}, '請先用 LINE 登入'),
      h('p', {}, why || '發文、按「我也遇過」、提點子、回應、按讚，都要先登入。'),
      h('ul', { class: 'hint' },
        h('li', {}, '別人只看得到「花蓮市民 #編號」，看不到你的 LINE 名稱。'),
        h('li', {}, '登入是為了避免有人亂留言；只有岳志看得到你的 LINE 名稱。'),
        h('li', {}, h('a', { href: '#/privacy' }, '隱私權說明'))),
      h('button', { class: 'btn line block', onclick: () => startLineLogin(next) }, '用 LINE 登入')),
      h('p', {}, h('a', { class: 'btn link', href: '#/' }, '← 回首頁')));
  }

  // ---------- 共用元件 ----------
  function villageSelect(value, withAll) {
    const sel = h('select', { required: !withAll });
    sel.append(h('option', { value: '' }, withAll ? '全部地區' : '請選擇地區'));
    if (withAll) {
      C.areas.forEach(a => sel.append(h('option', { value: 'area:' + a.id }, '【' + a.name + '】全部')));
    }
    C.areas.forEach(a => a.groups.forEach(g => {
      const og = h('optgroup', { label: a.name + '｜' + g.name });
      g.villages.forEach(v => og.append(h('option', { value: v }, v)));
      sel.append(og);
    }));
    sel.append(h('option', { value: C.unknownVillage }, C.unknownVillage));
    sel.value = value || '';
    return sel;
  }
  function categorySelect(value, withAll) {
    const sel = h('select', { required: !withAll },
      h('option', { value: '' }, withAll ? '全部分類' : '請選擇分類'),
      C.categories.map(c => h('option', { value: c.id }, c.icon + ' ' + c.name)));
    sel.value = value || '';
    return sel;
  }
  function counterFor(textarea, max) {
    const el = h('div', { class: 'counter' });
    const upd = () => {
      const n = textarea.value.length;
      el.textContent = n + ' / ' + max;
      el.classList.toggle('over', n > max);
    };
    textarea.addEventListener('input', upd); upd();
    return el;
  }
  function stamp(p) {
    if (!p.reflected_at) return null;
    return h('div', { class: 'stamp' }, h('b', {}, '✅ 小人物已反映'),
      p.reflected_note || '', ' ', h('span', { class: 'meta' }, timeAgo(p.reflected_at)));
  }
  // 已向哪裡反映（文字）
  function reportedText(p) {
    const ids = p.reported_to || [];
    if (!ids.length) return '';
    if (ids.includes('none')) return '還沒向官方反映';
    return '已向 ' + ids.map(id => id === 'other' ? (p.reported_other || '其他單位')
      : (C.reportedTo.find(r => r.id === id) || { name: id }).name).join('、') + ' 反映';
  }
  function reportedBox(p) {
    const t = reportedText(p);
    if (!t) return null;
    return h('div', { class: 'official' },
      h('div', {}, '📮 ' + t),
      p.official_reply ? h('div', { class: 'official-reply' }, h('b', {}, '官方回覆：'), p.official_reply) : null);
  }
  function channelList() {
    return h('ul', { class: 'channels' }, C.officialChannels.map(c =>
      h('li', {}, h('a', { href: c.url, target: c.url.startsWith('http') ? '_blank' : null, rel: 'noopener' }, c.name), '：', c.how)));
  }
  function postMeta(p) {
    const c = catOf(p.category);
    return h('div', { class: 'meta' },
      h('span', { class: 'tag' }, c.icon + ' ' + c.name),
      h('span', {}, '📍 ' + p.village),
      h('span', {}, '花蓮市民 #' + p.citizen_no),
      h('span', {}, timeAgo(p.created_at)));
  }
  // 我按過「我也遇過」的文章（只有登入的人查得到自己的）
  async function myMeTooSet(postIds) {
    if (!me || !postIds.length) return new Set();
    const { data } = await sb.from('me_too').select('post_id').in('post_id', postIds);
    return new Set((data || []).map(x => x.post_id));
  }
  function meTooButton(p, done, onCount) {
    const countEl = h('span', {}, String(p.me_too_count));
    const btn = h('button', { class: 'btn small' + (done ? ' on' : ''), disabled: done || p.status !== 'public', onclick: async (ev) => {
      ev.preventDefault();
      if (needLogin('#/post/' + p.id, '按「我也遇過」要先登入，一個人只能按一次。')) return;
      btn.disabled = true;
      try {
        const { error: e } = await sb.from('me_too').insert({ post_id: p.id });
        if (e && e.code !== '23505') throw e;
        btn.classList.add('on');
        const { data: fresh } = await sb.from('posts').select('me_too_count').eq('id', p.id).maybeSingle();
        if (fresh) { countEl.textContent = String(fresh.me_too_count); if (onCount) onCount(fresh.me_too_count); }
        toast(e ? '你已經按過了' : '收到！你不是一個人。');
      } catch (e) { btn.disabled = false; toast(friendlyError(e)); }
    } }, '🙋 我也遇過 ', countEl);
    return btn;
  }

  // ---------- 首頁 ----------
  const filters = Object.assign({ sort: 'new', cat: '', area: '', q: '' }, store.get('filters', {}));
  if (filters.cat && !C.categories.some(c => c.id === filters.cat)) filters.cat = ''; // 舊分類已改名
  async function pageList() {
    fab.hidden = false;
    const listEl = h('div', {});
    const moreBtn = h('button', { class: 'btn block', hidden: true }, '載入更多');
    let offset = 0;

    const catSel = categorySelect(filters.cat, true);
    const areaSel = villageSelect(filters.area, true);
    const qIn = h('input', { type: 'search', placeholder: me ? '🔍 搜尋內容，例如：路燈、垃圾車' : '🔍 搜尋（登入可搜完整內容）', 'aria-label': '搜尋' });
    qIn.value = filters.q || '';
    const qForm = h('form', { class: 'search', onsubmit: (ev) => { ev.preventDefault(); filters.q = qIn.value.trim(); changed(); } },
      qIn, h('button', { type: 'submit', class: 'btn small' }, '搜尋'));
    qIn.addEventListener('search', () => { if (!qIn.value && filters.q) { filters.q = ''; changed(); } });
    const sortBtns = [['new', '🕒 最新'], ['hot', '🙋 最多人遇過']].map(([k, label]) =>
      h('button', { class: 'btn small' + (filters.sort === k ? ' on' : ''), onclick: () => { filters.sort = k; changed(); } }, label));
    catSel.addEventListener('change', () => { filters.cat = catSel.value; changed(); });
    areaSel.addEventListener('change', () => { filters.area = areaSel.value; changed(); });
    function changed() {
      store.set('filters', filters);
      sortBtns.forEach((b, i) => b.classList.toggle('on', ['new', 'hot'][i] === filters.sort));
      offset = 0; listEl.replaceChildren(); load();
    }

    async function load() {
      moreBtn.hidden = true;
      const loading = h('p', { class: 'empty' }, '載入中…');
      listEl.append(loading);
      let q = sb.from('posts').select(postCols()).eq('status', 'public');
      if (filters.cat) q = q.eq('category', filters.cat);
      if (filters.area.startsWith('area:')) {
        const a = C.areas.find(x => 'area:' + x.id === filters.area);
        if (a) q = q.in('village', a.groups.flatMap(g => g.villages));
      } else if (filters.area) q = q.eq('village', filters.area);
      if (filters.q) q = q.ilike(me ? 'body' : 'body_preview', '%' + filters.q.replace(/[\\%_]/g, m => '\\' + m) + '%');
      if (filters.sort === 'hot') q = q.order('me_too_count', { ascending: false });
      q = q.order('created_at', { ascending: false }).range(offset, offset + C.pageSize - 1);
      const { data, error } = await q;
      loading.remove();
      if (error) { listEl.append(h('div', { class: 'notice err' }, friendlyError(error))); return; }
      if (!data.length && offset === 0) {
        listEl.append(h('p', { class: 'empty' }, filters.q ? '找不到含「' + filters.q + '」的苦水，換個字試試看。' : '這裡還沒有人吐苦水。你可以當第一個！'));
        return;
      }
      const [urls, mine] = await Promise.all([signedUrls(data.map(p => p.photo_path)), myMeTooSet(data.map(p => p.id))]);
      data.forEach(p => listEl.append(postCard(p, urls[p.photo_path], mine.has(p.id))));
      offset += data.length;
      moreBtn.hidden = data.length < C.pageSize;
    }
    moreBtn.addEventListener('click', load);

    render(
      h('section', { class: 'card' },
        qForm,
        h('div', { class: 'filters' }, h('label', {}, h('span', { class: 'sr' }, '分類'), catSel), h('label', {}, h('span', { class: 'sr' }, '地區'), areaSel)),
        h('div', { class: 'seg' }, sortBtns)),
      listEl, moreBtn,
      me ? h('p', { class: 'empty' }, h('a', { href: '#/mine' }, '看我發過的文')) : null
    );
    load();
  }

  function postCard(p, url, meTooDone) {
    return h('article', { class: 'card' },
      h('a', { class: 'post-link', href: '#/post/' + p.id },
        postMeta(p),
        h('div', { class: 'body clip' }, bodyText(p)),
        me ? null : h('div', { class: 'rep-tag' }, '🔒 用 LINE 登入看完整內容'),
        reportedText(p) ? h('div', { class: 'rep-tag' }, '📮 ' + reportedText(p) + (p.official_reply ? '・有官方回覆' : '')) : null,
        url ? h('img', { class: 'thumb', src: url, alt: '附圖', loading: 'lazy' }) : null,
        stamp(p)),
      h('div', { class: 'counts' },
        meTooButton(p, meTooDone),
        h('a', { href: '#/post/' + p.id }, '💡 ' + p.comment_count + ' 個點子'),
        h('a', { href: '#/post/' + p.id }, '💬 ' + (p.reply_count || 0) + ' 則回應')));
  }

  // ---------- 發文／編輯待審文 ----------
  async function pageEdit(id) {
    if (needLogin('#/edit/' + id, '編輯文章要先登入。')) return;
    fab.hidden = true;
    render(h('p', { class: 'empty' }, '載入中…'));
    const { data: p, error } = await sb.from('posts').select(FULL_COLS).eq('id', id).maybeSingle();
    if (location.hash !== '#/edit/' + id) return;
    if (error) { render(h('div', { class: 'notice err' }, friendlyError(error))); return; }
    if (!p || p.citizen_no !== me.citizenNo || !canChange(p)) {
      render(h('div', { class: 'notice warn' }, '這篇不能編輯：只有自己發的、還在等審核的文章可以改。'),
        h('a', { class: 'btn block', href: '#/mine' }, '看我發過的文'));
      return;
    }
    const urls = await signedUrls([p.photo_path]);
    if (location.hash !== '#/edit/' + id) return;
    pageNew(p, urls[p.photo_path]);
  }

  // 發新文前先跳版規第 1 條。按「繼續」後記在這個分頁，中途登入 LINE 回來不會再跳；離開發文頁就重新算。
  function remindOfficialFirst() {
    if (once.get('new-ok')) return;
    const title = h('h2', { id: 'remind-title', tabindex: '-1' }, '📜 版規第 1 條：先向官方反映');
    const dlg = h('dialog', { class: 'remind', 'aria-labelledby': 'remind-title' },
      title,
      h('p', {}, '遇到問題，請先找官方管道，通常比較快處理；收到回覆但不滿意、或一直沒回覆，再來這裡吐苦水、找大家想辦法。'),
      channelList(),
      h('button', { type: 'button', class: 'btn primary block', onclick: () => { once.set('new-ok', true); dlg.remove(); } }, '我知道了，繼續發文'),
      h('button', { type: 'button', class: 'btn block', onclick: () => { dlg.remove(); location.hash = '#/'; } }, '先不發，回首頁'));
    // 按 Esc 或手機返回鍵關掉提醒窗＝先不發
    dlg.addEventListener('cancel', ev => { ev.preventDefault(); dlg.remove(); location.hash = '#/'; });
    if (!dlg.showModal) return; // 很舊的瀏覽器沒有彈出視窗功能，就直接進發文頁
    app.append(dlg);
    dlg.showModal();
    title.focus(); // 讓畫面從標題開始，不要自動停在第一個電話連結上
  }

  // editing 有值＝編輯舊文，沒有＝發新文
  function pageNew(editing, oldPhotoUrl) {
    if (needLogin('#/new', '發文要先登入。別人只看得到「花蓮市民 #編號」。')) return;
    fab.hidden = true;
    const draft = editing ? {
      cat: editing.category, village: editing.village, body: editing.body, rep: editing.reported_to,
      other: editing.reported_other || '', reply: editing.official_reply || ''
    } : store.get('draft', {});
    // 編輯舊文時不動「新文章草稿」
    const keepDraft = fields => { if (!editing) store.set('draft', Object.assign(store.get('draft', {}), fields)); };
    const catSel = categorySelect(draft.cat);
    const vilSel = villageSelect(draft.village);
    const body = h('textarea', { maxlength: String(C.postMax + 50), placeholder: '發生什麼事？在哪裡？多久了？\n例：國聯一路靠近○○路口的路燈壞了快一個禮拜，晚上很暗。' });
    body.value = draft.body || '';
    const saveDraft = () => keepDraft({ cat: catSel.value, village: vilSel.value, body: body.value });
    [catSel, vilSel].forEach(el => el.addEventListener('change', saveDraft));
    const catHint = h('p', { class: 'hint' });
    const showCatHint = () => { const c = C.categories.find(x => x.id === catSel.value); catHint.textContent = c ? c.hint : '不知道選哪個？選「其他」也可以。'; };
    catSel.addEventListener('change', showCatHint); showCatHint();
    body.addEventListener('input', saveDraft);

    let photoBlob = null;
    let keptPhoto = editing ? editing.photo_path : null; // 編輯時原本就有的照片
    const fileIn = h('input', { type: 'file', accept: 'image/*', class: 'sr', id: 'photo-in' });
    const preview = h('img', { class: 'photo-preview', hidden: !oldPhotoUrl, src: oldPhotoUrl || null, alt: '照片預覽' });
    const removeBtn = h('button', { type: 'button', class: 'btn small', hidden: !keptPhoto, onclick: () => {
      photoBlob = null; keptPhoto = null; preview.hidden = true; removeBtn.hidden = true; fileIn.value = '';
    } }, '拿掉照片');
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files[0];
      if (!f) return;
      try {
        photoBlob = await shrinkPhoto(f);
        preview.src = URL.createObjectURL(photoBlob);
        preview.hidden = false; removeBtn.hidden = false;
      } catch (e) {
        photoBlob = null; toast('這張照片讀不出來，換一張試試看。');
      }
    });

    // 已向哪裡反映＋官方回覆
    const repChecks = C.reportedTo.map(r => {
      const cb = h('input', { type: 'checkbox', value: r.id });
      cb.checked = (draft.rep || []).includes(r.id);
      return { r, cb, label: h('label', { class: 'check' }, cb, ' ' + r.name, r.note ? h('small', {}, '（' + r.note + '）') : null) };
    });
    const otherIn = h('input', { type: 'text', maxlength: '30', placeholder: '是哪個單位？例如：環保局、公路局' });
    otherIn.value = draft.other || '';
    const noneInfo = h('div', { class: 'notice warn' },
      h('p', {}, h('b', {}, '建議先向官方反映，問題比較快處理：')), channelList(),
      h('p', {}, '還是想先在這裡說也可以，大家可能有點子！'));
    const replyTa = h('textarea', { maxlength: String(C.replyMax + 50), style: 'min-height:100px',
      placeholder: '官方怎麼回覆你？可以貼上回覆內容或寫重點（不要貼承辦人姓名、電話）。還沒回覆可以寫「已反映 2 週沒回覆」。' });
    replyTa.value = draft.reply || '';
    const replyBox = h('div', {}, h('label', { class: 'field' }, '官方怎麼回覆？（選填）'), replyTa, counterFor(replyTa, C.replyMax));
    function syncRep(changed) {
      const none = repChecks.find(x => x.r.id === 'none').cb;
      if (changed && changed.value === 'none' && changed.checked) repChecks.forEach(x => { if (x.r.id !== 'none') x.cb.checked = false; });
      if (changed && changed.value !== 'none' && changed.checked) none.checked = false;
      const other = repChecks.find(x => x.r.id === 'other').cb.checked;
      otherIn.hidden = !other;
      noneInfo.hidden = !none.checked;
      replyBox.hidden = none.checked;
      keepDraft({ rep: repChecks.filter(x => x.cb.checked).map(x => x.r.id), other: otherIn.value, reply: replyTa.value });
    }
    repChecks.forEach(x => x.cb.addEventListener('change', () => syncRep(x.cb)));
    [otherIn, replyTa].forEach(el => el.addEventListener('input', () => syncRep(null)));
    syncRep(null);

    const agree = h('input', { type: 'checkbox', id: 'agree' });
    agree.checked = !!editing;
    const msg = h('div', {});
    const submitText = editing ? '儲存修改' : '送出';
    const submit = h('button', { type: 'submit', class: 'btn primary block' }, submitText);

    const form = h('form', { class: 'card', novalidate: true, onsubmit: async (ev) => {
      ev.preventDefault();
      msg.replaceChildren();
      const text = body.value.trim();
      const problems = [];
      if (!catSel.value) problems.push('請選分類');
      if (!vilSel.value) problems.push('請選地區');
      if (text.length < 5) problems.push('內容至少寫 5 個字');
      if (text.length > C.postMax) problems.push('內容最多 ' + C.postMax + ' 字');
      const rep = repChecks.filter(x => x.cb.checked).map(x => x.r.id);
      if (!rep.length) problems.push('請勾選「已經向哪裡反映」（還沒反映也請勾）');
      if (rep.includes('other') && !otherIn.value.trim()) problems.push('請寫是哪個單位');
      if (replyTa.value.trim().length > C.replyMax) problems.push('官方回覆最多 ' + C.replyMax + ' 字');
      if (!agree.checked) problems.push('請勾選「我看過版規了」');
      if (problems.length) { msg.append(h('div', { class: 'notice err' }, problems.join('、'))); return; }

      submit.disabled = true; submit.textContent = '送出中…';
      let uploaded = null;
      try {
        let photo_path = keptPhoto;
        if (photoBlob) {
          photo_path = me.userId + '/' + crypto.randomUUID() + '.jpg';
          const up = await sb.storage.from('photos').upload(photo_path, photoBlob, { contentType: 'image/jpeg', upsert: false });
          if (up.error) throw new Error('照片上傳失敗，請換一張或先不附照片。');
          uploaded = photo_path;
        }
        const fields = { category: catSel.value, village: vilSel.value, body: text, photo_path,
          reported_to: rep, reported_other: rep.includes('other') ? otherIn.value.trim() : null,
          official_reply: rep.includes('none') ? null : (replyTa.value.trim() || null) };
        if (editing) {
          const { data: done, error: e } = await sb.rpc('edit_my_post', {
            pid: editing.id, p_category: fields.category, p_village: fields.village, p_body: fields.body,
            p_photo_path: fields.photo_path, p_reported_to: fields.reported_to,
            p_reported_other: fields.reported_other, p_official_reply: fields.official_reply });
          if (e) throw e;
          await removePhoto(done && done.old_photo_path);
          toast('已儲存。等岳志看過就會公開。');
          location.hash = '#/mine';
          return;
        }
        const { data, error } = await sb.from('posts').insert(fields)
          .select('id,status,hold_reason,citizen_no').single();
        if (error) throw error;
        if (!me.citizenNo) { me.citizenNo = data.citizen_no; drawWho(); }
        store.set('draft', {});
        if (data.status === 'public') {
          toast('已經上線了！');
          location.hash = '#/post/' + data.id;
        } else {
          render(h('div', { class: 'notice warn' },
            h('p', {}, h('b', {}, '小志先幫你保留了 🙏')),
            h('p', {}, '原因：' + (data.hold_reason || '需要再看一下') + '。'),
            h('p', {}, '這不是刪除，岳志看過、確認沒有點名或個資問題後就會公開。'),
            h('p', {}, '審核前，你可以到「我發過的文」修改或刪除。')),
            h('a', { class: 'btn block', href: '#/mine' }, '看我發過的文'),
            h('p', {}, ''),
            h('a', { class: 'btn primary block', href: '#/' }, '回首頁'));
        }
      } catch (e) {
        await removePhoto(uploaded);
        msg.append(h('div', { class: 'notice err' }, friendlyError(e)));
        submit.disabled = false; submit.textContent = submitText;
      }
    } },
      h('h1', {}, editing ? '✏️ 修改待審的文章' : '✍️ 我要吐苦水'),
      editing ? h('div', { class: 'notice warn' }, '改完仍要等岳志看過才公開。') : null,
      h('p', { class: 'hint' }, '別人只看得到「花蓮市民 #編號」，看不到你的 LINE 名稱。'),
      h('label', { class: 'field' }, '分類', catSel), catHint,
      h('label', { class: 'field' }, '地區', vilSel),
      h('label', { class: 'field', for: 'body' }, '想說什麼'),
      body, counterFor(body, C.postMax),
      h('p', { class: 'hint' }, '對事不對人：可以罵路燈、罵水溝，請不要點名特定的人，也不要寫電話、門牌、車牌。'),
      h('div', { class: 'field' }, '已經向哪裡反映？（可複選，至少勾一項）'),
      h('div', { class: 'checks' }, repChecks.map(x => x.label)), otherIn, noneInfo, replyBox,
      h('div', { class: 'field' }, '照片（選填，最多 1 張）'),
      h('div', { class: 'photo-pick' },
        h('label', { class: 'btn small', for: 'photo-in' }, '📷 選照片'), fileIn, preview, removeBtn),
      h('p', { class: 'hint' }, '有照片的文會先給岳志看過再公開（避免拍到別人的臉或車牌）。照片的拍攝地點等資訊會自動去掉。'),
      h('p', {}, h('label', {}, agree, ' 我看過', h('a', { href: '#/rules', target: '_blank' }, '版規'), '了')),
      msg, submit);
    body.id = 'body';
    render(form, h('p', {}, editing
      ? h('a', { class: 'btn link', href: '#/mine' }, '← 不改了，回我發過的文')
      : h('a', { class: 'btn link', href: '#/' }, '← 回首頁')));
  }

  async function shrinkPhoto(file) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      bmp = await new Promise((ok, bad) => {
        const img = new Image(); img.onload = () => ok(img); img.onerror = bad;
        img.src = URL.createObjectURL(file);
      });
    }
    const scale = Math.min(1, C.photoMaxWidth / bmp.width);
    const w = Math.round(bmp.width * scale), hgt = Math.round(bmp.height * scale);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = hgt;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
    for (const q of [0.82, 0.7, 0.55]) {
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size < 2.8 * 1024 * 1024) return blob;
    }
    throw new Error('too big');
  }

  // ---------- 文章頁 ----------
  async function pageDetail(id) {
    fab.hidden = false;
    render(h('p', { class: 'empty' }, '載入中…'));
    const { data: p, error } = await sb.from('posts').select(postCols()).eq('id', id).maybeSingle();
    if (error) { render(h('div', { class: 'notice err' }, friendlyError(error))); return; }
    if (!p) {
      render(h('div', { class: 'notice warn' }, '找不到這篇，可能還在等岳志看過，或已經被藏起來。'),
        h('a', { class: 'btn block', href: '#/' }, '回首頁'));
      return;
    }
    const isPublic = p.status === 'public';
    const isMine = !!me && p.citizen_no === me.citizenNo;
    const [urls, mine, tdRes] = await Promise.all([signedUrls([p.photo_path]), myMeTooSet([p.id]),
      isMine ? sb.from('takedowns').select('*').eq('post_id', p.id).maybeSingle() : Promise.resolve({ data: null })]);
    const status = isMine ? ownerStatus(p, tdRes.data, () => pageDetail(id), () => { location.hash = '#/mine'; }) : null;

    function commentRow(c, kind, done) {
      const countEl = h('span', {}, String(c.like_count));
      const likeBtn = h('button', { class: 'btn small like' + (done ? ' on' : ''), disabled: done || c.status !== 'public', 'aria-label': '按讚', onclick: async () => {
        if (needLogin('#/post/' + p.id, '按讚要先登入，一則只能按一次。')) return;
        likeBtn.disabled = true;
        try {
          const { error: e } = await sb.from('comment_likes').insert({ comment_id: c.id });
          if (e && e.code !== '23505') throw e;
          likeBtn.classList.add('on');
          countEl.textContent = String(Number(countEl.textContent) + (e ? 0 : 1));
          toast(e ? '你已經按過讚了' : '謝謝你的讚！');
        } catch (e) { likeBtn.disabled = false; toast(friendlyError(e)); }
      } }, '👍 ', countEl);
      return h('div', { class: 'comment' },
        h('div', { class: 'idea-head' },
          h('div', { class: 'meta' }, h('span', {}, KINDS[kind].icon + ' 花蓮市民 #' + c.citizen_no), h('span', {}, timeAgo(c.created_at)),
            c.status === 'held' ? h('span', { class: 'tag' }, '只有你看得到・等岳志看過才公開') : null),
          likeBtn),
        h('div', { class: 'body' }, c.body),
        c.status === 'public' ? h('button', { class: 'btn link small', onclick: () => report('comment', c.id) }, '檢舉') : null);
    }

    // 點子區、回應區（寫法相同，只差文字和排序）
    function commentSection(kind) {
      const K = KINDS[kind];
      const listEl = h('div', {});
      async function load() {
        let q = sb.from('comments').select(COMMENT_COLS).eq('post_id', p.id).eq('kind', kind).neq('status', 'hidden');
        if (K.byLikes) q = q.order('like_count', { ascending: false });
        const res = await q.order('created_at', { ascending: true });
        const e = res.error;
        if (e) { listEl.replaceChildren(h('div', { class: 'notice err' }, friendlyError(e))); return; }
        // 待審的只給本人看（管理員在前台也一樣，審核到管理頁做）
        const data = res.data.filter(c => c.status === 'public' || c.citizen_no === me.citizenNo);
        if (!data.length) { listEl.replaceChildren(h('p', { class: 'empty' }, K.empty)); return; }
        const r = await sb.from('comment_likes').select('comment_id').in('comment_id', data.map(c => c.id));
        const liked = new Set((r.data || []).map(x => x.comment_id));
        listEl.replaceChildren(...data.map(c => commentRow(c, kind, liked.has(c.id))));
      }
      const ta = h('textarea', { placeholder: K.placeholder, style: 'min-height:110px', 'aria-label': K.name });
      const msg = h('div', {});
      const send = h('button', { type: 'submit', class: 'btn primary' }, '送出' + K.name);
      const form = h('form', { hidden: true, onsubmit: async (ev) => {
        ev.preventDefault(); msg.replaceChildren();
        const text = ta.value.trim();
        if (!text) return;
        if (text.length > C.commentMax) { msg.append(h('div', { class: 'notice err' }, K.name + '最多 ' + C.commentMax + ' 字')); return; }
        send.disabled = true;
        try {
          const { data, error: e } = await sb.from('comments').insert({ post_id: p.id, body: text, kind })
            .select('id,status,hold_reason').single();
          if (e) throw e;
          ta.value = '';
          ta.dispatchEvent(new Event('input'));
          if (data.status === 'public') { toast('謝謝你的' + K.name + '！'); form.hidden = true; }
          else msg.append(h('div', { class: 'notice warn' }, '小志先幫你保留這則' + K.name + '（' + (data.hold_reason || '需要再看一下') + '），岳志看過就會公開。'));
          await load();
        } catch (e) { msg.append(h('div', { class: 'notice err' }, friendlyError(e))); }
        send.disabled = false;
      } }, ta, counterFor(ta, C.commentMax), msg, h('div', { class: 'actions' }, send));
      const openBtn = h('button', { class: 'btn primary', onclick: () => {
        if (needLogin('#/post/' + p.id, K.name + '要先登入才能送出。')) return;
        form.hidden = !form.hidden;
        if (!form.hidden) { ta.focus(); form.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      } }, K.open);
      const count = kind === 'idea' ? p.comment_count : (p.reply_count || 0);
      const section = h('section', { class: 'card' }, h('h2', {}, K.title),
        me ? [isPublic ? form : null, listEl]
          : loginTeaser('#/post/' + p.id, count ? '目前有 ' + count + ' 則' + K.name + '，登入後就能看、也能按讚' : '登入後就能留下' + K.name));
      if (me) load();
      return { section, openBtn };
    }
    const sections = ['idea', 'reply'].map(commentSection);

    render(
      status,
      !isPublic && !status ? h('div', { class: 'notice warn' }, '這篇目前沒有公開。') : null,
      h('article', { class: 'card' },
        postMeta(p),
        h('div', { class: 'body' }, bodyText(p)),
        me ? null : loginTeaser('#/post/' + p.id, '登入看完整內容、照片和官方回覆'),
        reportedBox(p),
        urls[p.photo_path] ? h('img', { class: 'photo', src: urls[p.photo_path], alt: '附圖' }) : null,
        stamp(p),
        h('div', { class: 'actions' },
          meTooButton(p, mine.has(p.id)),
          isPublic ? sections.map(s => s.openBtn) : null,
          isPublic ? h('button', { class: 'btn small', onclick: () => share(p) }, '分享') : null,
          isPublic ? h('button', { class: 'btn link small', onclick: () => report('post', p.id) }, '檢舉') : null)),
      sections.map(s => s.section),
      h('p', {}, h('a', { class: 'btn link', href: '#/' }, '← 回首頁'))
    );
  }

  async function report(type, id) {
    if (needLogin(location.hash, '檢舉要先登入。')) return;
    if (!confirm('確定要檢舉嗎？\n（例如：點名罵人、造謠、個資、廣告）')) return;
    try {
      const { error } = await sb.from('reports').insert({ target_type: type, target_id: id });
      if (error && error.code !== '23505') throw error;
      toast(error ? '你已經檢舉過了，謝謝！' : '收到，謝謝你幫忙顧！');
    } catch (e) { toast(friendlyError(e)); }
  }

  async function share(p) {
    const url = redirectUri() + '#/post/' + p.id;
    const b = bodyText(p); const text = '【小人物吐苦水】' + b.slice(0, 40) + (b.length > 40 ? '…' : '');
    try {
      if (navigator.share) { await navigator.share({ title: '小人物吐苦水', text, url }); return; }
      await navigator.clipboard.writeText(text + '\n' + url);
      toast('連結已複製，可以貼到 LINE 或臉書');
    } catch (e) { /* 使用者取消分享 */ }
  }

  // ---------- 我的發文 ----------
  async function pageMine() {
    if (needLogin('#/mine', '登入後才看得到自己發過的文。')) return;
    fab.hidden = false;
    if (!me.citizenNo) { render(h('p', { class: 'empty' }, '你還沒發過文。'), h('a', { class: 'btn primary block', href: '#/new' }, '我要吐苦水')); return; }
    render(h('p', { class: 'empty' }, '載入中…'));
    const { data, error } = await sb.from('posts').select(postCols()).eq('citizen_no', me.citizenNo).order('created_at', { ascending: false });
    if (error) { render(h('div', { class: 'notice err' }, friendlyError(error))); return; }
    const ids = data.map(p => p.id);
    const [urls, mine, td] = await Promise.all([signedUrls(data.map(p => p.photo_path)), myMeTooSet(ids),
      ids.length ? sb.from('takedowns').select('*').in('post_id', ids) : Promise.resolve({ data: [] })]);
    if (location.hash !== '#/mine') return;
    if (td.error) { render(h('div', { class: 'notice err' }, friendlyError(td.error))); return; }
    const byId = new Map(td.data.map(t => [t.post_id, t]));
    render(h('h1', {}, '我發過的文'),
      !data.length ? h('p', { class: 'empty' }, '你還沒發過文。') : null,
      data.map(p => h('div', { class: 'mine-item' },
        ownerStatus(p, byId.get(p.id), pageMine, pageMine),
        postCard(p, urls[p.photo_path], mine.has(p.id)))),
      h('p', {}, h('a', { class: 'btn link', href: '#/' }, '← 回首頁')));
    // 進到這頁就算看過通知了
    store.set('seen-' + me.citizenNo, newsKeys(data.filter(p => p.status === 'hidden').map(p => p.id), td.data));
    hasNews = false; drawWho();
  }

  // ---------- 版規、隱私權 ----------
  function pageRules() {
    fab.hidden = false;
    render(h('section', { class: 'card rules' },
      h('h1', {}, '📜 版規'),
      h('ol', {},
        h('li', {}, h('b', {}, '先向官方反映：'), '遇到問題，請先找官方管道；收到回覆但不滿意、或一直沒回覆，再來這裡吐苦水、找大家想辦法。發文時請勾選「已經向哪裡反映」，有官方回覆也可以一起貼上。急事、危險請直接打 110／119。', channelList()),
        h('li', {}, h('b', {}, '對事不對人：'), '可以罵路燈、罵水溝、罵制度，不要點名罵特定的人（包括公務員、民代、鄰居）。對公所服務不滿，請描述事情經過，不要寫人名或外號。'),
        h('li', {}, h('b', {}, '不造謠：'), '沒確認的事請寫「聽說」「我看到」，不要寫成事實。'),
        h('li', {}, h('b', {}, '不貼個資：'), '不要寫電話、地址門牌、車牌、別人的全名；照片不要拍到別人的臉或車牌。'),
        h('li', {}, h('b', {}, '歡迎給點子、給回應：'), '遇過一樣的事就按「🙋 我也遇過」；有解法或經驗就按「💡 我有點子」，好點子大家按讚會排到前面；想打氣、分享感受或回饋發文的人，按「💬 我要回應」。'),
        h('li', {}, h('b', {}, '小志會先篩：'), '有些文字或附照片的內容，會先保留給岳志看過才公開，不是刪掉。官方回覆可以貼公文文號、案件編號；電話和網址仍會先保留。'),
        h('li', {}, h('b', {}, '待審的文可以改、可以刪：'), '還在等審核、而且從沒公開過的文章，你可以在「我發過的文」編輯或刪除，改完仍要等審核。自己刪除後無法復原。文章公開或下架後就不能再改；公開過、因檢舉轉待審的文章也一樣。'),
        h('li', {}, h('b', {}, '大家一起顧：'), '看到不妥的內容可以按「檢舉」；岳志和受委託的審核員可以把違反版規的內容藏起來，屢勸不聽的帳號會被暫停使用。'),
        h('li', {}, h('b', {}, '被下架可以申覆：'), '文章被下架時，你會在「我發過的文」看到原因。每篇可以申覆一次（' + C.appealMax + ' 字內），岳志看過後會恢復公開，或維持下架並回覆你。通知只顯示在網站上，不會傳 LINE 訊息。目前申覆只適用文章，點子和回應不適用。')),
      h('p', { class: 'hint' }, '「小人物已反映」章：代表岳志已經把這個問題帶去反映，不代表已經解決，也不保證每件都追到底。')),
      h('p', {}, h('a', { class: 'btn link', href: '#/' }, '← 回首頁')));
  }
  function pagePrivacy() {
    fab.hidden = false;
    render(h('section', { class: 'card rules' },
      h('h1', {}, '🔒 隱私權說明'),
      h('p', {}, '「小人物吐苦水」由林岳志個人維護。'),
      h('ol', {},
        h('li', {}, h('b', {}, '收集什麼：'), '你用 LINE 登入時，我們會收到 LINE 給的「使用者代號」和「LINE 名稱」。不會收集你的電話、Email 或好友名單。'),
        h('li', {}, h('b', {}, '為什麼收集：'), '避免有人亂發文、洗版；有人違反版規時，可以暫停他的帳號，必要時聯繫。'),
        h('li', {}, h('b', {}, '誰看得到：'), '只有網站管理者（林岳志）看得到你的 LINE 名稱。其他人只看得到「花蓮市民 #編號」。'),
        h('li', {}, h('b', {}, '審核員：'), '林岳志委託的審核員協助審核內容，看得到待審和公開的文章、點子、回應與照片，看不到你的 LINE 名稱。'),
        h('li', {}, h('b', {}, '管理通知：'), '開啟 LINE 通知的管理者和審核員，網站會用他本人的 LINE 使用者代號傳送待處理件數給他。通知裡沒有任何人的內容或個資。'),
        h('li', {}, h('b', {}, '你發的內容：'), '文章、點子、回應、照片公開後，其他人看得到（沒登入的人只看得到文章摘要），請不要寫個資。'),
        h('li', {}, h('b', {}, '下架與申覆：'), '下架原因、你的申覆內容和回覆，只有你本人和網站管理者看得到。'),
        h('li', {}, h('b', {}, '自己刪除：'), '你自己刪除的待審文章和照片會永久刪除。'),
        h('li', {}, h('b', {}, '存在哪裡：'), '資料存在 Supabase 雲端資料庫（新加坡機房）。'),
        h('li', {}, h('b', {}, '想刪除資料：'), '請透過岳志的臉書粉專私訊聯絡，我們會刪除你的帳號資料。'))),
      h('p', {}, h('a', { class: 'btn link', href: '#/' }, '← 回首頁')));
  }

  // 從管理頁來登入：登入好就送回管理頁
  function pageAdminLogin() {
    if (me) { location.replace('admin.html'); return; }
    let go = false;
    try { go = sessionStorage.getItem('tks-admin-go') === '1'; sessionStorage.removeItem('tks-admin-go'); } catch (e) { /* 沒關係 */ }
    pageLogin('#/admin-login', '管理員請用 LINE 登入，登入後會回到管理頁。');
    if (go) startLineLogin('#/admin-login'); // 只自動跳一次，取消登入不會一直跳
  }

  // ---------- 路由 ----------
  function route() {
    const hash = location.hash || '#/';
    let m;
    const oldRemind = app.querySelector('dialog.remind');
    if (oldRemind) oldRemind.remove(); // 有些頁面要等資料才換畫面，先把提醒窗收掉
    if (hash !== '#/new') once.del('new-ok');
    if (hash === '#/admin-login') return pageAdminLogin();
    if (hash === '#/new') { pageNew(); return remindOfficialFirst(); }
    if (hash === '#/rules') return pageRules();
    if (hash === '#/privacy') return pagePrivacy();
    if (hash === '#/mine') return pageMine();
    if ((m = hash.match(/^#\/edit\/(\d+)$/))) return pageEdit(Number(m[1]));
    if ((m = hash.match(/^#\/post\/(\d+)$/))) return pageDetail(Number(m[1]));
    return pageList();
  }
  window.addEventListener('hashchange', () => { route(); if (location.hash !== '#/mine') refreshNews(); });
  // 別的分頁登入或登出了（例如 LINE App 開新分頁回來），這個分頁也跟著更新
  window.addEventListener('storage', async ev => {
    if (ev.key !== 'tks-auth') return;
    const was = !!me;
    await loadMe();
    if (was !== !!me) { route(); refreshNews(); }
  });
  (async () => {
    await finishLineLoginIfAny();
    await loadMe();
    route();
    if (location.hash !== '#/mine') refreshNews();
  })();
})();
