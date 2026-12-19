// Relais "Ma clim" (Tuya / Smart Life) — Cloudflare Worker gratuit
// Il garde tes clés Tuya côté serveur, signe les requêtes vers le cloud Tuya
// et parle à l'appli web. L'appli n'a besoin que de l'adresse du relais + APP_KEY.
// (Si ta clim passe par AC Freedom au lieu de Smart Life, utilise worker-ac-freedom.js.)
//
// Variables à définir dans Cloudflare (Settings > Variables and Secrets, type "Secret") :
//   TUYA_ID       Access ID du projet Tuya IoT
//   TUYA_SECRET   Access Secret du projet Tuya IoT
//   TUYA_HOST     https://openapi.tuyaeu.com  (Europe centrale) ou https://openapi-weaz.tuyaeu.com (Europe de l'Ouest)
//   DEVICE_HAUT   Device ID de la clim du haut
//   DEVICE_BAS    Device ID de la clim du bas
//   APP_KEY       un mot de passe que tu inventes, à recopier dans l'appli
//   TEMP_SCALE    (facultatif) 1 par défaut ; mets 10 si la clim attend 210 pour 21°C
//
// Les "codes" Tuya ci-dessous sont les codes standard des clims Tuya.
// Si ta clim en utilise d'autres, ouvre  /spec?unit=haut&key=TON_APP_KEY
// et corrige la table CODES (et MODES/FANS si les valeurs diffèrent).

const CODES = {
  power: 'switch',
  temp: 'temp_set',
  room: 'temp_current',
  mode: 'mode',
  fan: 'fan_speed_enum',
  swing: 'switch_vertical',
  eco: 'eco',
  sleep: 'sleep',
  health: 'health',
};
// valeur de l'appli -> valeur Tuya (vérifié sur la clim Airton le 19/12 : mode heat/fan, ventilation mid)
// Sur cette Airton, Tuya a inversé froid et chaud dans son jeu d'instructions standard
// (constaté par Quentin le 19/12 : « Froid » chauffait). On compense ici.
const MODES = { auto: 'auto', cold: 'heat', hot: 'cold', wet: 'wet', wind: 'fan' };
const FANS = { auto: 'auto', low: 'low', middle: 'mid', high: 'high' };
// valeurs Tuya en plus -> bouton le plus proche dans l'appli
const FANS_BACK = { low_mid: 'low', mid_high: 'high', mute: 'low', middle: 'middle' };

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg))).toUpperCase();
}

let cached = { token: null, until: 0 };

// Appel Tuya ; si le jeton a expiré (codes 1010/1011), on en redemande un et on réessaie une fois
async function tuya(env, method, path, body) {
  try { return await tuyaOnce(env, method, path, body); }
  catch (e) {
    if (path.startsWith('/v1.0/token') || !e.expired) throw e;
    cached.token = null;
    return tuyaOnce(env, method, path, body);
  }
}

async function tuyaOnce(env, method, path, body) {
  const t = Date.now().toString();
  const nonce = crypto.randomUUID();
  const raw = body ? JSON.stringify(body) : '';
  const isToken = path.startsWith('/v1.0/token');
  const token = isToken ? '' : await getToken(env);
  const stringToSign = [method, await sha256(raw), '', path].join('\n');
  const sign = await hmac(env.TUYA_SECRET, env.TUYA_ID + token + t + nonce + stringToSign);
  const headers = { client_id: env.TUYA_ID, sign, t, nonce, sign_method: 'HMAC-SHA256', 'content-type': 'application/json' };
  if (token) headers.access_token = token;
  const r = await fetch((env.TUYA_HOST || 'https://openapi.tuyaeu.com') + path, { method, headers, body: raw || undefined });
  const j = await r.json();
  if (!j.success) {
    const err = new Error(`Tuya ${j.code}: ${j.msg}`);
    err.expired = !isToken && (j.code === 1010 || j.code === 1011 || /token/i.test(j.msg || ''));
    throw err;
  }
  return j.result;
}

async function getToken(env) {
  if (cached.token && Date.now() < cached.until) return cached.token;
  const r = await tuya(env, 'GET', '/v1.0/token?grant_type=1');
  cached = { token: r.access_token, until: Date.now() + (r.expire_time - 60) * 1000 };
  return cached.token;
}

// Ce que la clim accepte vraiment (lu une fois via /specification puis gardé en mémoire)
const specs = {};
async function getSpec(env, id) {
  if (!specs[id]) {
    const r = await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/specification`);
    const fn = {};
    for (const f of [...(r.status || []), ...(r.functions || [])]) {
      let v = {}; try { v = JSON.parse(f.values || '{}'); } catch {}
      fn[f.code] = v;
    }
    specs[id] = { fn, cmd: new Set((r.functions || []).map(f => f.code)) };
  }
  return specs[id];
}
// Facteur de température : la clim Airton envoie 210 pour 21 °C (scale 1 = un chiffre après la virgule)
function scale(env, spec) {
  const v = spec?.fn?.[CODES.temp];
  if (v && typeof v.scale === 'number') return 10 ** v.scale;
  return Number(env.TEMP_SCALE || 1);
}
const back = (map, v) => Object.keys(map).find(k => map[k] === v);

function toState(list, env, spec) {
  const v = Object.fromEntries(list.map(x => [x.code, x.value]));
  const s = {};
  for (const [k, code] of Object.entries(CODES)) if (code in v) s[k] = v[code];
  const k = scale(env, spec);
  if (s.temp != null) s.temp = Math.round(s.temp / k);
  if (s.room != null) s.room = Math.round(s.room / k);
  if (s.mode != null) s.mode = back(MODES, s.mode) ?? 'auto';
  if (s.fan != null) s.fan = back(FANS, s.fan) ?? FANS_BACK[s.fan] ?? 'auto';
  return s;
}

// Transforme les réglages de l'appli en commandes Tuya ; ce que la clim ne connaît pas est mis de côté
function toCommands(set, env, spec) {
  const commands = [], skipped = [];
  for (const [k, value] of Object.entries(set)) {
    if (!CODES[k] || k === 'room') continue;
    if (spec && !spec.cmd.has(CODES[k])) { skipped.push(k); continue; }
    const v = k === 'temp' ? Math.round(value * scale(env, spec))
      : k === 'mode' ? MODES[value] : k === 'fan' ? FANS[value] : value;
    if (v === undefined) { skipped.push(k); continue; }
    commands.push({ code: CODES[k], value: v });
  }
  return { commands, skipped };
}
const NAMES = { swing: 'le balayage', eco: 'le mode éco', sleep: 'le mode nuit', health: 'le mode santé', fan: 'cette vitesse', mode: 'ce mode', temp: 'la température', power: 'marche/arrêt' };
// Si la spécification ne se lit pas (droits Tuya), on envoie quand même
const trySpec = (env, id) => getSpec(env, id).catch(() => null);

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-app-key', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'content-type': 'application/json' } });

const WIDGET_MODES = ['auto', 'cold', 'hot', 'wet', 'wind'];
async function widgetRoute(req, url, env) {
  const id = env.DEVICE_BAS;
  if (!id) return json({ ok: false, error: 'pas de Device ID pour « bas »' }, 400);
  try {
    if (url.pathname === '/widget/status' && req.method === 'GET') {
      const spec = await trySpec(env, id);
      const s = toState(await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/status`), env, spec);
      return json({ ok: true, state: { power: !!s.power, temp: s.temp ?? null, room: s.room ?? null, mode: s.mode ?? 'auto' } });
    }
    if (url.pathname === '/widget/command' && req.method === 'POST') {
      const set = (await req.json().catch(() => ({}))).set || {};
      const safe = {};
      if (typeof set.power === 'boolean') safe.power = set.power;
      if (Number.isInteger(set.temp) && set.temp >= 16 && set.temp <= 30) safe.temp = set.temp;
      if (WIDGET_MODES.includes(set.mode)) safe.mode = set.mode;
      const { commands } = toCommands(safe, env, await trySpec(env, id));
      if (!commands.length) return json({ ok: false, error: 'rien à envoyer' }, 400);
      await tuya(env, 'POST', `/v1.0/iot-03/devices/${id}/commands`, { commands });
      return json({ ok: true });
    }
    return json({ ok: false, error: 'route inconnue' }, 404);
  } catch (e) {
    return json({ ok: false, error: e.message }, 502);
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const key = req.headers.get('x-app-key') || url.searchParams.get('key');
    if (!env.TUYA_ID || !env.TUYA_SECRET) return json({ ok: false, error: 'TUYA_ID / TUYA_SECRET manquants dans Cloudflare' }, 500);
    // Widget Claude (écran d'accueil iPhone) : il ne peut pas garder de clé, donc accès sans clé
    // mais limité à la clim du bas et à marche/arrêt, température 16-30 °C et mode.
    if (url.pathname.startsWith('/widget/')) return widgetRoute(req, url, env);
    if (!env.APP_KEY || key !== env.APP_KEY) return json({ ok: false, error: 'clé d’appli incorrecte' }, 401);
    try {
      let unit = url.searchParams.get('unit');
      let body = null;
      if (req.method === 'POST') { body = await req.json(); unit = body.unit || unit; }
      const id = unit === 'bas' ? env.DEVICE_BAS : env.DEVICE_HAUT;
      if (!id) return json({ ok: false, error: `pas de Device ID pour « ${unit || 'haut'} »` }, 400);

      if (url.pathname === '/status') {
        const spec = await trySpec(env, id);
        return json({ ok: true, state: toState(await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/status`), env, spec) });
      }
      if (url.pathname === '/spec') {
        return json({ ok: true, spec: await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/specification`) });
      }
      if (url.pathname === '/command' && body) {
        const { commands, skipped } = toCommands(body.set || {}, env, await trySpec(env, id));
        if (!commands.length) {
          const what = skipped.map(k => NAMES[k] || k).join(', ');
          return json({ ok: false, error: what ? `ta clim ne gère pas ${what}` : 'rien à envoyer' }, 400);
        }
        await tuya(env, 'POST', `/v1.0/iot-03/devices/${id}/commands`, { commands });
        return json({ ok: true, sent: commands, skipped });
      }
      // Raccourcis iPhone : /toggle?unit=haut&power=on&key=...
      if (url.pathname === '/toggle') {
        const on = url.searchParams.get('power') === 'on';
        await tuya(env, 'POST', `/v1.0/iot-03/devices/${id}/commands`, { commands: [{ code: CODES.power, value: on }] });
        return json({ ok: true, power: on });
      }
      return json({ ok: false, error: 'route inconnue' }, 404);
    } catch (e) {
      return json({ ok: false, error: e.message }, 502);
    }
  },
};
