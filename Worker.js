// لوحة إعلانات "دفتر إدارة وحسابات" — Cloudflare Worker
// المتطلبات: KV Namespace باسم ADS (Binding) + متغير ADMIN_PASSWORD (كلمة سر اللوحة)
const PLACES = ['notes', 'calc', 'sudoku', 'reward', 'sudokubar'];
const CATS = ['محل تجاري', 'تعهدات', 'شركة بناء', 'مكتب عقاري', 'مكتب هندسي', 'وظائف وعمال', 'تطبيقات', 'أخرى'];
const NAMES = { notes: 'الملاحظات (شريط أعلى الصفحة)', calc: 'الحاسبة (شريط أسفل النافذة)', sudoku: 'السودوكو (إعلان بين المراحل)', reward: 'السودوكو (زر + مكافأة)', sudokubar: 'السودوكو (شريط أعلى الصفحة)' };
const HINTS = { notes: 'مقاس مناسب 1000×200', calc: 'مقاس مناسب 1000×200', sudoku: 'مقاس مناسب 800×800', reward: 'مقاس مناسب 800×800', sudokubar: 'مقاس مناسب 1000×200' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,X-Admin', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS' };
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...h } });

function defaults() {
  return { v: 1, master: true, places: {
    notes: { on: false, link: '', img: false, imgV: 0 },
    calc: { on: false, link: '', img: false, imgV: 0 },
    sudoku: { on: false, link: '', img: false, imgV: 0, every: 3 },
    reward: { on: false, link: '', img: false, imgV: 0, seconds: 5 },
    sudokubar: { on: false, link: '', img: false, imgV: 0 } } };
}
async function getCfg(env) {
  try { const s = await env.ADS.get('cfg'); if (s) { const c = JSON.parse(s); const d = defaults(); for (const n of PLACES) c.places[n] = { ...d.places[n], ...(c.places[n] || {}) }; return c; } } catch (e) {}
  return defaults();
}
function publicCfg(cfg, origin) {
  const out = { v: cfg.v, master: cfg.master !== false, places: {} };
  for (const n of PLACES) {
    const p = cfg.places[n];
    out.places[n] = { on: !!p.on && !!p.img, link: p.link || '', img: p.img ? origin + '/img/' + n + '?v=' + (p.imgV || cfg.v) : '' };
    if (n === 'sudoku') out.places[n].every = p.every || 3;
    if (n === 'reward') out.places[n].seconds = p.seconds || 5;
  }
  return out;
}
const okAdmin = (req, env) => !!env.ADMIN_PASSWORD && req.headers.get('X-Admin') === env.ADMIN_PASSWORD;
const cleanLink = (s) => { s = String(s || '').trim().slice(0, 500); return /^https?:\/\//i.test(s) ? s : ''; };
const clamp = (v, a, b, d) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };


// ---------- صفحات المعلنين + الدفع ----------
const defPackages = () => [{ id: 'p1', label: '3 أيام', days: 3, price: '0.10$' }, { id: 'p2', label: 'أسبوع', days: 7, price: '0.25$' }, { id: 'p3', label: '10 أيام', days: 10, price: '0.35$' }, { id: 'p4', label: 'أسبوعين', days: 14, price: '0.50$' }];
const defPay = () => ({ note: 'الدفع بالدولار حصراً عن طريق باركود شام كاش.', contactLabel: '', contactUrl: '', qr: false, qrV: 0, packages: defPackages(), freeCats: [] });
async function getDir(env) {
  try { const x = await env.ADS.get('dir'); if (x) { const d = JSON.parse(x); d.pay = { ...defPay(), ...(d.pay || {}) }; if (!Array.isArray(d.pay.packages) || !d.pay.packages.length) d.pay.packages = defPackages(); if (!Array.isArray(d.pay.freeCats)) d.pay.freeCats = []; d.items = Array.isArray(d.items) ? d.items : []; return d; } } catch (e) {}
  return { pay: defPay(), items: [] };
}
function publicDir(d, origin) {
  const now = Date.now();
  return { cats: CATS, pay: { note: d.pay.note, qr: d.pay.qr ? origin + '/dimg/qr?v=' + d.pay.qrV : '', contactLabel: d.pay.contactLabel, contactUrl: d.pay.contactUrl, packages: d.pay.packages, freeCats: d.pay.freeCats },
    items: d.items.filter(i => i.on && (!i.until || i.until > now)).map(i => ({ id: i.id, name: i.name, about: i.about, cat: i.cat || '', phone: i.phone || '', cover: i.cover ? origin + '/dimg/cover_' + i.id + '?v=' + i.cv : '', links: i.links })) };
}
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const KEYRE = /^(qr|cover_[a-z0-9]{4,12})$/;

// ---------- الطلبات ----------
const ordGet = async (env, id) => { try { const x = await env.ADS.get('ord:' + id); return x ? JSON.parse(x) : null; } catch (e) { return null; } };
const ordPut = (env, o) => env.ADS.put('ord:' + o.id, JSON.stringify(o));
async function idxGet(env) { try { return JSON.parse((await env.ADS.get('ordidx')) || '[]'); } catch (e) { return []; } }
async function goLive(env, o) {
  const dir = await getDir(env);
  o.st = 'live'; o.until = Date.now() + o.pkg.days * 86400000;
  if (o.img) { const r = await env.ADS.getWithMetadata('oimg:' + o.id, { type: 'arrayBuffer' }); if (r.value) await env.ADS.put('dimg:cover_' + o.id, r.value, { metadata: r.metadata || { type: 'image/jpeg' } }); }
  dir.items = dir.items.filter(i => i.id !== o.id);
  dir.items.unshift({ id: o.id, on: true, name: o.title, about: o.about, cat: o.cat, phone: o.phone, links: o.links.map(u => ({ t: 'رابط', u })), cover: !!o.img, cv: Date.now(), until: o.until, order: true });
  await env.ADS.put('dir', JSON.stringify(dir)); await ordPut(env, o);
}
async function expireCheck(env, o) { if (o.st === 'live' && o.until && o.until < Date.now()) { o.st = 'expired'; await ordPut(env, o); } return o; }
const b64bytes = (d) => { const bin = atob(d); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
      if (path === '/' || path === '/admin') return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      if (path === '/api/ads' && req.method === 'GET') return J(publicCfg(await getCfg(env), url.origin));
      if (path.startsWith('/img/') && req.method === 'GET') {
        const n = path.slice(5);
        if (!PLACES.includes(n)) return new Response('not found', { status: 404 });
        const r = await env.ADS.getWithMetadata('img:' + n, { type: 'arrayBuffer' });
        if (!r.value) return new Response('not found', { status: 404, headers: CORS });
        return new Response(r.value, { headers: { 'Content-Type': (r.metadata && r.metadata.type) || 'image/jpeg', 'Cache-Control': 'public, max-age=86400', ...CORS } });
      }
      if (path === '/api/dir' && req.method === 'GET') return J(publicDir(await getDir(env), url.origin));
      if (path.startsWith('/dimg/') && req.method === 'GET') {
        const k = path.slice(6);
        if (!KEYRE.test(k)) return new Response('not found', { status: 404 });
        const r = await env.ADS.getWithMetadata('dimg:' + k, { type: 'arrayBuffer' });
        if (!r.value) return new Response('not found', { status: 404, headers: CORS });
        return new Response(r.value, { headers: { 'Content-Type': (r.metadata && r.metadata.type) || 'image/jpeg', 'Cache-Control': 'public, max-age=86400', ...CORS } });
      }
      if (path === '/api/order' && req.method === 'POST') {
        const b = await req.json().catch(() => ({})), dir = await getDir(env);
        const ip = req.headers.get('CF-Connecting-IP') || 'x', rk = 'rl:' + ip + ':' + new Date().toISOString().slice(0, 10);
        const n = Number((await env.ADS.get(rk)) || 0); if (n >= 5) return J({ error: 'وصلت للحد اليومي من الطلبات، جرّب بكرا' }, 429);
        const pkg = dir.pay.packages.find(p => p.id === b.pkg);
        if (!CATS.includes(b.cat) || !pkg) return J({ error: 'اختيار غير صالح' }, 400);
        const title = str(b.title, 60), about = str(b.about, 600);
        if (title.length < 3 || about.length < 10) return J({ error: 'اكتب اسم الإعلان ونصه (10 أحرف على الأقل)' }, 400);
        const links = (Array.isArray(b.links) ? b.links : []).slice(0, 2).map(cleanLink).filter(Boolean), phone = str(b.phone, 30);
        if (!phone && !links.length) return J({ error: 'حط رقم تواصل أو رابط' }, 400);
        const id = rid(), tok = rid() + rid();
        let img = false;
        const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.img || ''));
        if (m && m[2].length <= 600000) { await env.ADS.put('oimg:' + id, b64bytes(m[2]), { metadata: { type: m[1] } }); img = true; }
        const free = dir.pay.freeCats.includes(b.cat) || /^0+([.,]0+)?\s*\$?$/.test(pkg.price.trim());
        const o = { id, tok, cat: b.cat, pkg: { id: pkg.id, label: pkg.label, days: pkg.days, price: pkg.price }, free, title, about, phone, links, img, st: 'pending', note: '', ref: '', created: Date.now(), until: 0 };
        await ordPut(env, o);
        const idx = await idxGet(env); idx.unshift(id); await env.ADS.put('ordidx', JSON.stringify(idx.slice(0, 300)));
        await env.ADS.put(rk, String(n + 1), { expirationTtl: 172800 });
        return J({ ok: 1, id, tok });
      }
      if (path.startsWith('/api/order/') && (req.method === 'GET' || req.method === 'POST')) {
        const parts = path.slice(11).split('/'), id = parts[0];
        let o = await ordGet(env, id);
        const tk = req.method === 'GET' ? url.searchParams.get('t') : ((await req.clone().json().catch(() => ({}))).t);
        if (!o || !tk || o.tok !== tk) return J({ error: 'طلب غير موجود' }, 404);
        o = await expireCheck(env, o);
        if (req.method === 'POST' && parts[1] === 'pay') {
          const b = await req.json().catch(() => ({}));
          if (o.st !== 'await_pay') return J({ error: 'ما بيمشي الدفع بهالحالة' }, 400);
          o.ref = str(b.ref, 80); if (!o.ref) return J({ error: 'اكتب رقم عملية التحويل' }, 400);
          o.st = 'pay_sent'; await ordPut(env, o);
        }
        const dir = await getDir(env), showPay = o.st === 'await_pay' || o.st === 'pay_sent';
        return J({ id: o.id, st: o.st, note: o.note || '', cat: o.cat, pkg: o.pkg.label, price: o.free ? 'مجاني' : o.pkg.price, title: o.title, until: o.until || 0, ref: o.ref || '',
          pay: showPay ? { qr: dir.pay.qr ? url.origin + '/dimg/qr?v=' + dir.pay.qrV : '', note: dir.pay.note, contactLabel: dir.pay.contactLabel, contactUrl: dir.pay.contactUrl } : null });
      }
      if (path === '/api/ev' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        if ((PLACES.includes(b.p) || /^adv_[a-z0-9]{4,12}$/.test(String(b.p))) && (b.e === 'view' || b.e === 'click')) {
          let st = {}; try { st = JSON.parse((await env.ADS.get('stat')) || '{}'); } catch (e) {}
          st[b.p] = st[b.p] || { view: 0, click: 0 }; st[b.p][b.e]++;
          await env.ADS.put('stat', JSON.stringify(st));
        }
        return J({ ok: 1 });
      }
      if (path.startsWith('/admin/api/')) {
        if (!env.ADMIN_PASSWORD) return J({ error: 'ADMIN_PASSWORD غير مضبوطة' }, 500);
        if (!okAdmin(req, env)) return J({ error: 'كلمة السر غلط' }, 401);
        if (path === '/admin/api/config' && req.method === 'GET') {
          let st = {}; try { st = JSON.parse((await env.ADS.get('stat')) || '{}'); } catch (e) {}
          return J({ cfg: await getCfg(env), stat: st, names: NAMES, hints: HINTS });
        }
        if (path === '/admin/api/config' && req.method === 'POST') {
          const b = await req.json(), cfg = await getCfg(env);
          cfg.master = b.master !== false;
          for (const n of PLACES) {
            const i = (b.places || {})[n]; if (!i) continue; const p = cfg.places[n];
            p.on = !!i.on; p.link = cleanLink(i.link);
            if (n === 'sudoku') p.every = clamp(i.every, 2, 10, 3);
            if (n === 'reward') p.seconds = clamp(i.seconds, 3, 15, 5);
          }
          cfg.v = (cfg.v || 1) + 1;
          await env.ADS.put('cfg', JSON.stringify(cfg));
          return J({ ok: 1, cfg });
        }
        if (path.startsWith('/admin/api/img/') && req.method === 'PUT') {
          const n = path.slice(15);
          if (!PLACES.includes(n)) return J({ error: 'مكان غير معروف' }, 400);
          const type = (req.headers.get('Content-Type') || '').split(';')[0];
          if (!/^image\/(jpeg|png|webp)$/.test(type)) return J({ error: 'نوع الصورة غير مدعوم' }, 400);
          const buf = await req.arrayBuffer();
          if (buf.byteLength > 3 * 1024 * 1024) return J({ error: 'الصورة كبيرة (أكتر من 3 ميغا)' }, 400);
          await env.ADS.put('img:' + n, buf, { metadata: { type } });
          const cfg = await getCfg(env); cfg.places[n].img = true; cfg.places[n].imgV = Date.now(); cfg.v++;
          await env.ADS.put('cfg', JSON.stringify(cfg));
          return J({ ok: 1, cfg });
        }
        if (path.startsWith('/admin/api/img/') && req.method === 'POST') { // حذف الصورة
          const n = path.slice(15);
          if (!PLACES.includes(n)) return J({ error: 'مكان غير معروف' }, 400);
          await env.ADS.delete('img:' + n);
          const cfg = await getCfg(env); cfg.places[n].img = false; cfg.places[n].on = false; cfg.v++;
          await env.ADS.put('cfg', JSON.stringify(cfg));
          return J({ ok: 1, cfg });
        }
        if (path === '/admin/api/dir' && req.method === 'GET') {
          let st = {}; try { st = JSON.parse((await env.ADS.get('stat')) || '{}'); } catch (e) {}
          return J({ dir: await getDir(env), stat: st, cats: CATS });
        }
        if (path === '/admin/api/dir' && req.method === 'POST') {
          const b = await req.json(), old = await getDir(env), d = { pay: { ...old.pay }, items: [] };
          const bp = b.pay || {};
          d.pay.note = str(bp.note, 500);
          if (Array.isArray(bp.packages)) d.pay.packages = bp.packages.slice(0, 6).map((p, k) => ({ id: 'p' + (k + 1), label: str(p.label, 20) || ('باقة ' + (k + 1)), days: clamp(p.days, 1, 365, 7), price: str(p.price, 20) || '0' }));
          if (Array.isArray(bp.freeCats)) d.pay.freeCats = bp.freeCats.filter(c => CATS.includes(c)); d.pay.contactLabel = str(bp.contactLabel, 30); d.pay.contactUrl = cleanLink(bp.contactUrl);
          const oldBy = {}; old.items.forEach(i => oldBy[i.id] = i);
          for (const i of (Array.isArray(b.items) ? b.items : []).slice(0, 50)) {
            const o = oldBy[i.id]; const id = o ? o.id : rid();
            d.items.push({ id, on: !!i.on, name: str(i.name, 60), about: str(i.about, 600), cat: CATS.includes(i.cat) ? i.cat : (o ? o.cat || '' : ''), phone: str(i.phone, 30), until: o ? o.until || 0 : 0, order: o ? !!o.order : false, cover: o ? !!o.cover : false, cv: o ? o.cv : 0,
              links: (Array.isArray(i.links) ? i.links : []).slice(0, 4).map(l => ({ t: str(l.t, 30), u: cleanLink(l.u) })).filter(l => l.u) });
          }
          for (const o of old.items) if (!d.items.some(i => i.id === o.id)) await env.ADS.delete('dimg:cover_' + o.id);
          await env.ADS.put('dir', JSON.stringify(d));
          return J({ ok: 1, dir: d });
        }
        if (path.startsWith('/admin/api/dimg/') && (req.method === 'PUT' || req.method === 'POST')) {
          let k = path.slice(16), del = false;
          if (k.endsWith('/del')) { del = true; k = k.slice(0, -4); }
          if (!KEYRE.test(k)) return J({ error: 'مفتاح غير صالح' }, 400);
          const d = await getDir(env);
          const item = k === 'qr' ? null : d.items.find(i => 'cover_' + i.id === k);
          if (k !== 'qr' && !item) return J({ error: 'احفظ المعلن أولاً' }, 400);
          if (del) { await env.ADS.delete('dimg:' + k); if (item) item.cover = false; else d.pay.qr = false; await env.ADS.put('dir', JSON.stringify(d)); return J({ ok: 1, dir: d }); }
          if (req.method !== 'PUT') return J({ error: 'طلب غير صالح' }, 400);
          const type = (req.headers.get('Content-Type') || '').split(';')[0];
          if (!/^image\/(jpeg|png|webp)$/.test(type)) return J({ error: 'نوع الصورة غير مدعوم' }, 400);
          const buf = await req.arrayBuffer();
          if (buf.byteLength > 3 * 1024 * 1024) return J({ error: 'الصورة كبيرة (أكتر من 3 ميغا)' }, 400);
          await env.ADS.put('dimg:' + k, buf, { metadata: { type } });
          if (item) { item.cover = true; item.cv = Date.now(); } else { d.pay.qr = true; d.pay.qrV = Date.now(); }
          await env.ADS.put('dir', JSON.stringify(d));
          return J({ ok: 1, dir: d });
        }
        if (path === '/admin/api/orders' && req.method === 'GET') {
          const idx = await idxGet(env), out = [];
          for (const id of idx) { let o = await ordGet(env, id); if (!o) continue; o = await expireCheck(env, o); const { tok, ...rest } = o; out.push(rest); }
          return J({ orders: out });
        }
        if (path.startsWith('/admin/api/oimg/') && req.method === 'GET') {
          const r = await env.ADS.getWithMetadata('oimg:' + path.slice(16), { type: 'arrayBuffer' });
          if (!r.value) return new Response('not found', { status: 404, headers: CORS });
          return new Response(r.value, { headers: { 'Content-Type': (r.metadata && r.metadata.type) || 'image/jpeg', ...CORS } });
        }
        if (path.startsWith('/admin/api/order/') && req.method === 'POST') {
          const id = path.slice(17), b = await req.json().catch(() => ({})); let o = await ordGet(env, id);
          if (!o) return J({ error: 'طلب غير موجود' }, 404);
          const act = b.action;
          if (act === 'approve' && o.st === 'pending') { if (o.free) await goLive(env, o); else { o.st = 'await_pay'; o.note = ''; await ordPut(env, o); } }
          else if (act === 'reject' && ['pending', 'await_pay', 'pay_sent'].includes(o.st)) { o.st = 'rejected'; o.note = str(b.note, 200); await ordPut(env, o); }
          else if (act === 'unpay' && o.st === 'pay_sent') { o.st = 'await_pay'; o.note = str(b.note, 200); o.ref = ''; await ordPut(env, o); }
          else if (act === 'confirm' && (o.st === 'await_pay' || o.st === 'pay_sent')) { await goLive(env, o); }
          else if (act === 'delete') {
            await env.ADS.delete('ord:' + id); await env.ADS.delete('oimg:' + id); await env.ADS.delete('dimg:cover_' + id);
            const dir = await getDir(env); dir.items = dir.items.filter(i => i.id !== id); await env.ADS.put('dir', JSON.stringify(dir));
            const idx = (await idxGet(env)).filter(x => x !== id); await env.ADS.put('ordidx', JSON.stringify(idx));
            return J({ ok: 1 });
          } else return J({ error: 'إجراء غير مسموح بهالحالة' }, 400);
          return J({ ok: 1, order: o });
        }
        if (path === '/admin/api/resetstat' && req.method === 'POST') { await env.ADS.delete('stat'); return J({ ok: 1 }); }
      }
      return new Response('not found', { status: 404, headers: CORS });
    } catch (e) {
      return J({ error: String(e && e.message || e) }, 500);
    }
  }
};

const ADMIN_HTML = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>لوحة الإعلانات</title>
<style>
*{box-sizing:border-box}body{margin:0;font:600 15px Tahoma,Arial,sans-serif;background:#e8f2f9;color:#10243a;padding:10px;padding-bottom:90px}
h1{font-size:19px;text-align:center;margin:6px 0 12px}.card{background:#fff;border-radius:14px;padding:12px;margin:0 0 12px;box-shadow:0 2px 8px #0002}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:8px 0}
input[type=text],input[type=password],input[type=number],input[type=url],textarea{width:100%;padding:11px;border:1.5px solid #9bb7d1;border-radius:10px;font:inherit}
textarea{min-height:90px;resize:vertical}.ltr{direction:ltr;text-align:left}
button{border:0;border-radius:11px;padding:12px 14px;font:800 15px Tahoma,Arial,sans-serif;background:#2d4f73;color:#fff}
button.g{background:#1e9a52}button.r{background:#c62828}button.o{background:#e5a34e;color:#000}
.tabs{display:flex;gap:6px;margin-bottom:12px}.tabs button{flex:1;background:#fff;color:#2d4f73;border:2px solid #2d4f73;padding:10px 4px}.tabs button.on{background:#2d4f73;color:#fff}
.sw{position:relative;width:54px;height:30px;flex:none}.sw input{opacity:0;width:100%;height:100%;position:absolute;inset:0;margin:0}
.sw i{pointer-events:none;position:absolute;inset:0;background:#b8c4d0;border-radius:15px;transition:.2s}.sw i:before{content:"";position:absolute;width:24px;height:24px;border-radius:50%;background:#fff;top:3px;right:3px;transition:.2s}
.sw input:checked+i{background:#1e9a52}.sw input:checked+i:before{right:27px}
.prev{width:100%;max-height:170px;object-fit:contain;background:#f1f5f9;border-radius:10px;border:1px dashed #9bb7d1;display:block;margin:6px 0}
.small{font-size:12px;color:#456}.stat{font-size:13px;color:#145b2c;background:#e3f5e9;border-radius:8px;padding:5px 9px;display:inline-block}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fffe;padding:10px;display:flex;gap:8px;box-shadow:0 -2px 8px #0003}.bar button{flex:1}
#msg{position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#222e;color:#fff;padding:9px 16px;border-radius:20px;display:none;z-index:9}
.lk{display:grid;grid-template-columns:1fr 2fr;gap:6px;margin:5px 0}.lk3{display:grid;grid-template-columns:2fr 1fr 1.3fr;gap:6px;margin:5px 0}select{width:100%;padding:11px;border:1.5px solid #9bb7d1;border-radius:10px;font:inherit;background:#fff}.chip{display:inline-block;padding:3px 10px;border-radius:12px;font-size:12px;font-weight:800;background:#e3eaf2}.chip.p{background:#ffe9b8}.chip.g{background:#d3f2dd}.chip.b{background:#ffd5d5}.oi{width:100%;max-height:200px;object-fit:contain;background:#f1f5f9;border-radius:10px;margin:6px 0}.btnrow{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.btnrow button{flex:1;padding:10px 6px;font-size:14px}
</style></head><body><div id="msg"></div>
<div id="login"><h1>🔐 لوحة الإعلانات</h1><div class="card"><div class="small">اكتب كلمة السر</div><div class="row"><input id="pw" type="password" autocomplete="current-password"></div><button id="enterBtn" class="g" style="width:100%">دخول</button></div></div>
<div id="app" style="display:none"><h1>📢 لوحة دفتر إدارة وحسابات</h1>
<div class="tabs"><button data-t="ads" class="on">الإعلانات</button><button data-t="ord" id="ordTab">الطلبات</button><button data-t="adv">المعلنين</button><button data-t="pay">الدفع</button></div>
<div id="t_ads"><div class="card"><div class="row"><b>تشغيل كل الإعلانات</b><label class="sw"><input type="checkbox" id="master"><i></i></label></div><div class="small">إذا طفيتها ما بيظهر أي إعلان بالتطبيق.</div></div><div id="cards"></div></div>
<div id="t_ord" style="display:none"><div id="ords"></div></div>
<div id="t_adv" style="display:none"><div id="advs"></div><button class="g" style="width:100%" id="addAdv">➕ إضافة معلن</button></div>
<div id="t_pay" style="display:none"><div class="card"><div class="small">الباقات (الاسم، عدد الأيام، السعر بالدولار)</div><div id="pk"></div><div class="small">فئات إعلاناتها مجانية (ما بتحتاج دفع)</div><div id="fc"></div>
<div class="small">ملاحظة تظهر فوق الباركود</div><div class="row"><textarea id="p_note" maxlength="500"></textarea></div>
<div class="small">باركود شام كاش</div><img id="p_qr" class="prev" style="display:none"><div class="row"><button class="o" id="p_qrPick">🖼 رفع صورة الباركود</button><button class="r" id="p_qrDel" style="display:none">حذف</button></div>
<div class="small">زر التواصل (اختياري): اسمه ورابطه (واتساب، تلغرام، فيسبوك…)</div><div class="lk"><input id="p_cl" type="text" placeholder="الاسم" maxlength="30"><input id="p_cu" class="ltr" type="url" placeholder="https://..."></div></div></div>
<div class="bar"><button class="g" id="saveBtn">💾 حفظ كل التغييرات</button><button class="o" id="reloadBtn">↻ تحديث</button></div></div>
<script>
let PW=sessionStorage.getItem('pw')||'',D=null,DIR=null,ST={},CATS=[],ORD=[];
const $=id=>document.getElementById(id);
function toast(t){const m=$('msg');m.textContent=t;m.style.display='block';clearTimeout(window.__t);window.__t=setTimeout(()=>m.style.display='none',2600);}
async function api(path,opt={}){const r=await fetch(path,{...opt,headers:{'X-Admin':PW,...(opt.headers||{})}});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'خطأ');return j;}
async function enter(){PW=$('pw').value||PW;try{D=await api('/admin/api/config');const x=await api('/admin/api/dir');DIR=x.dir;ST=x.stat||{};CATS=x.cats||[];sessionStorage.setItem('pw',PW);$('login').style.display='none';$('app').style.display='block';await loadOrders();drawAds();drawAdvs();drawPay();drawOrds();}catch(e){toast(e.message);}}
async function refetch(){D=await api('/admin/api/config');const x=await api('/admin/api/dir');DIR=x.dir;ST=x.stat||{};}
function pickImg(done){const f=document.createElement('input');f.type='file';f.accept='image/*';f.onchange=async()=>{const file=f.files[0];if(!file)return;try{toast('عم يتجهز...');await done(await shrink(file));}catch(e){toast(e.message);}};f.click();}
function shrink(file){return new Promise((ok,no)=>{const im=new Image(),u=URL.createObjectURL(file);im.onload=()=>{const M=1000,k=Math.min(1,M/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(b=>b?ok(b):no(new Error('تعذر تجهيز الصورة')),'image/jpeg',.85);};im.onerror=()=>no(new Error('الصورة غير صالحة'));im.src=u;});}
document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tabs button').forEach(x=>x.classList.toggle('on',x===b));['ads','ord','adv','pay'].forEach(t=>$('t_'+t).style.display=(t===b.dataset.t)?'block':'none');});
/* ---- ads tab ---- */
function drawAds(){$('master').checked=D.cfg.master!==false;const box=$('cards');box.innerHTML='';
 for(const n of Object.keys(D.names)){const p=D.cfg.places[n],st=ST[n]||{view:0,click:0};
  const c=document.createElement('div');c.className='card';c.dataset.n=n;
  c.innerHTML='<div class="row"><b></b><label class="sw"><input type="checkbox" class="on"><i></i></label></div><img class="prev"><div class="small hint"></div><div class="row"><button class="o pk">🖼 اختيار صورة</button><button class="r dl">حذف الصورة</button></div><div class="small">رابط الإعلان (اختياري)</div><div class="row"><input class="link ltr" type="url" placeholder="https://..."></div><div class="ex"></div><div class="stat"></div>';
  c.querySelector('b').textContent=D.names[n];c.querySelector('.hint').textContent=D.hints[n]+' — الصورة بتتصغر لحالها قبل الرفع';
  const im=c.querySelector('.prev');if(p.img)im.src='/img/'+n+'?v='+(p.imgV||1);else im.style.display='none';
  if(!p.img)c.querySelector('.dl').style.display='none';
  c.querySelector('.stat').textContent='👁 '+st.view+' ظهور · 👆 '+st.click+' ضغطة';
  c.querySelector('.on').checked=!!p.on;c.querySelector('.link').value=p.link||'';
  if(n==='sudoku'){c.querySelector('.ex').innerHTML='<div class="small">كل كم مرحلة بيطلع الإعلان (2 إلى 10)</div><div class="row"><input class="every" type="number" min="2" max="10"></div>';c.querySelector('.every').value=p.every||3;}
  if(n==='reward'){c.querySelector('.ex').innerHTML='<div class="small">مدة الإعلان بالثواني (3 إلى 15)</div><div class="row"><input class="secs" type="number" min="3" max="15"></div>';c.querySelector('.secs').value=p.seconds||5;}
  c.querySelector('.pk').onclick=()=>pickImg(async b=>{await api('/admin/api/img/'+n,{method:'PUT',headers:{'Content-Type':b.type},body:b});await refetch();drawAds();toast('انرفعت الصورة ✓');});
  c.querySelector('.dl').onclick=async()=>{if(!confirm('حذف صورة هالمكان؟'))return;await api('/admin/api/img/'+n,{method:'POST'});await refetch();drawAds();};
  box.appendChild(c);}
 const rs=document.createElement('button');rs.className='r';rs.style.width='100%';rs.textContent='تصفير الإحصائيات';rs.onclick=async()=>{if(!confirm('تصفير الإحصائيات؟'))return;await api('/admin/api/resetstat',{method:'POST'});await refetch();drawAds();drawAdvs();};box.appendChild(rs);}
function collectAds(){const places={};document.querySelectorAll('#cards .card[data-n]').forEach(c=>{const n=c.dataset.n;places[n]={on:c.querySelector('.on').checked,link:c.querySelector('.link').value};if(n==='sudoku')places[n].every=c.querySelector('.every').value;if(n==='reward')places[n].seconds=c.querySelector('.secs').value;});return{master:$('master').checked,places};}
/* ---- advertisers tab ---- */
function drawAdvs(){const box=$('advs');box.innerHTML='';
 DIR.items.forEach((it,ix)=>{const st=ST['adv_'+it.id]||{view:0,click:0};
  const c=document.createElement('div');c.className='card';c.dataset.id=it.id;
  c.innerHTML='<div class="row"><b>معلن</b><label class="sw"><input type="checkbox" class="on"><i></i></label></div><div class="small">اسم المعلن / الصفحة</div><div class="row"><input class="nm" type="text" maxlength="60"></div><div class="small">الفئة</div><div class="row"><select class="ct"></select></div><div class="small">رقم التواصل (اختياري)</div><div class="row"><input class="ph" type="text" maxlength="30"></div><div class="small">نبذة (وصف الصفحة)</div><div class="row"><textarea class="ab" maxlength="600"></textarea></div><img class="prev cv"><div class="row"><button class="o pk">🖼 صورة الغلاف</button><button class="r dl">حذف الصورة</button></div><div class="small">الروابط (حتى 4): الاسم والرابط</div><div class="lks"></div><div class="row"><button class="up">⬆</button><button class="dn">⬇</button><button class="r rm">🗑 حذف المعلن</button></div><div class="stat"></div>';
  c.querySelector('.on').checked=!!it.on;c.querySelector('.nm').value=it.name||'';c.querySelector('.ab').value=it.about||'';c.querySelector('.ph').value=it.phone||'';const sel=c.querySelector('.ct');sel.innerHTML='<option value="">بدون فئة</option>'+CATS.map(x=>'<option>'+x+'</option>').join('');sel.value=it.cat||'';
  const cv=c.querySelector('.cv');if(it.cover)cv.src='/dimg/cover_'+it.id+'?v='+(it.cv||1);else{cv.style.display='none';c.querySelector('.dl').style.display='none';}
  const L=c.querySelector('.lks');for(let k=0;k<4;k++){const l=(it.links||[])[k]||{t:'',u:''};const d=document.createElement('div');d.className='lk';d.innerHTML='<input class="lt" type="text" placeholder="الاسم" maxlength="30"><input class="lu ltr" type="url" placeholder="https://...">';d.querySelector('.lt').value=l.t||'';d.querySelector('.lu').value=l.u||'';L.appendChild(d);}
  c.querySelector('.stat').textContent='👁 '+st.view+' ظهور · 👆 '+st.click+' ضغطة';
  c.querySelector('.pk').onclick=()=>pickImg(async b=>{await saveDir();await api('/admin/api/dimg/cover_'+it.id,{method:'PUT',headers:{'Content-Type':b.type},body:b});await refetch();drawAdvs();toast('انرفعت الصورة ✓');});
  c.querySelector('.dl').onclick=async()=>{await api('/admin/api/dimg/cover_'+it.id+'/del',{method:'POST'});await refetch();drawAdvs();};
  c.querySelector('.rm').onclick=async()=>{if(!confirm('حذف هالمعلن نهائياً؟'))return;DIR.items=readAdvs().filter(x=>x.id!==it.id);await saveDir(true);await refetch();drawAdvs();};
  c.querySelector('.up').onclick=()=>{const a=readAdvs();if(ix>0){[a[ix-1],a[ix]]=[a[ix],a[ix-1]];DIR.items=a;drawAdvs();}};
  c.querySelector('.dn').onclick=()=>{const a=readAdvs();if(ix<a.length-1){[a[ix+1],a[ix]]=[a[ix],a[ix+1]];DIR.items=a;drawAdvs();}};
  box.appendChild(c);});
 if(!DIR.items.length){const e=document.createElement('div');e.className='card small';e.textContent='لسا ما في معلنين. اضغط إضافة معلن.';box.appendChild(e);}}
function readAdvs(){return[...document.querySelectorAll('#advs .card[data-id]')].map(c=>{const old=DIR.items.find(x=>x.id===c.dataset.id)||{};return{id:c.dataset.id,on:c.querySelector('.on').checked,name:c.querySelector('.nm').value,about:c.querySelector('.ab').value,cat:c.querySelector('.ct').value,phone:c.querySelector('.ph').value,cover:old.cover,cv:old.cv,links:[...c.querySelectorAll('.lk')].map(d=>({t:d.querySelector('.lt').value,u:d.querySelector('.lu').value})).filter(l=>l.u.trim())};});}
function readPay(){return{note:$('p_note').value,contactLabel:$('p_cl').value,contactUrl:$('p_cu').value,packages:[...document.querySelectorAll('#pk .lk3')].map(r=>({label:r.children[0].value,days:r.children[1].value,price:r.children[2].value})),freeCats:[...document.querySelectorAll('#fc input:checked')].map(x=>x.value)};}
async function saveDir(skipRead){const items=skipRead?DIR.items:readAdvs();const r=await api('/admin/api/dir',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pay:readPay(),items})});DIR=r.dir;}
$('addAdv').onclick=async()=>{try{const items=readAdvs();items.push({id:'',on:true,name:'معلن جديد',about:'',links:[]});DIR.items=items;await saveDir(true);await refetch();drawAdvs();toast('انضاف، عبّي بياناتو واحفظ');}catch(e){toast(e.message);}};
/* ---- pay tab ---- */
function drawPay(){const p=DIR.pay;const pk=$('pk');pk.innerHTML='';(p.packages||[]).forEach(k=>{const r=document.createElement('div');r.className='lk3';r.innerHTML='<input type="text" maxlength="20"><input type="number" min="1" max="365"><input type="text" maxlength="20" class="ltr">';r.children[0].value=k.label;r.children[1].value=k.days;r.children[2].value=k.price;pk.appendChild(r);});const fc=$('fc');fc.innerHTML='';CATS.forEach(c=>{const l=document.createElement('label');l.style.cssText='display:flex;gap:8px;align-items:center;margin:5px 0';const i=document.createElement('input');i.type='checkbox';i.value=c;i.checked=(p.freeCats||[]).includes(c);l.append(i,document.createTextNode(c));fc.appendChild(l);});$('p_note').value=p.note||'';$('p_cl').value=p.contactLabel||'';$('p_cu').value=p.contactUrl||'';
 const q=$('p_qr');if(p.qr){q.src='/dimg/qr?v='+(p.qrV||1);q.style.display='block';$('p_qrDel').style.display='';}else{q.style.display='none';$('p_qrDel').style.display='none';}}
$('p_qrPick').onclick=()=>pickImg(async b=>{await saveDir();await api('/admin/api/dimg/qr',{method:'PUT',headers:{'Content-Type':b.type},body:b});await refetch();drawPay();toast('انرفع الباركود ✓');});
$('p_qrDel').onclick=async()=>{await api('/admin/api/dimg/qr/del',{method:'POST'});await refetch();drawPay();};
/* ---- orders tab ---- */
const STA={pending:['جديد — بانتظار مراجعتك','p'],await_pay:['مقبول — بانتظار دفع صاحبو','p'],pay_sent:['وصل رقم الدفع — بانتظار تأكيدك','p'],live:['منشور','g'],rejected:['مرفوض','b'],expired:['انتهت مدته','']};
async function loadOrders(){try{ORD=(await api('/admin/api/orders')).orders||[];}catch(e){ORD=[];}const n=ORD.filter(o=>o.st==='pending'||o.st==='pay_sent').length;$('ordTab').textContent='الطلبات'+(n?' ('+n+')':'');}
async function act(id,action,note){try{await api('/admin/api/order/'+id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,note})});await refetch();await loadOrders();drawOrds();drawAdvs();toast('تم ✓');}catch(e){toast(e.message);}}
function drawOrds(){const box=$('ords');box.innerHTML='';
 if(!ORD.length){const e=document.createElement('div');e.className='card small';e.textContent='ما في طلبات لسا.';box.appendChild(e);return;}
 const rank={pay_sent:0,pending:1,await_pay:2,live:3,rejected:4,expired:5};
 [...ORD].sort((a,b)=>(rank[a.st]-rank[b.st])||(b.created-a.created)).forEach(o=>{
  const c=document.createElement('div');c.className='card';const [lab,cl]=STA[o.st]||[o.st,''];
  c.innerHTML='<div class="row"><b class="tt"></b><span class="chip '+cl+'"></span></div><div class="small meta"></div><div class="small ab" style="white-space:pre-wrap;color:#10243a;font-size:14px"></div><div class="small ct"></div><div class="small rf"></div><div class="btnrow"></div>';
  c.querySelector('.tt').textContent=o.title;c.querySelector('.chip').textContent=lab;
  c.querySelector('.meta').textContent=o.cat+' — '+o.pkg.label+' — '+(o.free?'مجاني':o.pkg.price)+' — '+new Date(o.created).toLocaleString('ar');
  c.querySelector('.ab').textContent=o.about;
  c.querySelector('.ct').textContent=[o.phone?'📞 '+o.phone:'',...(o.links||[])].filter(Boolean).join('  |  ');
  const rf=c.querySelector('.rf');if(o.ref)rf.textContent='🔢 رقم عملية التحويل: '+o.ref;if(o.st==='live')rf.textContent='ينتهي: '+new Date(o.until).toLocaleDateString('ar');if(o.note)rf.textContent=(rf.textContent?rf.textContent+' — ':'')+'ملاحظة: '+o.note;
  if(o.img){const im=document.createElement('img');im.className='oi';c.insertBefore(im,c.querySelector('.small.ab'));fetch('/admin/api/oimg/'+o.id,{headers:{'X-Admin':PW}}).then(r=>r.ok?r.blob():null).then(b=>{if(b)im.src=URL.createObjectURL(b);else im.remove();}).catch(()=>im.remove());}
  const row=c.querySelector('.btnrow'),B=(t,cls,fn)=>{const b=document.createElement('button');b.textContent=t;if(cls)b.className=cls;b.onclick=fn;row.appendChild(b);};
  if(o.st==='pending'){B('✅ قبول','g',()=>act(o.id,'approve'));B('❌ رفض','r',()=>{const n=prompt('سبب الرفض (بيظهر للمستخدم):','');if(n!==null)act(o.id,'reject',n);});}
  if(o.st==='pay_sent'){B('✅ تأكيد الدفع ونشر','g',()=>act(o.id,'confirm'));B('↩ الدفع غير صحيح','o',()=>{const n=prompt('شو المشكلة؟','');if(n!==null)act(o.id,'unpay',n);});}
  if(o.st==='await_pay'){B('✅ تأكيد الدفع ونشر','g',()=>act(o.id,'confirm'));B('❌ إلغاء الطلب','r',()=>{const n=prompt('سبب الإلغاء:','');if(n!==null)act(o.id,'reject',n);});}
  B('🗑 حذف','r',()=>{if(confirm('حذف الطلب نهائياً؟'))act(o.id,'delete');});
  box.appendChild(c);});}
/* ---- save all ---- */
$('saveBtn').onclick=async()=>{try{await api('/admin/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(collectAds())});await saveDir();await refetch();await loadOrders();drawAds();drawAdvs();drawPay();drawOrds();toast('انحفظت ✓');}catch(e){toast(e.message);}};
$('reloadBtn').onclick=()=>location.reload();$('ordTab').addEventListener('click',()=>{loadOrders().then(drawOrds);});$('enterBtn').onclick=enter;
if(PW)enter();
</script></body></html>`;
