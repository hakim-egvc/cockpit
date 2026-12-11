/* Verrou du cockpit : code à 4 chiffres à l'ouverture, empreinte ou visage en option (WebAuthn, reste sur l'appareil).
   Se reverrouille quand l'appli revient après un moment en arrière-plan. */
(() => {
  'use strict';
  const K = { pin: 'lock.pin', bio: 'lock.bio', after: 'lock.after', fails: 'lock.fails' };
  const get = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const put = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* rien */ } };
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const hash = async (pin, salt) => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)));

  const hasPin = () => { const p = get(K.pin); return !!(p && p.hash); };
  const bioOn = () => hasPin() && !!get(K.bio);
  const lockAfter = () => { const v = get(K.after); return typeof v === 'number' ? v : 30; };   // secondes en arrière-plan avant de reverrouiller
  const bioAvailable = async () => { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; } };

  const setPin = async pin => { const salt = b64(rand(16)); put(K.pin, { salt, hash: await hash(pin, salt) }); put(K.fails, null); };
  const checkPin = async pin => { const p = get(K.pin); return !!p && (await hash(pin, p.salt)) === p.hash; };
  const clearPin = () => { put(K.pin, null); put(K.bio, null); put(K.fails, null); };

  const enableBio = async () => {
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: rand(32), rp: { name: 'Cockpit', id: location.hostname }, user: { id: rand(16), name: 'cockpit', displayName: 'Cockpit' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000 } });
    put(K.bio, { id: b64(cred.rawId) }); return true;
  };
  const disableBio = () => put(K.bio, null);
  const askBio = async () => {
    const b = get(K.bio); if (!b) return false;
    try { await navigator.credentials.get({ publicKey: { challenge: rand(32), allowCredentials: [{ type: 'public-key', id: unb64(b.id) }], userVerification: 'required', timeout: 60000 } }); return true; }
    catch (e) { return false; }
  };

  /* ---------- écran de verrouillage ---------- */
  let box = null, entry = '', busy = false;
  const css = `#lockBox{position:fixed;inset:0;z-index:200;background:#000;display:flex;flex-direction:column;align-items:center;padding:calc(env(safe-area-inset-top,0px) + 9vh) 24px calc(env(safe-area-inset-bottom,0px) + 28px);user-select:none;-webkit-user-select:none;font-family:var(--font,system-ui)}
#lockBox[hidden]{display:none}
#lockBox .lk-ic{width:80px;height:80px;border-radius:50%;border:1.5px solid var(--gold,#e3ba78);display:flex;align-items:center;justify-content:center;color:var(--gold,#e3ba78)}
#lockBox .lk-ic svg{width:30px;height:30px}
#lockBox .lk-t{margin:30px 0 0;color:#fff;font-weight:500;font-size:26px;letter-spacing:-.01em;text-align:center}
#lockBox .lk-msg{min-height:20px;margin:10px 0 0;color:var(--ink-2,#a3a19a);font-size:14px;text-align:center}
#lockBox .lk-msg.bad{color:var(--crit,#ef8377)}
#lockBox .lk-dots{display:flex;gap:26px;margin:auto 0 0}
#lockBox .lk-dots i{width:20px;height:20px;border-radius:50%;border:2px solid var(--gold,#e3ba78);transition:background .12s}
#lockBox .lk-dots i.on{background:var(--gold,#e3ba78)}
#lockBox.shake .lk-dots{animation:lkshake .35s}
@keyframes lkshake{20%,60%{transform:translateX(-10px)}40%,80%{transform:translateX(10px)}}
#lockBox .lk-pad{display:grid;grid-template-columns:repeat(3,1fr);width:100%;max-width:330px;margin:auto 0 0;row-gap:6px}
#lockBox .lk-pad button{height:72px;background:none;border:0;color:#fff;font-size:30px;font-weight:400;display:flex;align-items:center;justify-content:center;border-radius:16px;-webkit-tap-highlight-color:transparent}
#lockBox .lk-pad button:active{background:rgba(255,255,255,.08)}
#lockBox .lk-pad button svg{width:36px;height:36px}
#lockBox .lk-pad button.hide{visibility:hidden}
#lockBox .lk-forgot{margin:22px 0 0;background:none;border:0;color:var(--gold,#e3ba78);font-size:16px;font-weight:500}
#lockBox .lk-forgot.hide{visibility:hidden}`;
  const FP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 11v4M8.5 9.5a3.5 3.5 0 0 1 7 0V14a7 7 0 0 1-.8 3.3M8.5 13v1a10 10 0 0 0 1.2 4.7M5.5 8.5a7 7 0 0 1 13 0M5 12v1.5a13 13 0 0 0 .8 4.5M19 12v.5"/></svg>';
  const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10" width="15" height="10" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/><path d="M9.5 15h.01M12 15h.01M14.5 15h.01" stroke-width="2.2"/></svg>';
  const DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M13.5 8.5 10 12l3.5 3.5"/></svg>';

  const build = () => {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    box = document.createElement('div'); box.id = 'lockBox'; box.hidden = true;
    box.innerHTML = `<div class="lk-ic" aria-hidden="true">${LOCK}</div><p class="lk-t">Entre ton code</p><p class="lk-msg" role="status"></p><div class="lk-dots"><i></i><i></i><i></i><i></i></div>
      <div class="lk-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button type="button" data-n="${n}">${n}</button>`).join('')}
      <button type="button" id="lkBio" aria-label="Empreinte ou visage">${FP}</button><button type="button" data-n="0">0</button><button type="button" id="lkDel" aria-label="Effacer">${DEL}</button></div>
      <button type="button" class="lk-forgot" id="lkForgot">Code oublié ?</button>`;
    document.body.appendChild(box);
    box.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => press(b.dataset.n)));
    box.querySelector('#lkDel').addEventListener('click', () => { entry = entry.slice(0, -1); dots(); });
    box.querySelector('#lkBio').addEventListener('click', tryBio);
    box.querySelector('#lkForgot').addEventListener('click', async () => {
      if (mode === 'set') { const cb = onDone; mode = 'unlock'; unlock(); if (cb) cb(false); return; }
      const f = box.querySelector('#lkForgot');
      if (!forgotArmed) { forgotArmed = true; f.textContent = 'Me déconnecter'; msg('Tes données restent en ligne. Reconnecte-toi par e-mail, puis choisis un nouveau code.'); return; }
      if (window.cockpitSync && window.cockpitSync.pending()) { const r = await window.cockpitSync.signOut(); if (r && r.pending) { msg(`${r.pending} saisie${r.pending > 1 ? 's' : ''} pas encore envoyée${r.pending > 1 ? 's' : ''}. Reconnecte-toi au réseau, puis réessaie.`, true); return; } }
      clearPin(); if (window.cockpitSync) await window.cockpitSync.signOut(); else location.reload();
    });
    addEventListener('keydown', e => { if (box.hidden) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') { entry = entry.slice(0, -1); dots(); } });
  };
  const msg = (t, bad) => { const m = box.querySelector('.lk-msg'); m.textContent = t || ''; m.classList.toggle('bad', !!bad); };
  const title = t => { box.querySelector('.lk-t').textContent = t; };
  let mode = 'unlock', first = '', onDone = null, forgotArmed = false;
  const dots = () => box.querySelectorAll('.lk-dots i').forEach((d, i) => d.classList.toggle('on', i < entry.length));
  const press = async n => {
    if (busy || entry.length >= 4) return;
    const until = get(K.fails) && get(K.fails).until; if (until && Date.now() < until) { msg(`Trop d’essais. Réessaie dans ${Math.ceil((until - Date.now()) / 1000)} s.`); return; }
    entry += n; dots(); if (entry.length < 4) return;
    if (mode === 'set') {
      if (!first) { first = entry; setTimeout(() => { entry = ''; dots(); title('Confirme ton code'); msg('Tape-le une deuxième fois'); }, 180); return; }
      if (entry === first) { busy = true; await setPin(entry); busy = false; const cb = onDone; mode = 'unlock'; unlock(); if (cb) cb(true); return; return; }
      first = ''; box.classList.add('shake'); setTimeout(() => { box.classList.remove('shake'); entry = ''; dots(); title('Choisis ton code'); msg('Les deux codes ne sont pas pareils. Recommence.', true); }, 380); return;
    }
    busy = true; const ok = await checkPin(entry); busy = false;
    if (ok) { put(K.fails, null); unlock(); return; }
    const f = get(K.fails) || { n: 0 }; f.n = (f.n || 0) + 1; if (f.n >= 5) { f.until = Date.now() + 30000; f.n = 0; } put(K.fails, f);
    box.classList.add('shake'); setTimeout(() => { box.classList.remove('shake'); entry = ''; dots(); }, 380); msg(f.until ? 'Trop d’essais : attends 30 s.' : 'Code incorrect', true);
  };
  const tryBio = async () => { if (await askBio()) unlock(); };
  const unlock = () => { onDone = null; entry = ''; dots(); msg(''); box.hidden = true; document.documentElement.classList.remove('locked'); };
  const choose = () => new Promise(res => {
    if (!box) build(); mode = 'set'; first = ''; entry = ''; dots(); title('Choisis ton code'); msg('4 chiffres, demandés à chaque ouverture');
    box.querySelector('#lkBio').classList.add('hide');
    const f = box.querySelector('#lkForgot'); f.textContent = 'Annuler'; f.classList.remove('hide');
    box.hidden = false; onDone = res;
  });
  const lock = () => {
    if (!hasPin()) return; if (!box) build();
    entry = ''; dots(); msg(''); box.hidden = false; document.documentElement.classList.add('locked');
    mode = 'unlock'; title('Entre ton code');
    forgotArmed = false; const f = box.querySelector('#lkForgot'); f.textContent = 'Code oublié ?'; f.classList.remove('hide');
    box.querySelector('#lkBio').classList.toggle('hide', !bioOn());
    if (bioOn()) setTimeout(tryBio, 250);
  };

  let hiddenAt = 0;
  /* le dernier moment où l'appli était ouverte et déverrouillée : une actualisation juste après ne redemande pas le code */
  const seen = () => { if (!box || box.hidden) put('lock.seen', Date.now()); };
  addEventListener('pagehide', seen); addEventListener('beforeunload', seen); setInterval(() => { if (document.visibilityState === 'visible') seen(); }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); seen(); }
    else if (hiddenAt && Date.now() - hiddenAt >= lockAfter() * 1000 && (!box || box.hidden)) lock();
  });
  const start = () => { const t = get('lock.seen'); if (hasPin() && !(typeof t === 'number' && Date.now() - t < Math.max(lockAfter(), 15) * 1000)) lock(); };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);

  window.cockpitLock = { choose, hasPin, setPin, checkPin, clearPin, bioOn, bioAvailable, enableBio, disableBio, lockAfter, setLockAfter: s => put(K.after, s), lock };
})();
