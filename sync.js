/* Cockpit : données dans Supabase, copie locale sur l'appareil, file d'attente hors ligne.
   Expose window.claude.use('db') avec la même forme que la base des artefacts Claude,
   pour que l'appli n'ait rien à changer : doc(path).get/set/delete/onSnapshot, collection(name).limit().get/onSnapshot. */
(() => {
  'use strict';
  const SB_URL = 'https://hkahfbqhojydxdfdrfqt.supabase.co';
  const SB_KEY = 'sb_publishable_1GZCy0e_2AlEIgGVy3k12Q_C9kkmgT0';
  const GOOGLE = false;   // passe à true une fois le fournisseur Google activé dans Supabase
  const HOME = location.origin + location.pathname.replace(/index\.html$/, '');

  const sb = window.supabase.createClient(SB_URL, SB_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'cockpit.auth' },
  });

  /* ---------- copie locale ---------- */
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem('sync.' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('sync.' + k, JSON.stringify(v)); } catch (e) { /* stockage plein ou bloqué */ } },
    del(k) { try { localStorage.removeItem('sync.' + k); } catch (e) { /* rien */ } },
  };
  let cache = LS.get('cache') || {};          // path -> data
  let outbox = LS.get('outbox') || [];        // [{ path, data (null = supprimé), at }]
  let owner = LS.get('owner') || null;        // e-mail du compte dont la copie vient
  let syncedAt = LS.get('syncedAt') || null;  // dernière lecture complète réussie
  const save = () => { LS.set('cache', cache); LS.set('outbox', outbox); LS.set('owner', owner); LS.set('syncedAt', syncedAt); };
  const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));

  /* ---------- état visible ---------- */
  const st = { session: null, online: navigator.onLine !== false, flushing: false, error: '' };
  let readyResolve; const ready = new Promise(r => { readyResolve = r; });
  if (syncedAt) readyResolve();

  /* ---------- écouteurs (forme Firestore) ---------- */
  const listeners = new Set();
  const META = { fromCache: false, hasPendingWrites: false };
  const docSnap = path => ({ id: path.split('/').pop(), exists: Object.prototype.hasOwnProperty.call(cache, path), data: () => clone(cache[path]), metadata: META });
  const colSnap = name => {
    const pre = name + '/', docs = Object.keys(cache).filter(p => p.startsWith(pre) && p.indexOf('/', pre.length) < 0).sort()
      .map(p => ({ id: p.slice(pre.length), exists: true, data: () => clone(cache[p]) }));
    return { docs, size: docs.length, empty: !docs.length, metadata: META };
  };
  const fire = l => { try { l.cb(l.kind === 'doc' ? docSnap(l.path) : colSnap(l.path)); } catch (e) { console.error(e); } };
  const touches = (l, paths) => !paths || paths.some(p => l.kind === 'doc' ? p === l.path : p.startsWith(l.path + '/'));
  const notify = paths => { ready.then(() => setTimeout(() => listeners.forEach(l => { if (touches(l, paths)) fire(l); }), 0)); };
  const listen = (kind, path, cb) => { const l = { kind, path, cb }; listeners.add(l); ready.then(() => { if (listeners.has(l)) fire(l); }); return () => listeners.delete(l); };

  /* ---------- écritures : tout de suite en local, puis en file d'attente ---------- */
  const write = (path, data) => {
    if (data == null) delete cache[path]; else cache[path] = clone(data);
    outbox = outbox.filter(o => o.path !== path);
    outbox.push({ path, data: data == null ? null : clone(data), at: new Date().toISOString() });
    save(); notify([path]); paint(); schedule(300);
    return Promise.resolve();
  };

  /* ---------- envoi de la file ---------- */
  let flushTimer = null;
  const schedule = ms => { clearTimeout(flushTimer); flushTimer = setTimeout(() => sync(), ms); };
  const isAuthErr = e => e && (e.status === 401 || e.code === 'PGRST301' || /JWT|auth/i.test(e.message || ''));

  const flush = async () => {
    if (!outbox.length || !st.session) return true;
    const batch = outbox.slice();
    const rows = batch.map(o => ({ owner: st.session.user.email, path: o.path, data: o.data, deleted: o.data == null, updated_at: o.at }));
    const { error } = await sb.from('docs').upsert(rows, { onConflict: 'owner,path' });
    if (error) throw error;
    outbox = outbox.filter(o => !batch.includes(o)); save();
    return true;
  };

  /* ---------- lecture complète : le serveur fait foi, sauf ce qui attend encore d'être envoyé ---------- */
  const pull = async () => {
    if (!st.session) return false;
    const { data, error } = await sb.from('docs').select('path,data,deleted');
    if (error) throw error;
    const pending = new Set(outbox.map(o => o.path)), next = {};
    for (const p of pending) if (Object.prototype.hasOwnProperty.call(cache, p)) next[p] = cache[p];
    for (const r of data) { if (pending.has(r.path) || r.deleted || r.data == null) continue; next[r.path] = r.data; }
    const changed = Object.keys(Object.assign({}, cache, next)).filter(p => JSON.stringify(cache[p]) !== JSON.stringify(next[p]));
    cache = next; syncedAt = new Date().toISOString(); owner = st.session.user.email; save();
    readyResolve();
    if (changed.length) notify(changed);
    return true;
  };

  let running = null, again = false;
  const sync = () => {
    if (running) { again = true; return running; }
    running = (async () => {
      do {
        again = false;
        if (!st.session || navigator.onLine === false) break;
        st.flushing = true; paint();
        try { await flush(); await pull(); st.error = ''; }
        catch (e) {
          console.warn('sync', e);
          if (isAuthErr(e)) { st.error = 'auth'; const { data } = await sb.auth.refreshSession().catch(() => ({ data: {} })); if (data && data.session) { st.session = data.session; st.error = ''; again = true; } }
          else st.error = 'net';
        }
        st.flushing = false; paint();
      } while (again);
      running = null;
      if (st.error === 'net') schedule(15000);
    })();
    return running;
  };

  /* ---------- l'objet base attendu par l'appli ---------- */
  const db = {
    doc: path => ({
      get: async () => { await ready; return docSnap(path); },
      set: data => write(path, data),
      update: data => write(path, Object.assign({}, cache[path] || {}, data)),
      delete: () => write(path, null),
      onSnapshot: (cb, _err) => listen('doc', path, cb),
    }),
    collection: name => {
      const q = {
        limit: () => q, orderBy: () => q, where: () => q,
        get: async () => { await ready; return colSnap(name); },
        onSnapshot: (cb, _err) => listen('col', name, cb),
        doc: id => db.doc(name + '/' + id),
      };
      return q;
    },
  };
  window.claude = { use: async name => (name === 'db' ? db : null) };

  /* ---------- pastille d'état : seulement quand il y a quelque chose à dire ---------- */
  let pill = null;
  const paint = () => {
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement('button'); pill.type = 'button'; pill.id = 'syncPill';
      pill.addEventListener('click', () => { if (st.error === 'auth' || !st.session) showLogin(true); else sync(); });
      document.body.appendChild(pill);
    }
    const n = outbox.length; let txt = '';
    if (navigator.onLine === false) txt = n ? `Hors ligne · ${n} en attente` : 'Hors ligne';
    else if (st.session == null && syncedAt) txt = 'Reconnecte-toi pour synchroniser';
    else if (st.error === 'auth') txt = 'Reconnecte-toi pour synchroniser';
    else if (st.error === 'net' && n) txt = `${n} en attente · réessai`;
    else if (n) txt = 'Synchronisation…';
    pill.textContent = txt; pill.hidden = !txt;
  };

  /* ---------- connexion ---------- */
  let loginBox = null;
  const showLogin = force => {
    if (loginBox) { loginBox.hidden = false; return; }
    if (!force && syncedAt) return;
    loginBox = document.createElement('div'); loginBox.id = 'loginBox';
    loginBox.innerHTML = `
      <div class="lb-card">
        <div class="lb-dial" aria-hidden="true"></div>
        <h1>Mon cockpit</h1>
        <p class="lb-sub">Connecte-toi une fois. Ensuite l'appli marche aussi sans réseau.</p>
        ${GOOGLE ? '<button type="button" class="lb-google" id="lbGoogle">Continuer avec Google</button><div class="lb-or">ou</div>' : ''}
        <form id="lbMail"><input type="email" id="lbEmail" autocomplete="email" placeholder="Ton e-mail" required>
        <button type="submit" class="lb-mail lb-main">Recevoir un lien de connexion</button></form>
        <form id="lbCode" hidden><input type="text" id="lbCodeIn" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Code reçu par e-mail">
        <button type="submit" class="lb-mail lb-main">Valider le code</button></form>
        <p class="lb-msg" id="lbMsg" role="status"></p>
        ${syncedAt ? '<button type="button" class="lb-close" id="lbClose">Plus tard</button>' : ''}
      </div>`;
    document.body.appendChild(loginBox);
    const msg = t => { loginBox.querySelector('#lbMsg').textContent = t; };
    loginBox.querySelector('#lbEmail').value = owner || '';
    if (GOOGLE) loginBox.querySelector('#lbGoogle').onclick = async () => {
      if (navigator.onLine === false) return msg('Pas de réseau : réessaie une fois connecté.');
      const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: HOME } });
      if (error) msg('Connexion Google indisponible pour le moment. Utilise le lien par e-mail.');
    };
    loginBox.querySelector('#lbMail').onsubmit = async e => {
      e.preventDefault();
      if (navigator.onLine === false) return msg('Pas de réseau : réessaie une fois connecté.');
      const email = loginBox.querySelector('#lbEmail').value.trim();
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: HOME, shouldCreateUser: true } });
      if (error) return msg('Envoi impossible. Réessaie dans une minute.');
      sentTo = email; loginBox.querySelector('#lbMail').hidden = true; loginBox.querySelector('#lbCode').hidden = false;
      loginBox.querySelector('#lbCodeIn').focus();
      msg('E-mail envoyé. Tape le code ici, ou ouvre le lien.');
    };
    let sentTo = '';
    loginBox.querySelector('#lbCode').onsubmit = async e => {
      e.preventDefault();
      const token = loginBox.querySelector('#lbCodeIn').value.replace(/\s/g, '');
      const { data, error } = await sb.auth.verifyOtp({ email: sentTo, token, type: 'email' });
      if (error) return msg('Code incorrect ou expiré.');
      onSession(data.session);
    };
    const close = loginBox.querySelector('#lbClose'); if (close) close.onclick = () => { loginBox.hidden = true; };
  };
  const hideLogin = () => { if (loginBox) loginBox.hidden = true; };

  const onSession = session => {
    st.session = session || null;
    if (session) {
      const email = session.user.email;
      if (owner && owner !== email) {                 // autre compte : on ne mélange pas les données
        cache = {}; outbox = []; syncedAt = null; save();
      }
      owner = email; save(); hideLogin(); sync(); if (session.access_token) sb.realtime.setAuth(session.access_token); live(true);
    } else { live(false); if (!syncedAt) showLogin(false); }
    paint();
  };

  const start = async () => {
    paint();
    const { data } = await sb.auth.getSession().catch(() => ({ data: {} }));
    onSession(data && data.session);
    sb.auth.onAuthStateChange((_ev, session) => { if ((session && session.access_token) !== (st.session && st.session.access_token)) onSession(session); });
  };
  let channel = null;
  const live = on => {
    if (on && !channel) channel = sb.channel('docs-changes').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, () => schedule(400)).subscribe();
    if (!on && channel) { sb.removeChannel(channel); channel = null; }
  };

  addEventListener('online', () => { paint(); schedule(200); });
  addEventListener('offline', paint);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(200); });
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 120000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  /* hors ligne au tout premier lancement, sans copie : on le dit plutôt que de laisser tourner */
  window.cockpitSync = { st, sync, signOut: async () => { await sb.auth.signOut(); cache = {}; outbox = []; syncedAt = null; owner = null; save(); location.reload(); }, pending: () => outbox.length };

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
})();
