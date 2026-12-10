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
  const css = `#lockBox{position:fixed;inset:0;z-index:200;background:var(--bg,#0b0b0c);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;padding:24px;user-select:none;-webkit-user-select:none}
#lockBox[hidden]{display:none}
#lockBox .lk-logo{width:72px;height:43px;background:url(logo.svg) center/contain no-repeat}
#lockBox .lk-t{margin:-10px 0 0;color:var(--ink-2,#a3a19a);font:500 15px var(--font,system-ui)}
#lockBox .lk-dots{display:flex;gap:18px}
#lockBox .lk-dots i{width:14px;height:14px;border-radius:50%;border:1.5px solid var(--ink-3,#6a696f)}
#lockBox .lk-dots i.on{background:var(--gold,#e3ba78);border-color:var(--gold,#e3ba78)}
#lockBox.shake .lk-dots{animation:lkshake .35s}
@keyframes lkshake{20%,60%{transform:translateX(-10px)}40%,80%{transform:translateX(10px)}}
#lockBox .lk-pad{display:grid;grid-template-columns:repeat(3,76px);gap:16px 26px}
#lockBox .lk-pad button{width:76px;height:76px;border-radius:50%;background:var(--card,#151517);color:var(--ink,#f3f1ec);font:500 28px var(--font,system-ui);display:flex;align-items:center;justify-content:center;border:0}
#lockBox .lk-pad button:active{background:var(--card-3,#2b2b2f)}
#lockBox .lk-pad button.lk-k{background:none;font-size:15px;color:var(--ink-2,#a3a19a)}
#lockBox .lk-pad button.lk-k svg{width:30px;height:30px}
#lockBox .lk-pad button:disabled{visibility:hidden}
#lockBox .lk-forgot{background:none;border:0;color:var(--ink-3,#6a696f);font:500 14px var(--font,system-ui)}
#lockBox .lk-msg{min-height:18px;margin:-14px 0 0;color:var(--crit,#ef8377);font:500 13px var(--font,system-ui)}`;
  const FP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 11v4M8.5 9.5a3.5 3.5 0 0 1 7 0V14a7 7 0 0 1-.8 3.3M8.5 13v1a10 10 0 0 0 1.2 4.7M5.5 8.5a7 7 0 0 1 13 0M5 12v1.5a13 13 0 0 0 .8 4.5M19 12v.5"/></svg>';
  const DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h11v14H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>';

  const build = () => {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    box = document.createElement('div'); box.id = 'lockBox'; box.hidden = true;
    box.innerHTML = `<div class="lk-logo" aria-hidden="true"></div><p class="lk-t">Entre ton code</p><div class="lk-dots"><i></i><i></i><i></i><i></i></div><p class="lk-msg" role="status"></p>
      <div class="lk-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button type="button" data-n="${n}">${n}</button>`).join('')}
      <button type="button" class="lk-k" id="lkBio" aria-label="Empreinte ou visage">${FP}</button><button type="button" data-n="0">0</button><button type="button" class="lk-k" id="lkDel" aria-label="Effacer">${DEL}</button></div>
      <button type="button" class="lk-forgot" id="lkForgot">Code oublié ?</button>`;
    document.body.appendChild(box);
    box.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => press(b.dataset.n)));
    box.querySelector('#lkDel').addEventListener('click', () => { entry = entry.slice(0, -1); dots(); });
    box.querySelector('#lkBio').addEventListener('click', tryBio);
    box.querySelector('#lkForgot').addEventListener('click', () => {
      msg('Touche encore pour te déconnecter : tes données restent en ligne, tu choisiras un nouveau code après.');
      const f = box.querySelector('#lkForgot'); f.textContent = 'Me déconnecter';
      f.onclick = async () => { clearPin(); if (window.cockpitSync) await window.cockpitSync.signOut(); else location.reload(); };
    });
    addEventListener('keydown', e => { if (box.hidden) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') { entry = entry.slice(0, -1); dots(); } });
  };
  const msg = t => { box.querySelector('.lk-msg').textContent = t || ''; };
  const dots = () => box.querySelectorAll('.lk-dots i').forEach((d, i) => d.classList.toggle('on', i < entry.length));
  const press = async n => {
    if (busy || entry.length >= 4) return;
    const until = get(K.fails) && get(K.fails).until; if (until && Date.now() < until) { msg(`Trop d’essais. Réessaie dans ${Math.ceil((until - Date.now()) / 1000)} s.`); return; }
    entry += n; dots(); if (entry.length < 4) return;
    busy = true; const ok = await checkPin(entry); busy = false;
    if (ok) { put(K.fails, null); unlock(); return; }
    const f = get(K.fails) || { n: 0 }; f.n = (f.n || 0) + 1; if (f.n >= 5) { f.until = Date.now() + 30000; f.n = 0; } put(K.fails, f);
    box.classList.add('shake'); setTimeout(() => { box.classList.remove('shake'); entry = ''; dots(); }, 380); msg(f.until ? 'Trop d’essais : attends 30 s.' : 'Code incorrect');
  };
  const tryBio = async () => { if (await askBio()) unlock(); };
  const unlock = () => { entry = ''; dots(); msg(''); box.hidden = true; document.documentElement.classList.remove('locked'); };
  const lock = () => {
    if (!hasPin()) return; if (!box) build();
    entry = ''; dots(); msg(''); box.hidden = false; document.documentElement.classList.add('locked');
    const f = box.querySelector('#lkForgot'); f.textContent = 'Code oublié ?'; f.onclick = null;
    box.querySelector('#lkBio').disabled = !bioOn();
    if (bioOn()) setTimeout(tryBio, 250);
  };

  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt >= lockAfter() * 1000 && (!box || box.hidden)) lock();
  });
  const start = () => { if (hasPin()) lock(); };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);

  window.cockpitLock = { hasPin, setPin, checkPin, clearPin, bioOn, bioAvailable, enableBio, disableBio, lockAfter, setLockAfter: s => put(K.after, s), lock };
})();
