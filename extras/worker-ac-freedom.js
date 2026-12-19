// Relais "Ma clim" pour les clims appairées avec l'appli AC Freedom (cloud AUX / Broadlink)
// Cloudflare Worker gratuit. Il se connecte à TON compte AC Freedom, garde le mot de passe
// côté serveur, et donne à l'appli web 3 routes simples : /devices, /status, /command.
//
// Variables à définir dans Cloudflare (Settings > Variables and Secrets, type "Secret") :
//   AUX_EMAIL     l'e-mail de ton compte AC Freedom
//   AUX_PASSWORD  le mot de passe de ton compte AC Freedom
//   APP_KEY       un mot de passe que tu inventes, à recopier dans l'appli et le widget
//   DEVICE_HAUT   (facultatif) endpointId de la clim du haut, voir /devices
//   DEVICE_BAS    (facultatif) endpointId de la clim du bas
// Sans DEVICE_HAUT/BAS, le relais prend la clim dont le nom contient "haut" ou "bas",
// sinon la 1re et la 2e de la liste.
//
// Protocole repris des projets libres ha-aux-cloud (maeek) et homebridge-aux-cloud.
// API non officielle : AUX peut la changer.

const SERVER = 'https://app-service-deu-f0e9ebbb.smarthomecs.de'; // serveur Europe
const TS_KEY = 'kdixkdqp54545^#*';
const PW_KEY = '4969fj#k23#';
const BODY_KEY = 'xgx3d*fe3478$ukx';
const IV = new Uint8Array([-22, -86, -86, 58, -69, 88, 98, -94, 25, 24, -75, 119, 29, 22, 21, -86].map(v => (v + 256) % 256));
const LICENSE = 'PAFbJJ3WbvDxH5vvWezXN5BujETtH/iuTtIIW5CE/SeHN7oNKqnEajgljTcL0fBQQWM0XAAAAAAnBhJyhMi7zIQMsUcwR/PEwGA3uB5HLOnr+xRrci+FwHMkUtK7v4yo0ZHa+jPvb6djelPP893k7SagmffZmOkLSOsbNs8CAqsu8HuIDs2mDQAAAAA=';
const LICENSE_ID = '3c015b249dd66ef0f11f9bef59ecd737';
const COMPANY_ID = '48eb1b36cf0202ab2ef07b880ecda60d';

// Appli <-> paramètres de la clim
const MODES = ['cold', 'hot', 'wet', 'wind', 'auto']; // ac_mode 0..4
const FANS = ['auto', 'low', 'middle', 'high', 'turbo', 'mute']; // ac_mark 0..5

const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const digest = (algo, s) => crypto.subtle.digest(algo, enc.encode(s)); // MD5 est accepté par Cloudflare Workers
const b64 = s => btoa(String.fromCharCode(...enc.encode(s)));
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0)));

// AES-128-CBC avec remplissage par zéros : on remplit nous-mêmes, puis on retire
// le bloc PKCS7 que WebCrypto ajoute toujours à la fin.
async function aesZero(keyBytes, data) {
  const padded = new Uint8Array(Math.ceil(data.length / 16) * 16 || 16);
  padded.set(data);
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt']);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: IV }, key, padded));
  return out.slice(0, padded.length);
}

// Gardé en mémoire tant que le Worker reste chaud
let session = null; // { loginsession, userid }
let devices = null; // liste AC Freedom

function headers(extra = {}) {
  return {
    'Content-Type': 'application/json',
    licenseId: LICENSE_ID, lid: LICENSE_ID, language: 'en',
    appVersion: '2.2.10.456537160',
    'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 12; SM-G991B Build/SP1A.210812.016)',
    system: 'android', appPlatform: 'android',
    loginsession: session?.loginsession ?? '', userid: session?.userid ?? '',
    ...extra,
  };
}

async function post(path, body, extra) {
  const r = await fetch(`${SERVER}/${path}`, { method: 'POST', headers: headers(extra), body });
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`réponse AUX illisible (${r.status})`); }
}

async function login(env) {
  const ts = (Date.now() / 1000).toString();
  const password = hex(await digest('SHA-1', env.AUX_PASSWORD + PW_KEY));
  const json = JSON.stringify({ email: env.AUX_EMAIL, password, companyid: COMPANY_ID, lid: LICENSE_ID });
  const token = hex(await digest('MD5', json + BODY_KEY));
  const key = new Uint8Array(await digest('MD5', ts + TS_KEY));
  const body = await aesZero(key, enc.encode(json));
  const r = await post('account/login', body, { 'Content-Type': 'application/x-java-serialized-object', timestamp: ts, token });
  if (r.status !== 0) throw new Error(`connexion AC Freedom refusée : ${r.msg || r.status}`);
  session = { loginsession: r.loginsession, userid: r.userid };
}

// Appel authentifié, avec une reconnexion si la session a expiré
// (ouvrir l'appli AC Freedom sur le tel peut déconnecter le relais).
async function call(env, path, data, extra) {
  for (let i = 0; i < 2; i++) {
    if (!session) await login(env);
    const r = await post(path, JSON.stringify(data), extra);
    const err = r.status !== undefined && r.status !== 0;
    const evErr = r.event?.header?.name === 'ErrorResponse';
    if (!err && !evErr) return r;
    if (i === 0 && !evErr) { session = null; continue; }
    throw new Error(evErr ? (r.event.payload?.status === -49001 ? 'clim hors ligne' : r.event.payload?.message || 'erreur clim') : (r.msg || `erreur AUX ${r.status}`));
  }
}

async function listDevices(env) {
  if (devices) return devices;
  const fam = await call(env, 'appsync/group/member/getfamilylist', {});
  const all = [];
  for (const f of fam.data?.familyList || []) {
    const own = await call(env, 'appsync/group/dev/query?action=select', { pids: [] }, { familyid: f.familyid });
    all.push(...(own.data?.endpoints || []));
    const shared = await call(env, 'appsync/group/sharedev/querylist?querytype=shared', { endpointId: '' }, { familyid: f.familyid });
    all.push(...(shared.data?.shareFromOther || []).map(x => x.devinfo));
  }
  return (devices = all);
}

async function pick(env, unit) {
  const list = await listDevices(env);
  const id = unit === 'bas' ? env.DEVICE_BAS : env.DEVICE_HAUT;
  const d = (id && list.find(x => x.endpointId === id))
    || list.find(x => (x.friendlyName || '').toLowerCase().includes(unit))
    || list[unit === 'bas' ? 1 : 0];
  if (!d) throw new Error(`aucune clim « ${unit} » sur ce compte AC Freedom`);
  return d;
}

async function act(env, d, action, params = [], vals = []) {
  const c = JSON.parse(unb64(d.cookie));
  const cookie = b64(JSON.stringify({ device: { id: c.terminalid, key: c.aeskey, devSession: d.devSession, aeskey: c.aeskey, did: d.endpointId, pid: d.productId, mac: d.mac } }));
  const directive = {
    header: { namespace: 'DNA.KeyValueControl', name: 'KeyValueControl', interfaceVersion: '2', senderId: 'sdk', messageId: `${d.endpointId}-${Math.floor(Date.now() / 1000)}` },
    endpoint: {
      devicePairedInfo: { did: d.endpointId, pid: d.productId, mac: d.mac, devicetypeflag: d.devicetypeFlag, cookie },
      endpointId: d.endpointId, cookie: {}, devSession: d.devSession,
    },
    payload: { act: action, params, vals: action === 'set' ? vals.map(v => [{ idx: 1, val: v }]) : [], did: d.endpointId },
  };
  const r = await call(env, `device/control/v2/sdkcontrol?license=${encodeURIComponent(LICENSE)}`, { directive });
  const data = JSON.parse(r.event?.payload?.data || '{"params":[],"vals":[]}');
  return Object.fromEntries(data.params.map((p, i) => [p, data.vals[i]?.[0]?.val]));
}

const toState = p => ({
  power: p.pwr === 1,
  temp: p.temp != null ? Math.round(p.temp / 10) : undefined,
  room: p.envtemp != null ? Math.round(p.envtemp / 10) : null,
  mode: MODES[p.ac_mode] ?? 'auto',
  fan: FANS[p.ac_mark] ?? 'auto',
  swing: p.ac_vdir === 0, // 0 = balaye, 1 = fixe
  eco: p.ecomode === 1,
  sleep: p.ac_slp === 1,
  health: p.ac_health === 1,
});

function toParams(set) {
  const p = {};
  if ('power' in set) p.pwr = set.power ? 1 : 0;
  if ('temp' in set) p.temp = Math.round(Math.min(32, Math.max(16, set.temp)) * 10);
  if ('mode' in set && MODES.includes(set.mode)) p.ac_mode = MODES.indexOf(set.mode);
  if ('fan' in set && FANS.includes(set.fan)) p.ac_mark = FANS.indexOf(set.fan);
  if ('swing' in set) p.ac_vdir = set.swing ? 0 : 1;
  if ('eco' in set) p.ecomode = set.eco ? 1 : 0;
  if ('sleep' in set) p.ac_slp = set.sleep ? 1 : 0;
  if ('health' in set) p.ac_health = set.health ? 1 : 0;
  return p;
}

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-app-key', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'content-type': 'application/json' } });

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const key = req.headers.get('x-app-key') || url.searchParams.get('key');
    if (!env.APP_KEY || key !== env.APP_KEY) return json({ ok: false, error: 'clé d’appli incorrecte' }, 401);
    try {
      const body = req.method === 'POST' ? await req.json() : {};
      const unit = (body.unit || url.searchParams.get('unit')) === 'bas' ? 'bas' : 'haut';

      if (url.pathname === '/devices') {
        devices = null;
        const list = await listDevices(env);
        return json({ ok: true, devices: list.map(d => ({ name: d.friendlyName, endpointId: d.endpointId, productId: d.productId })) });
      }
      const d = await pick(env, unit);
      if (url.pathname === '/status') {
        return json({ ok: true, name: d.friendlyName, state: toState(await act(env, d, 'get')) });
      }
      if (url.pathname === '/command') {
        const p = toParams(body.set || {});
        if (!Object.keys(p).length) return json({ ok: false, error: 'rien à envoyer' }, 400);
        await act(env, d, 'set', Object.keys(p), Object.values(p));
        return json({ ok: true, sent: p });
      }
      // Pour les Raccourcis iPhone : /toggle?unit=haut&power=on&key=...
      if (url.pathname === '/toggle') {
        const on = url.searchParams.get('power') === 'on';
        await act(env, d, 'set', ['pwr'], [on ? 1 : 0]);
        return json({ ok: true, power: on });
      }
      return json({ ok: false, error: 'route inconnue' }, 404);
    } catch (e) {
      devices = null;
      return json({ ok: false, error: e.message }, 502);
    }
  },
};
