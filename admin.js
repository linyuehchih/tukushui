// 小人物吐苦水：岳志的管理頁（放行、下架寫原因、處理申覆、蓋「小人物已反映」章）
(function () {
  'use strict';

  const C = window.TKS_CONFIG;
  const app = document.getElementById('app');
  const POST_COLS = 'id,created_at,citizen_no,category,village,body,photo_path,status,hold_reason,me_too_count,comment_count,report_count,reflected_note,reflected_at,reported_to,reported_other,official_reply,reply_count,edited_at';
  const COMMENT_COLS = 'id,created_at,post_id,citizen_no,body,status,hold_reason,report_count,like_count,kind';
  const members = new Map(); // 市民編號 → { line_name, banned, user_id }（只有管理員讀得到）

  if (!window.supabase) { app.textContent = '網頁載入失敗，請檢查網路後重新整理。'; return; }
  // 兩種登入方式：LINE（跟前台共用同一份登入）、Email 收連結（備用，登入資料另外存）
  const makeClient = (storageKey, detectSessionInUrl) => window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl, storageKey }
  });
  const mailClient = makeClient('tks-admin-auth', true);
  const lineClient = makeClient('tks-auth', false);
  let sb = mailClient; // 目前用哪一個身分操作，登入檢查後決定

  // ---------- 小工具 ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  function render(...nodes) { app.replaceChildren(...nodes.flat(Infinity).filter(n => n != null && n !== false)); }
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3000);
  }
  const catOf = id => C.categories.find(c => c.id === id) || { name: '其他', icon: '💬' };
  function when(iso) {
    const d = new Date(iso);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function errText(e) { return (e && e.message) || '發生錯誤'; }
  async function signedUrls(paths) {
    const list = [...new Set(paths.filter(Boolean))];
    if (!list.length) return {};
    const { data } = await sb.storage.from('photos').createSignedUrls(list, 3600);
    const map = {};
    (data || []).forEach(x => { if (x.signedUrl) map[x.path] = x.signedUrl; });
    return map;
  }

  // ---------- 登入 ----------
  function pageLogin(note) {
    const email = h('input', { type: 'text', inputmode: 'email', autocomplete: 'email', placeholder: '你的 Email' });
    const msg = h('div', {});
    const btn = h('button', { type: 'submit', class: 'btn primary block' }, '寄登入連結給我');
    // LINE 登入要回首頁做（LINE 只認得首頁網址），做完會自動回到這裡
    const lineBtn = h('button', { type: 'button', class: 'btn line block', onclick: () => {
      try { sessionStorage.setItem('tks-admin-go', '1'); } catch (e) { /* 不能存就在首頁再按一次 */ }
      location.href = './#/admin-login';
    } }, '用 LINE 登入');
    const mailForm = h('form', { hidden: true, onsubmit: async (ev) => {
      ev.preventDefault(); msg.replaceChildren();
      const v = email.value.trim();
      if (!/^\S+@\S+\.\S+$/.test(v)) { msg.append(h('div', { class: 'notice err' }, '請填正確的 Email')); return; }
      btn.disabled = true;
      const { error } = await mailClient.auth.signInWithOtp({
        email: v,
        options: { emailRedirectTo: location.origin + location.pathname }
      });
      btn.disabled = false;
      if (error) { msg.append(h('div', { class: 'notice err' }, /rate|seconds/i.test(error.message) ? '寄太多次了，請過一陣子再試。' : '寄信失敗：' + errText(error))); return; }
      msg.append(h('div', { class: 'notice ok' }, '已寄出！請到信箱打開「Your sign-in link」那封信，點裡面的連結就會回到這裡並登入。（信可能在垃圾郵件匣）'));
    } },
      h('p', { class: 'hint' }, '填管理員 Email，收信點連結就能進來。寄信有次數限制，一小時只能寄幾封。'),
      h('label', { class: 'field' }, 'Email', email), msg, h('p', {}), btn);
    render(h('div', { class: 'card' },
      h('h1', {}, '🔐 管理頁登入'),
      note ? h('div', { class: 'notice warn' }, note) : null,
      h('p', { class: 'hint' }, '只有管理員和審核員的 LINE 帳號進得來。'),
      lineBtn,
      h('p', {}, h('button', { type: 'button', class: 'btn link small', onclick: () => { mailForm.hidden = !mailForm.hidden; } }, 'LINE 登不進來？改用 Email 收連結')),
      mailForm));
  }

  // ---------- 主畫面 ----------
  let tab = 'held';
  // role：'owner' 最高管理員／'moderator' 審核員。權限由資料庫把關，這裡只決定畫面顯示什麼
  async function pageAdmin(label, role, myNo) {
    const owner = role === 'owner';
    members.clear();
    const tabs = [['held', '⏳ 待審'], ['appeal', '📣 申覆'], ['public', '✅ 已公開'], ['hidden', '🙈 已藏起來'], ['members', '👥 成員'], ['logs', '📒 紀錄']]
      .filter(([k]) => owner || k === 'held' || k === 'public');
    if (!tabs.some(t => t[0] === tab)) tab = 'held';
    // 審核員不能處理自己發的內容
    const isOwnContent = x => !owner && myNo != null && x.citizen_no === myNo;
    const body = h('div', {});
    const heldBadge = h('span', { class: 'badge', hidden: true });
    const appealBadge = h('span', { class: 'badge', hidden: true });
    const takedowns = new Map(); // 文章編號 → 下架原因與申覆
    const tabBtns = tabs.map(([k, label]) => h('button', {
      class: 'btn small' + (tab === k ? ' on' : ''),
      onclick: () => { tab = k; tabBtns.forEach((b, i) => b.classList.toggle('on', tabs[i][0] === k)); load(); }
    }, label, k === 'held' ? heldBadge : (k === 'appeal' ? appealBadge : null)));

    async function refreshBadge() {
      const [a, b, c] = await Promise.all([
        sb.from('posts').select('id', { count: 'exact', head: true }).eq('status', 'held'),
        sb.from('comments').select('id', { count: 'exact', head: true }).eq('status', 'held'),
        owner ? sb.from('takedowns').select('post_id', { count: 'exact', head: true }).not('appealed_at', 'is', null).is('decided_at', null)
          : Promise.resolve({ count: 0 })
      ]);
      const n = (a.count || 0) + (b.count || 0);
      heldBadge.textContent = String(n); heldBadge.hidden = n === 0;
      appealBadge.textContent = String(c.count || 0); appealBadge.hidden = !c.count;
    }

    async function loadTakedowns(ids) {
      takedowns.clear();
      if (!owner || !ids.length) return;
      const { data, error } = await sb.from('takedowns').select('*').in('post_id', ids);
      if (error) { toast('下架紀錄讀取失敗：' + errText(error)); return; }
      data.forEach(t => takedowns.set(t.post_id, t));
    }

    // 等待處理的申覆（舊的在上面）
    async function loadAppeals() {
      const t = await sb.from('takedowns').select('*').not('appealed_at', 'is', null).is('decided_at', null)
        .order('appealed_at', { ascending: true }).limit(100);
      if (t.error) { body.replaceChildren(h('div', { class: 'notice err' }, errText(t.error))); return; }
      if (!t.data.length) { body.replaceChildren(h('p', { class: 'empty' }, '目前沒有待處理的申覆 🎉')); return; }
      const r = await sb.from('posts').select(POST_COLS).in('id', t.data.map(x => x.post_id));
      if (r.error) { body.replaceChildren(h('div', { class: 'notice err' }, errText(r.error))); return; }
      const [urls] = await Promise.all([signedUrls(r.data.map(p => p.photo_path)), loadMembers(r.data.map(p => p.citizen_no))]);
      if (tab !== 'appeal') return;
      takedowns.clear(); t.data.forEach(x => takedowns.set(x.post_id, x));
      const byId = new Map(r.data.map(p => [p.id, p]));
      body.replaceChildren(h('p', { class: 'hint' }, '每篇只能申覆一次。恢復＝重新公開；維持下架要寫一句回覆（發文者看得到）。'),
        ...t.data.map(x => byId.get(x.post_id)).filter(Boolean).map(p => postCard(p, urls[p.photo_path])));
    }

    // ---------- 成員管理（最高管理員） ----------
    let memberQuery = '';
    // 傳送程式（Edge Function notify）：查誰已加好友、傳測試通知
    async function callNotify(args) {
      const { data, error } = await sb.functions.invoke('notify', { body: args });
      if (error || !data) return { ok: false, ready: false, error: '通知功能連不上，請稍後再試' };
      return data;
    }
    async function loadPeople() {
      const q = h('input', { type: 'text', placeholder: '🔍 搜尋名稱或市民編號', 'aria-label': '搜尋成員' });
      q.value = memberQuery;
      const list = h('div', {});
      const lineBox = h('div', {});
      let people = [];
      const notify = { on: new Set(), loaded: false, line: null }; // line：傳送程式回報的狀態
      function draw() {
        list.replaceChildren(...(people.length ? people.map(m => personCard(m, search, notify, draw)) : [h('p', { class: 'empty' }, '找不到符合的成員。')]));
      }
      async function search() {
        const [found, on] = await Promise.all([sb.rpc('list_members', { p_q: memberQuery }), sb.rpc('list_notify')]);
        if (found.error) { list.replaceChildren(h('div', { class: 'notice err' }, errText(found.error))); return; }
        notify.loaded = !on.error;
        notify.on = new Set((on.data || []).map(Number));
        if (on.error) toast('通知名單讀取失敗：' + errText(on.error));
        people = found.data;
        draw();
      }
      async function checkLine() {
        lineBox.replaceChildren(h('p', { class: 'hint' }, '🔔 檢查通知帳號中…'));
        notify.line = await callNotify({ action: 'status' });
        const s = notify.line;
        lineBox.replaceChildren(s.ready
          ? h('p', { class: 'hint' }, '🔔 打勾的人由「' + s.name + '」傳 LINE：早上 6 點固定傳待處理件數，中午 12 點有待處理才傳。對方要先加好友',
            s.addUrl ? ['：', h('a', { href: s.addUrl, target: '_blank', rel: 'noopener' }, '加好友連結')] : null, '。')
          : h('div', { class: 'notice warn' }, '🔔 LINE 通知目前不能用：' + (s.error || '還沒設定好')));
        draw();
      }
      body.replaceChildren(
        h('p', { class: 'hint' }, '只列出用 LINE 登入過網站的人。審核員可以放行、下架內容，看得到待審內容與照片，看不到 LINE 名稱。'),
        lineBox,
        h('form', { class: 'search', onsubmit: (ev) => { ev.preventDefault(); memberQuery = q.value.trim(); search(); } },
          q, h('button', { type: 'submit', class: 'btn small' }, '搜尋')),
        list);
      await search();
      checkLine();
    }
    // 打勾決定誰收 LINE 通知（只有最高管理員和審核員有這一列）
    function notifyRow(m, name, notify, redraw) {
      if (m.role === 'member' || !notify.loaded) return null;
      const on = notify.on.has(Number(m.citizen_no));
      const box = h('input', { type: 'checkbox', checked: on, onchange: async () => {
        const want = box.checked;
        if (want && m.role === 'moderator' && !confirm('請先問過本人。\n確定要讓「' + name + '」收 LINE 待處理通知嗎？')) { box.checked = false; return; }
        box.disabled = true;
        const { error } = await sb.rpc('set_notify', { p_citizen_no: m.citizen_no, p_on: want });
        if (error) toast('失敗：' + errText(error));
        else { if (want) notify.on.add(Number(m.citizen_no)); else notify.on.delete(Number(m.citizen_no)); toast(want ? '已開啟 LINE 通知' : '已關閉 LINE 通知'); }
        redraw();
      } });
      const s = notify.line;
      const found = s && s.ready ? (s.people || []).find(p => Number(p.citizen_no) === Number(m.citizen_no)) : null;
      const friend = found ? found.friend : null;
      const test = on && s && s.ready && !m.banned ? h('button', { type: 'button', class: 'btn small', onclick: async () => {
        if (!confirm('確定要傳一則測試通知給「' + name + '」嗎？')) return;
        test.disabled = true;
        const r = await callNotify({ action: 'test', citizen_no: Number(m.citizen_no) });
        test.disabled = false;
        toast(r.ok ? '測試通知已送出' : '沒有送出：' + (r.error || '請稍後再試'));
      } }, '傳測試通知') : null;
      return h('div', { class: 'notify-row' },
        h('label', { class: 'check' }, box, '🔔 LINE 通知'),
        friend === true ? h('span', { class: 'hint' }, '✅ 已加好友')
          : friend === false ? h('span', { class: 'hint danger' }, '⚠️ 尚未加好友（收不到）') : null,
        on && m.banned ? h('span', { class: 'hint danger' }, '暫停中，不會傳送') : null,
        test);
    }
    function personCard(m, reload, notify, redraw) {
      const name = m.line_name || '市民 #' + m.citizen_no;
      const actions = [];
      if (m.role !== 'owner') {
        const isMod = m.role === 'moderator';
        actions.push(h('button', { class: 'btn small' + (isMod ? '' : ' primary'), onclick: async () => {
          if (!confirm(isMod ? '確定要移除「' + name + '」的審核員資格嗎？\nLINE 通知的打勾也會一起取消。'
            : '確定要指定「' + name + '」（市民 #' + m.citizen_no + '）當審核員嗎？\n對方可以放行、下架內容，看得到待審內容與照片。')) return;
          const { error } = await sb.rpc('set_moderator', { p_citizen_no: m.citizen_no, p_on: !isMod });
          if (error) toast('失敗：' + errText(error)); else toast(isMod ? '已移除審核員' : '已指定為審核員');
          reload();
        } }, isMod ? '移除審核員' : '設為審核員'));
        actions.push(h('button', { class: 'btn small' + (m.banned ? '' : ' danger'), onclick: async () => {
          const toBan = !m.banned;
          if (!confirm(toBan ? '確定要暫停「' + name + '」嗎？\n暫停後不能再發文、提點子、回應、按讚' + (isMod ? '，審核權限也一起停用' : '') + '。'
            : '確定要恢復「' + name + '」嗎？')) return;
          const { error } = await sb.from('devices').update({ banned: toBan }).eq('citizen_no', m.citizen_no);
          if (error) toast('失敗：' + errText(error)); else toast(toBan ? '已暫停這個帳號' : '已恢復這個帳號');
          members.clear(); reload();
        } }, m.banned ? '恢復帳號' : '暫停帳號'));
      }
      return h('article', { class: 'card' },
        h('div', {}, h('b', {}, name), ' ',
          m.role === 'owner' ? h('span', { class: 'tag' }, '👑 最高管理員') : null,
          m.role === 'moderator' ? h('span', { class: 'tag' }, '🛡️ 審核員') : null,
          m.banned ? h('b', { class: 'danger' }, ' 已暫停') : null),
        h('div', { class: 'meta' }, h('span', {}, '市民 #' + m.citizen_no),
          h('span', {}, m.last_login_at ? '最後登入 ' + when(m.last_login_at) : '尚無登入紀錄')),
        notifyRow(m, name, notify, redraw),
        actions.length ? h('div', { class: 'actions' }, actions) : null);
    }

    // ---------- 操作紀錄（最高管理員） ----------
    async function loadLogs() {
      const { data, error } = await sb.from('admin_logs').select('id,at,actor_label,action,target_type,target_id,snippet,detail')
        .order('id', { ascending: false }).limit(200);
      if (tab !== 'logs') return;
      if (error) { body.replaceChildren(h('div', { class: 'notice err' }, errText(error))); return; }
      if (!data.length) { body.replaceChildren(h('p', { class: 'empty' }, '還沒有紀錄。')); return; }
      body.replaceChildren(h('p', { class: 'hint' }, '最新的在上面，最多顯示 200 筆。紀錄不能修改或刪除。'),
        h('section', { class: 'card' }, data.map(l => h('div', { class: 'comment' },
          h('div', { class: 'meta' }, h('span', {}, when(l.at)), h('span', {}, l.actor_label)),
          h('div', {}, h('b', {}, l.action), ' ',
            l.target_type === 'post' ? h('a', { href: 'index.html#/post/' + l.target_id, target: '_blank' }, '文章 #' + l.target_id)
              : l.target_type === 'comment' ? '點子／回應 #' + l.target_id : null),
          l.snippet ? h('div', { class: 'body' }, l.snippet) : null,
          l.detail ? h('div', { class: 'hint' }, '說明：' + l.detail) : null))));
    }

    async function load() {
      body.replaceChildren(h('p', { class: 'empty' }, '載入中…'));
      refreshBadge();
      if (tab === 'appeal') return loadAppeals();
      if (tab === 'members') return loadPeople();
      if (tab === 'logs') return loadLogs();
      const { data: posts, error } = await sb.from('posts').select(POST_COLS).eq('status', tab)
        .order('created_at', { ascending: tab === 'held' }).limit(100);
      if (error) { body.replaceChildren(h('div', { class: 'notice err' }, errText(error))); return; }
      let comments = [];
      if (tab !== 'public') {
        const r = await sb.from('comments').select(COMMENT_COLS).eq('status', tab)
          .order('created_at', { ascending: tab === 'held' }).limit(100);
        if (r.error) { body.replaceChildren(h('div', { class: 'notice err' }, errText(r.error))); return; }
        comments = r.data;
      }
      const [urls] = await Promise.all([
        signedUrls(posts.map(p => p.photo_path)),
        loadMembers(posts.map(p => p.citizen_no).concat(comments.map(c => c.citizen_no))),
        loadTakedowns(posts.map(p => p.id))
      ]);
      const parts = [];
      if (tab === 'held') parts.push(h('p', { class: 'hint' }, '舊的在上面。放行＝公開；下架＝藏起來（' + (owner ? '之後還能救回' : '只有最高管理員能救回') + '）。'));
      if (posts.length) {
        parts.push(h('h2', {}, '文章（' + posts.length + '）'));
        posts.forEach(p => parts.push(postCard(p, urls[p.photo_path])));
      }
      if (comments.length) {
        parts.push(h('h2', {}, '點子與回應（' + comments.length + '）'));
        comments.forEach(c => parts.push(commentCard(c)));
      }
      if (!parts.length || (!posts.length && !comments.length)) {
        parts.push(h('p', { class: 'empty' }, tab === 'held' ? '目前沒有要審的，太好了 🎉' : '這裡是空的。'));
      }
      body.replaceChildren(...parts);
    }

    async function loadMembers(nos) {
      const need = [...new Set(nos.filter(n => n != null && !members.has(n)))];
      if (!owner || !need.length) return;
      const { data } = await sb.from('devices').select('user_id,citizen_no,line_name,banned').in('citizen_no', need);
      (data || []).forEach(d => members.set(d.citizen_no, d));
    }
    // 顯示 LINE 名稱＋封鎖按鈕（只有管理頁看得到）
    function memberTag(no) {
      const m = members.get(no);
      if (!m) return h('span', {}, '市民 #' + no);
      const btn = h('button', { class: 'btn link small' + (m.banned ? '' : ' danger'), onclick: async () => {
        const toBan = !m.banned;
        if (!confirm(toBan
          ? '確定要暫停「' + (m.line_name || '市民 #' + no) + '」嗎？\n暫停後不能再發文、提點子、回應、按讚（已發的內容不會自動下架）。'
          : '確定要恢復「' + (m.line_name || '市民 #' + no) + '」嗎？')) return;
        const { error } = await sb.from('devices').update({ banned: toBan }).eq('user_id', m.user_id);
        if (error) { toast('失敗：' + errText(error)); return; }
        m.banned = toBan; toast(toBan ? '已暫停這個帳號' : '已恢復這個帳號'); load();
      } }, m.banned ? '恢復帳號' : '暫停帳號');
      return h('span', {}, '市民 #' + no + '（LINE：' + (m.line_name || '未提供') + '）',
        m.banned ? h('b', { class: 'danger' }, ' 已暫停') : null, ' ', btn);
    }

    async function setPost(id, fields, okMsg) {
      const { error } = await sb.from('posts').update(fields).eq('id', id);
      if (error) { toast('失敗：' + errText(error)); return false; }
      toast(okMsg); load(); return true;
    }
    async function setComment(id, fields, okMsg) {
      const { error } = await sb.from('comments').update(fields).eq('id', id);
      if (error) { toast('失敗：' + errText(error)); return false; }
      toast(okMsg); load(); return true;
    }

    // 審核員走專用動作；回傳 false 代表內容已經變了
    async function staffAction(name, args, okMsg) {
      const { data, error } = await sb.rpc(name, args);
      if (error) { toast('失敗：' + errText(error)); return false; }
      toast(data ? okMsg : '這則內容剛剛有變動，請重新看一次');
      load(); return true;
    }

    // 放行時比對「最後修改時間」：發文者如果剛改過，就先重看，不會放行沒看過的內容
    async function approvePost(p) {
      if (!owner) return staffAction('staff_approve', { p_type: 'post', p_id: p.id, p_seen_edited_at: p.edited_at }, '已放行公開');
      let q = sb.from('posts').update({ status: 'public', hold_reason: null }).eq('id', p.id);
      q = p.edited_at ? q.eq('edited_at', p.edited_at) : q.is('edited_at', null);
      const { data, error } = await q.select('id');
      if (error) { toast('失敗：' + errText(error)); return; }
      toast(data.length ? '已放行公開' : '發文者剛修改或刪除了這篇，請重新看一次');
      load();
    }

    // 下架要寫原因（發文者看得到）
    function hideForm(p) {
      const sel = h('select', { 'aria-label': '下架原因' }, h('option', { value: '' }, '請選下架原因'),
        C.hideReasons.map(r => h('option', { value: r }, r)));
      const note = h('input', { type: 'text', maxlength: '80', placeholder: '補充說明（選「其他」必填）' });
      const send = h('button', { class: 'btn small danger', onclick: async () => {
        const extra = note.value.trim();
        if (!sel.value) { toast('請選下架原因'); return; }
        if (sel.value === '其他' && !extra) { toast('選「其他」請寫補充說明'); return; }
        send.disabled = true;
        const reason = sel.value === '其他' ? extra : sel.value + (extra ? '：' + extra : '');
        if (!owner) { if (!await staffAction('staff_hide', { p_type: 'post', p_id: p.id, p_reason: reason }, '已下架')) send.disabled = false; return; }
        const { error } = await sb.rpc('admin_hide_post', { pid: p.id, p_reason: reason });
        if (error) { send.disabled = false; toast('失敗：' + errText(error)); return; }
        toast('已下架'); load();
      } }, '確定下架');
      return h('div', { class: 'sub', hidden: true },
        h('p', { class: 'hint' }, '原因會顯示給發文者看，對方可以申覆一次。' + (owner ? '之後可以在「已藏起來」救回。' : '下架後只有最高管理員能救回。')),
        sel, h('p', {}), note, h('div', { class: 'actions' }, send));
    }

    const isPending = t => !!(t && t.appealed_at && !t.decided_at);
    function takedownInfo(p) {
      const t = takedowns.get(p.id);
      if (!t) return null;
      let decide = null;
      if (isPending(t) && p.status === 'hidden') {
        const reply = h('textarea', { maxlength: '300', placeholder: '回覆發文者（維持下架必填）', style: 'min-height:90px' });
        const go = async restore => {
          const text = reply.value.trim();
          if (!restore && !text) { toast('維持下架請寫一句回覆'); return; }
          if (!confirm(restore ? '確定要恢復公開嗎？' : '確定維持下架嗎？回覆送出後不能改。')) return;
          const { error } = await sb.rpc('admin_decide_appeal', { pid: p.id, p_restore: restore, p_reply: text || null });
          if (error) { toast('失敗：' + errText(error)); load(); return; }
          toast(restore ? '已恢復公開' : '已回覆，維持下架'); load();
        };
        decide = h('div', {}, reply, h('div', { class: 'actions' },
          h('button', { class: 'btn primary small', onclick: () => go(true) }, '✅ 恢復公開'),
          h('button', { class: 'btn small danger', onclick: () => go(false) }, '維持下架')));
      }
      return h('div', { class: 'sub' },
        t.reason ? h('div', {}, '下架原因：' + t.reason + '（' + when(t.hidden_at) + '）') : null,
        t.appealed_at ? h('div', { class: 'body' }, h('b', {}, '📣 申覆（' + when(t.appealed_at) + '）：'), t.appeal_text) : null,
        t.decided_at ? h('div', {}, '處理結果：' + (t.result === 'upheld' ? '維持下架' : '恢復公開') + (t.admin_reply ? '／回覆：' + t.admin_reply : '')) : null,
        decide);
    }

    function postCard(p, url) {
      const c = catOf(p.category);
      const actions = [];
      const pendingAppeal = p.status === 'hidden' && isPending(takedowns.get(p.id));
      // 有申覆在等的，用上面的「恢復公開／維持下架」處理，不另外放行
      if (p.status !== 'public' && !pendingAppeal) actions.push(h('button', { class: 'btn primary small', onclick: () => approvePost(p) }, '✅ 放行'));
      let hideBox = null;
      if (p.status !== 'hidden') {
        hideBox = hideForm(p);
        actions.push(h('button', { class: 'btn small danger', onclick: () => { hideBox.hidden = !hideBox.hidden; } }, '🙈 下架'));
      }
      if (isOwnContent(p)) { actions.splice(0, actions.length, h('span', { class: 'hint' }, '這是你自己發的，要由最高管理員處理。')); hideBox = null; }

      let stampBox = null;
      if (owner && p.status === 'public') {
        const note = h('input', { type: 'text', maxlength: '100', placeholder: '例：11/30 已向市公所反映' });
        note.value = p.reflected_note || '';
        stampBox = h('div', { class: 'sub' },
          p.reflected_at ? h('div', { class: 'stamp' }, h('b', {}, '✅ 小人物已反映'), p.reflected_note || '', ' (' + when(p.reflected_at) + ')') : null,
          h('label', { class: 'field' }, p.reflected_at ? '修改說明' : '蓋「小人物已反映」章', note),
          h('div', { class: 'actions' },
            h('button', { class: 'btn primary small', onclick: () => {
              const v = note.value.trim();
              if (!v) { toast('請寫一句說明'); return; }
              setPost(p.id, { reflected_note: v, reflected_at: p.reflected_at || new Date().toISOString() }, '已蓋章');
            } }, p.reflected_at ? '更新說明' : '蓋章'),
            p.reflected_at ? h('button', { class: 'btn small', onclick: () => {
              if (confirm('確定要拿掉「小人物已反映」章嗎？')) setPost(p.id, { reflected_note: null, reflected_at: null }, '已拿掉章');
            } }, '拿掉章') : null));
      }

      const commentsBox = h('div', {});
      const total = p.comment_count + (p.reply_count || 0);
      const showComments = p.status === 'public' && total > 0
        ? h('button', { class: 'btn link small', onclick: async () => {
            const { data, error } = await sb.from('comments').select(COMMENT_COLS).eq('post_id', p.id).eq('status', 'public').order('created_at');
            if (error) { toast(errText(error)); return; }
            await loadMembers(data.map(cm => cm.citizen_no));
            commentsBox.replaceChildren(h('div', { class: 'sub' }, data.map(cm => commentCard(cm, true))));
          } }, '看這篇的 ' + total + ' 則點子與回應')
        : null;

      return h('article', { class: 'card' },
        h('div', { class: 'meta' },
          h('span', { class: 'tag' }, c.icon + ' ' + c.name),
          h('span', {}, '📍 ' + p.village), memberTag(p.citizen_no),
          h('span', {}, when(p.created_at)), h('a', { href: 'index.html#/post/' + p.id, target: '_blank' }, '#' + p.id)),
        p.hold_reason ? h('div', { class: 'reason' }, '原因：' + p.hold_reason) : null,
        p.report_count ? h('div', { class: 'reason' }, '被檢舉 ' + p.report_count + ' 次') : null,
        h('div', { class: 'body' }, p.body),
        (p.reported_to || []).length ? h('div', { class: 'official' },
          h('div', {}, '📮 ' + ((p.reported_to || []).includes('none') ? '還沒向官方反映'
            : '已向 ' + p.reported_to.map(id => id === 'other' ? (p.reported_other || '其他單位')
              : (C.reportedTo.find(r => r.id === id) || { name: id }).name).join('、') + ' 反映')),
          p.official_reply ? h('div', { class: 'official-reply' }, h('b', {}, '官方回覆：'), p.official_reply) : null) : null,
        url ? h('img', { class: 'photo', src: url, alt: '附圖' }) : (p.photo_path ? h('p', { class: 'hint' }, '（照片讀取失敗）') : null),
        h('div', { class: 'counts' }, h('span', {}, '🙋 ' + p.me_too_count), h('span', {}, '💡 ' + p.comment_count), h('span', {}, '💬 ' + (p.reply_count || 0))),
        takedownInfo(p),
        h('div', { class: 'actions' }, actions, showComments),
        hideBox, commentsBox, stampBox);
    }

    function commentCard(cm, compact) {
      const actions = [];
      if (cm.status !== 'public') actions.push(h('button', { class: 'btn primary small', onclick: () => owner
        ? setComment(cm.id, { status: 'public', hold_reason: null }, '已放行公開')
        : staffAction('staff_approve', { p_type: 'comment', p_id: cm.id }, '已放行公開') }, '✅ 放行'));
      if (cm.status !== 'hidden') actions.push(h('button', { class: 'btn small danger', onclick: () => {
        if (!confirm(owner ? '確定要把這則藏起來嗎？' : '確定要把這則藏起來嗎？（只有最高管理員能救回）')) return;
        if (owner) setComment(cm.id, { status: 'hidden' }, '已藏起來');
        else staffAction('staff_hide', { p_type: 'comment', p_id: cm.id }, '已藏起來');
      } }, '🙈 下架'));
      if (isOwnContent(cm)) actions.splice(0, actions.length, h('span', { class: 'hint' }, '這是你自己發的，要由最高管理員處理。'));
      const inner = [
        h('div', { class: 'meta' }, h('span', { class: 'tag' }, cm.kind === 'reply' ? '💬 回應' : '💡 點子'), memberTag(cm.citizen_no),h('span', {}, when(cm.created_at)), h('span', {}, '👍 ' + (cm.like_count || 0)),
          compact ? null : h('a', { href: 'index.html#/post/' + cm.post_id, target: '_blank' }, '在文章 #' + cm.post_id)),
        cm.hold_reason ? h('div', { class: 'reason' }, '原因：' + cm.hold_reason) : null,
        cm.report_count ? h('div', { class: 'reason' }, '被檢舉 ' + cm.report_count + ' 次') : null,
        h('div', { class: 'body' }, cm.body),
        h('div', { class: 'actions' }, actions)];
      return compact ? h('div', { class: 'comment' }, inner) : h('article', { class: 'card' }, inner);
    }

    render(
      h('div', { class: 'meta' }, h('span', {}, '已登入：' + label),
        h('button', { class: 'btn link small', onclick: async () => { await sb.auth.signOut({ scope: 'local' }); start(); } }, '登出')),
      h('div', { class: 'tabs' }, tabBtns),
      body);
    load();
  }

  // ---------- 啟動 ----------
  async function nameOf(client, user) {
    if (client === mailClient) return user.email || '';
    const { data } = await client.from('devices').select('line_name').eq('user_id', user.id).maybeSingle();
    return 'LINE（' + ((data && data.line_name) || '未提供名稱') + '）';
  }
  async function start() {
    let notAdmin = null; // 有登入、但沒有任何管理權限
    const staff = [];
    for (const client of [lineClient, mailClient]) {
      const { data } = await client.auth.getSession();
      const session = data.session;
      if (!session || session.user.is_anonymous) continue;
      const { data: role, error } = await client.rpc('my_role');
      if (!error && role) staff.push({ client, user: session.user, role });
      else notAdmin = notAdmin || { client, user: session.user };
    }
    // 兩種登入都有時，優先用最高管理員身分
    const who = staff.find(s => s.role === 'owner') || staff[0];
    if (who) {
      sb = who.client;
      const me = await sb.from('devices').select('citizen_no').eq('user_id', who.user.id).maybeSingle();
      const label = await nameOf(who.client, who.user) + (who.role === 'owner' ? '・👑 最高管理員' : '・🛡️ 審核員');
      pageAdmin(label, who.role, me.data ? me.data.citizen_no : null);
      return;
    }
    if (!notAdmin) { pageLogin(); return; }
    const { client, user } = notAdmin;
    render(h('div', { class: 'card' },
      h('h1', {}, '登入成功，但這個帳號不是管理員'),
      h('p', {}, '已登入：' + await nameOf(client, user)),
      h('p', { class: 'hint' }, '只有管理員和審核員能使用管理頁。剛被指定為審核員的話，按「重新檢查」。'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: start }, '重新檢查'),
        h('button', { class: 'btn small', onclick: async () => { await client.auth.signOut({ scope: 'local' }); start(); } }, '登出'))));
  }
  mailClient.auth.onAuthStateChange((evt) => { if (evt === 'SIGNED_IN' && location.hash.includes('access_token')) history.replaceState(null, '', location.pathname); });
  start();
})();
