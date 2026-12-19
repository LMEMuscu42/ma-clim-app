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
// valeur de l'appli -> valeur Tuya (à ajuster d'après /spec)
const MODES = { auto: 'auto', cold: 'cold', hot: 'hot', wet: 'wet', wind: 'wind' };
const FANS = { auto: 'auto', low: 'low', middle: 'middle', high: 'high' };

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

const scale = env => Number(env.TEMP_SCALE || 1);
const back = (map, v) => Object.keys(map).find(k => map[k] === v);

function toState(list, env) {
  const v = Object.fromEntries(list.map(x => [x.code, x.value]));
  const s = {};
  for (const [k, code] of Object.entries(CODES)) if (code in v) s[k] = v[code];
  if (s.temp != null) s.temp = Math.round(s.temp / scale(env));
  if (s.room != null) s.room = Math.round(s.room / scale(env));
  if (s.mode != null) s.mode = back(MODES, s.mode) ?? 'auto';
  if (s.fan != null) s.fan = back(FANS, s.fan) ?? 'auto';
  return s;
}

function toCommands(set, env) {
  return Object.entries(set)
    .filter(([k]) => CODES[k] && k !== 'room')
    .map(([k, value]) => ({
      code: CODES[k],
      value: k === 'temp' ? value * scale(env) : k === 'mode' ? MODES[value] : k === 'fan' ? FANS[value] : value,
    }));
}

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-app-key', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'content-type': 'application/json' } });

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const key = req.headers.get('x-app-key') || url.searchParams.get('key');
    if (!env.TUYA_ID || !env.TUYA_SECRET) return json({ ok: false, error: 'TUYA_ID / TUYA_SECRET manquants dans Cloudflare' }, 500);
    if (!env.APP_KEY || key !== env.APP_KEY) return json({ ok: false, error: 'clé d’appli incorrecte' }, 401);
    try {
      let unit = url.searchParams.get('unit');
      let body = null;
      if (req.method === 'POST') { body = await req.json(); unit = body.unit || unit; }
      const id = unit === 'bas' ? env.DEVICE_BAS : env.DEVICE_HAUT;
      if (!id) return json({ ok: false, error: `pas de Device ID pour « ${unit || 'haut'} »` }, 400);

      if (url.pathname === '/status') {
        return json({ ok: true, state: toState(await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/status`), env) });
      }
      if (url.pathname === '/spec') {
        return json({ ok: true, spec: await tuya(env, 'GET', `/v1.0/iot-03/devices/${id}/specification`) });
      }
      if (url.pathname === '/command' && body) {
        const commands = toCommands(body.set || {}, env);
        if (!commands.length) return json({ ok: false, error: 'rien à envoyer' }, 400);
        await tuya(env, 'POST', `/v1.0/iot-03/devices/${id}/commands`, { commands });
        return json({ ok: true, sent: commands });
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
