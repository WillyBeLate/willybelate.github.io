// Speicher für den Sammelordner außerhalb von Claude: alles liegt in der IndexedDB dieses Browsers.
// Stellt dieselbe Schnittstelle bereit, die index.html über claude.use('db') und claude.use('assets') erwartet.
(() => {
  const listeners = {}, urls = {};
  const open = new Promise((ok, no) => {
    const r = indexedDB.open('palworld-sammelordner', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('blobs'); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (stores, mode, work) => {
    const d = await open;
    return new Promise((ok, no) => {
      const t = d.transaction(stores, mode), out = work(...[].concat(stores).map(s => t.objectStore(s)));
      t.oncomplete = () => ok(out && 'result' in out ? out.result : out);
      t.onerror = t.onabort = () => no(t.error);
    });
  };
  const entries = async store => {
    const [keys, vals] = await run(store, 'readonly', s => ({ result: [s.getAllKeys(), s.getAll()] })).then(a => a.map(r => r.result));
    return keys.map((k, i) => [k, vals[i]]);
  };
  const loadUrls = async () => { for (const [id, b] of await entries('blobs')) urls[id] ||= URL.createObjectURL(b); };
  const tabs = 'BroadcastChannel' in self ? new BroadcastChannel('palworld-sammelordner') : null;
  const emit = async name => {
    const docs = (await entries('docs')).filter(([k]) => k.startsWith(name + '/')).map(([k, v]) => ({ id: k.slice(name.length + 1), data: () => v }));
    (listeners[name] || []).forEach(f => f({ docs, metadata: { fromCache: false } }));
  };
  const changed = async name => { await emit(name); tabs?.postMessage(name); };
  if (tabs) tabs.onmessage = async e => { await loadUrls(); emit(e.data); };

  const db = {
    collection: name => ({ onSnapshot(f, err) { (listeners[name] ||= []).push(f); emit(name).catch(e => err?.(e)); } }),
    doc: path => ({
      set: async v => { await run('docs', 'readwrite', s => s.put(JSON.parse(JSON.stringify(v)), path)); navigator.storage?.persist?.().catch(() => {}); await changed(path.split('/')[0]); },
      delete: async () => { await run('docs', 'readwrite', s => s.delete(path)); await changed(path.split('/')[0]); }
    })
  };
  const assets = {
    async upload(blob) {
      const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
      try { await run('blobs', 'readwrite', s => s.put(blob, id)); }
      catch (e) { throw { code: e?.name === 'QuotaExceededError' ? 'quota_or_state' : 'upstream_error' }; }
      urls[id] = URL.createObjectURL(blob);
      return { id, url: urls[id] };
    },
    async delete(id) { await run('blobs', 'readwrite', s => s.delete(id)); if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; } return { deleted: true }; }
  };
  window.claude = { use: async name => { try { await open; await loadUrls(); } catch { return null; } return { db, assets }[name] || null; } };
  window.fotoUrl = id => urls[id] || '';

  const asDataUrl = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(b); });
  window.sicherung = {
    async erstellen() {
      const docs = Object.fromEntries(await entries('docs')), fotos = {};
      for (const [id, b] of await entries('blobs')) fotos[id] = await asDataUrl(b);
      return new Blob([JSON.stringify({ app: 'palworld-sammelordner', version: 1, docs, fotos })], { type: 'application/json' });
    },
    // Prüft die Datei vollständig, bevor irgendetwas überschrieben wird.
    async lesen(file) {
      const d = JSON.parse(await file.text()), docs = {}, fotos = {};
      if (d?.app !== 'palworld-sammelordner' || typeof d.docs !== 'object') throw new Error('Format');
      for (const [id, u] of Object.entries(d.fotos || {}))
        if (/^[\w-]{8,64}$/.test(id) && /^data:image\/(jpeg|png|webp);base64,/.test(u)) fotos[id] = await (await fetch(u)).blob();
      let karten = 0;
      for (const [p, v] of Object.entries(d.docs)) {
        if (/^binder\/[A-Z0-9]+$/.test(p)) {
          const own = {};
          for (const [k, n] of Object.entries(v?.own || {})) if (/^[A-Z0-9-]+$/.test(k) && Number.isInteger(n) && n > 0) { own[k] = n; karten++; }
          docs[p] = { own };
        } else if (/^photos\/[\w-]+$/.test(p) && fotos[v?.img]) docs[p] = { img: v.img };
      }
      return { docs, fotos, karten, bilder: Object.keys(fotos).length };
    },
    async einspielen({ docs, fotos }) {
      await run(['docs', 'blobs'], 'readwrite', (a, b) => {
        a.clear(); b.clear();
        for (const [k, v] of Object.entries(docs)) a.put(v, k);
        for (const [k, v] of Object.entries(fotos)) b.put(v, k);
      });
      for (const k in urls) { URL.revokeObjectURL(urls[k]); delete urls[k]; }
      await loadUrls(); await changed('binder'); await changed('photos');
    }
  };
})();
