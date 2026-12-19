// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: tv;
// Ma maison — clim + télécommande Fire TV pour iPhone (appli Scriptable, gratuite).
// Parle directement au Fire TV sur le Wi-Fi de la maison : pas de serveur, pas de compte.
// Utilise l'API locale de l'appli « Fire TV » d'Amazon (port 8080, appairage par code PIN),
// telle que documentée par les projets libres FireTVRest et uc-intg-firetv.
//
// Lancer le script : la télécommande s'ouvre.
// En widget : petit = clim ; moyen = clim + 4 touches télé.
// Depuis Raccourcis / Siri : paramètre = home, back, play, sleep, wake, netflix, youtube, prime, tivimate, clim (marche/arrêt)…

const VERSION = 8;
const BASE = "https://ma-clim-app.lmemuscu42.workers.dev/";
const UPDATE_URL = BASE + "tele/ma-tele.js";
const API_KEY = "0987654321"; // clé fixe de l'appli Fire TV (ce n'est pas un secret)
const KC = Keychain;
const get = k => (KC.contains(k) ? KC.get(k) : "");
let IP = get("firetv_ip");
let TOKEN = get("firetv_token");

const APPS = {
  prime: ["com.amazon.avod", "com.amazon.cloud9", "com.amazon.firebat"],
  netflix: ["com.netflix.ninja"],
  tivimate: ["ar.tvplayer.tv"],
  youtube: ["com.amazon.firetv.youtube"],
};

// ---------- réseau ----------
async function req(url, { method = "POST", body, headers = {}, timeout = 4 } = {}) {
  const r = new Request(url);
  r.method = method;
  r.allowInsecureRequest = true; // le Fire TV a un certificat auto-signé
  r.timeoutInterval = timeout;
  r.headers = headers;
  if (body !== undefined) r.body = typeof body === "string" ? body : JSON.stringify(body);
  const text = await r.loadString();
  return { status: r.response.statusCode, text };
}

const headers = (withToken = true) => {
  const h = { "X-Api-Key": API_KEY, "Content-Type": "application/json; charset=utf-8", "User-Agent": "okhttp/4.10.0" };
  if (withToken && TOKEN) h["X-Client-Token"] = TOKEN;
  return h;
};

// Réveille l'appli de contrôle du Fire TV (et le Fire TV lui-même s'il est en veille)
async function wake() {
  try {
    await req(`http://${IP}:8009/apps/FireTVRemote`, { headers: { "Content-Type": "text/plain; charset=utf-8", "User-Agent": "okhttp/4.10.0" }, body: "", timeout: 4 });
    return true;
  } catch (e) { return false; }
}

// Envoie une commande ; si le Fire TV ne répond pas, le réveille et réessaie une fois
async function fire(path, body, withToken = true) {
  if (!IP) return { ok: false, err: "Adresse du Fire TV manquante" };
  const go = () => req(`https://${IP}:8080${path}`, { headers: headers(withToken), body });
  let r;
  try { r = await go(); }
  catch (e) {
    await wake();
    await new Promise(ok => Timer.schedule(1800, false, ok));
    try { r = await go(); } catch (e2) { return { ok: false, err: "Fire TV injoignable (même Wi-Fi ?)" }; }
  }
  if (r.status === 401 || r.status === 403) return { ok: false, auth: true, err: "Code expiré" };
  return { ok: r.status === 200 || r.status === 500, status: r.status, text: r.text };
}

const KEY = { keyActionType: "keyDownUp" };
const nav = a => fire(`/v1/FireTV?action=${a}`, KEY);
async function media(a) {
  if (a === "play") return fire("/v1/media?action=play");
  return fire("/v1/media?action=scan", { direction: a === "back" ? "back" : "forward", keyAction: { keyActionType: "keyDownUp" } });
}
async function app(pks) {
  let r;
  for (const pk of pks) { r = await fire(`/v1/FireTV/app/${pk}`); if (r.ok) return r; }
  return r;
}
async function text(t) {
  const r = await fire("/v1/FireTV/text", { text: t });
  return r.ok ? r : fire("/v1/FireTV/keyboard", { text: t });
}

// Cherche le Fire TV sur la Livebox (192.168.1.x par défaut)
async function scan(prefix = "192.168.1") {
  const found = [];
  const probe = async i => {
    const ip = `${prefix}.${i}`;
    try {
      const r = await req(`http://${ip}:8009/apps/FireTVRemote`, { method: "GET", timeout: 3 });
      if (r.status > 0) found.push(ip);
    } catch (e) {}
  };
  for (let s = 1; s < 255; s += 64) {
    await Promise.all(Array.from({ length: Math.min(64, 255 - s) }, (_, k) => probe(s + k)));
  }
  return found.sort((a, b) => +a.split(".")[3] - +b.split(".")[3]);
}

// ---------- traitement des messages de l'interface ----------
async function handle(m) {
  const d = m.data || {};
  switch (m.type) {
    case "key": return nav(d.action);
    case "media": return media(d.action);
    case "app": return app(d.pk);
    case "text": return text(d.text);
    case "sleep": return nav("sleep");
    case "wake": { const ok = await wake(); if (ok) { await new Promise(r => Timer.schedule(1500, false, r)); await nav("home"); } return { ok }; }
    case "setIp": IP = d.ip; KC.set("firetv_ip", IP); return { ok: true };
    case "saveClim": KC.set("clim_cfg", d.cfg || ""); return { ok: true };
    case "scan": return { ok: true, found: await scan() };
    case "pinShow": {
      if (d.ip) { IP = d.ip; KC.set("firetv_ip", IP); }
      await wake();
      await new Promise(r => Timer.schedule(1200, false, r));
      return fire("/v1/FireTV/pin/display", { friendlyName: "Ma télé (iPhone)" }, false);
    }
    case "pinVerify": {
      const r = await fire("/v1/FireTV/pin/verify", { pin: d.pin }, false);
      if (r.status !== 200) return { ok: false, err: r.err || "Code refusé, redemande un code" };
      let tok = "";
      try { tok = JSON.parse(r.text).description || ""; } catch (e) {}
      if (!tok) return { ok: false, err: "Réponse inattendue du Fire TV" };
      TOKEN = tok;
      KC.set("firetv_token", TOKEN);
      return { ok: true };
    }
  }
  return { ok: false, err: "Commande inconnue" };
}

// ---------- commande rapide (widget, Raccourcis, Siri) ----------
async function quick(c) {
  c = String(c).toLowerCase().trim();
  if (c === "clim") return climToggle();
  if (APPS[c]) return app(APPS[c]);
  if (c === "play" || c === "pause") return media("play");
  if (c === "forward" || c === "rewind") return media(c === "rewind" ? "back" : "forward");
  if (c === "wake") return handle({ type: "wake" });
  return nav(c === "ok" ? "select" : c);
}

// ---------- clim (via le relais en ligne) ----------
const CLIM_UNIT = "bas";
function climCfg() { try { const c = JSON.parse(get("clim_cfg") || "{}"); return { url: (c.url || BASE).replace(/\/$/, ""), key: c.key || "" }; } catch (e) { return { url: BASE.replace(/\/$/, ""), key: "" }; } }
async function climApi(path) {
  const c = climCfg();
  if (!c.key) return { ok: false, error: "Ouvre Ma maison › Clim › roue crantée" };
  const r = new Request(`${c.url}${path}${path.includes("?") ? "&" : "?"}unit=${CLIM_UNIT}`);
  r.headers = { "x-app-key": c.key }; r.timeoutInterval = 8;
  try { return await r.loadJSON(); } catch (e) { return { ok: false, error: "Relais injoignable" }; }
}
async function climToggle() {
  const st = await climApi("/status");
  if (!st.ok) return { ok: false, err: st.error };
  const on = !st.state.power;
  const r = await climApi(`/toggle?power=${on ? "on" : "off"}`);
  return r.ok ? { ok: true, msg: on ? "Clim allumée" : "Clim éteinte" } : { ok: false, err: "Clim : " + (r.error || "erreur") };
}

// ---------- widget ----------
const MODE_FR = { auto: "Auto", cold: "Froid", hot: "Chaud", wet: "Déshum.", wind: "Ventil." };
const MODE_COL = { auto: "#2f7df6", cold: "#2f7df6", hot: "#f2762e", wet: "#1fb5a8", wind: "#7c8aa0" };
const sym = (n, alt) => (SFSymbol.named(n) || SFSymbol.named(alt) || SFSymbol.named("circle.fill")).image;

async function widget() {
  const fam = config.widgetFamily || "medium";
  const run = c => `scriptable:///run/${encodeURIComponent(Script.name())}${c ? "?cmd=" + c : ""}`;
  const st = await climApi("/status");
  const on = st.ok && st.state.power;
  const mode = st.ok ? st.state.mode || "auto" : "auto";

  const w = new ListWidget();
  w.backgroundColor = Color.dynamic(new Color("#ffffff"), new Color("#0e1114"));
  w.setPadding(12, 12, 12, 12);
  w.refreshAfterDate = new Date(Date.now() + 5 * 60e3);
  w.url = run("");
  const ink = Color.dynamic(new Color("#10161c"), new Color("#eef2f5"));
  const mute = Color.dynamic(new Color("#5b6670"), new Color("#9aa6b0"));
  const row = w.addStack(); row.spacing = 10;

  // Carte clim : fond coloré si allumée, appui = marche / arrêt
  const c = row.addStack(); c.layoutVertically(); c.cornerRadius = 18; c.setPadding(10, 12, 10, 12);
  c.backgroundColor = on ? new Color(MODE_COL[mode] || "#2f7df6") : Color.dynamic(new Color("#eef1f4"), new Color("#1c2228"));
  c.url = run("clim");
  const col = on ? Color.white() : ink;
  const h = c.addStack(); h.centerAlignContent();
  const ti = h.addText("Clim"); ti.font = Font.boldSystemFont(14); ti.textColor = col;
  h.addSpacer();
  const pi = h.addImage(sym("power.circle.fill", "power")); pi.imageSize = new Size(22, 22); pi.tintColor = on ? Color.white() : mute;
  c.addSpacer();
  const t = c.addText(st.ok && st.state.temp != null ? `${st.state.temp}°` : "–"); t.font = Font.heavyRoundedSystemFont(34); t.textColor = col;
  const sub = c.addText(st.ok ? (on ? MODE_FR[mode] || "Allumée" : "Éteinte") : (st.error || "Hors ligne"));
  sub.font = Font.semiboldSystemFont(12); sub.textColor = on ? new Color("#ffffff", 0.85) : mute; sub.lineLimit = 2;

  if (fam !== "small") {
    // Télé : 4 touches rapides
    const tv = row.addStack(); tv.layoutVertically(); tv.spacing = 8;
    const keys = [[["playpause.fill", "play", "#2f7df6"], ["house.fill", "home", null]], [["power", "sleep", null], ["n.square.fill", "netflix", "#141414"]]];
    for (const line of keys) {
      const l = tv.addStack(); l.spacing = 8;
      for (const [n, cmd, bg] of line) {
        const b = l.addStack(); b.size = new Size(62, 62); b.cornerRadius = 18; b.centerAlignContent(); b.url = run(cmd);
        b.backgroundColor = bg ? new Color(bg) : Color.dynamic(new Color("#eef1f4"), new Color("#1c2228"));
        const i = b.addImage(sym(n, "circle.fill")); i.imageSize = new Size(24, 24);
        i.tintColor = bg ? (cmd === "netflix" ? new Color("#e50914") : Color.white()) : ink;
      }
    }
  }
  const now = new Date();
  const f = w.addText(`v${VERSION} · ${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`);
  f.font = Font.systemFont(9); f.textColor = mute; f.rightAlignText();
  return w;
}

// ---------- mise à jour automatique (à chaque ouverture, prise en compte à la suivante) ----------
async function checkUpdate() {
  try {
    const code = await new Request(UPDATE_URL + "?t=" + Date.now()).loadString();
    if (!code.includes("UPDATE_URL") || code.length < 5000) return;
    const fm = module.filename.includes("Mobile Documents") ? FileManager.iCloud() : FileManager.local();
    if (fm.readString(module.filename) !== code) fm.writeString(module.filename, code); // prise en compte au prochain lancement
  } catch (e) {}
}

// ---------- démarrage ----------
const cmd = args.queryParameters.cmd || args.shortcutParameter;

if (config.runsInWidget) {
  Script.setWidget(await widget());
  Script.complete();
} else if (cmd) {
  const r = await quick(cmd);
  if (config.runsWithSiri) Speech.speak(r && r.ok ? "C'est fait" : (r && r.err) || "Ça n'a pas marché");
  else if (!(r && r.ok) || r.msg) { const al = new Alert(); al.title = r && r.ok ? r.msg : "Oups"; al.message = r && r.ok ? "Le widget se mettra à jour dans quelques minutes." : (r && r.err) || "Ça n'a pas marché"; al.addAction("OK"); await al.present(); }
  Script.setShortcutOutput(r && r.ok ? "ok" : (r && r.err) || "erreur");
  Script.complete();
} else {
  checkUpdate();
  const HTML = "<!DOCTYPE html>\n<html lang=\"fr\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no\">\n<title>Ma télé Fire TV</title>\n<meta name=\"claude:search\" content=\"Télécommande pour Fire TV sur téléphone, sur fond nuit, en grand format avec une lumière d'ambiance qui suit l'appli lancée. Pavé directionnel lumineux ou pavé tactile à glisser, retour, accueil, menu, lecture, avance et retour rapide, raccourcis Prime Video, Netflix, TiviMate et YouTube, et clavier pour écrire sur la télé. Dans l’appli, un onglet Clim donne aussi la commande de la climatisation. Mode démo dans le navigateur, vraie commande via l'appli Scriptable sur iPhone.\">\n<meta name=\"theme-color\" content=\"#070b14\">\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link href=\"https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap\" rel=\"stylesheet\">\n<style>\n@property --glow{syntax:'<color>';inherits:true;initial-value:#2f7df6}\n:root{color-scheme:dark;--bg:#070b14;--ink:#f1f5fb;--mute:#8c9ab0;--line:#ffffff14;--acc:#2f7df6;--acc2:#38d0ff;--ok:#3ddc97;--bad:#ff6b6b;--glow:#2f7df6}\n:root[data-theme=light],:root[data-theme=dark]{color-scheme:dark}\n*{box-sizing:border-box;min-width:0;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}\nhtml,body{height:100%}\nbody{margin:0;color:var(--ink);font:16px/1.5 Manrope,system-ui,-apple-system,sans-serif;overflow-x:clip;background:radial-gradient(130% 60% at 50% 0%,color-mix(in srgb,var(--glow) 26%,#070b14) 0%,#070b14 62%) fixed,#070b14;transition:--glow .8s}\nbutton{font:inherit;color:inherit;border:0;cursor:pointer;background:none;touch-action:manipulation}\nbutton:focus-visible,input:focus-visible{outline:3px solid var(--acc2);outline-offset:3px}\nsvg{display:block}\n#app{max-width:440px;margin:0 auto;padding:calc(8px + env(safe-area-inset-top)) 20px calc(28px + env(safe-area-inset-bottom))}\n\nheader{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0 4px}\nh1{font-size:34px;line-height:1.05;margin:0;font-weight:800;letter-spacing:-.8px}\n#st{display:inline-flex;align-items:center;gap:8px;margin-top:6px;padding:4px 12px 4px 10px;border-radius:20px;background:#ffffff0d;border:1px solid var(--line);font-size:13px;color:#c7d2e2;font-weight:600}\n#st i{width:8px;height:8px;border-radius:4px;background:var(--mute)}\n#st.ok i{background:var(--ok);box-shadow:0 0 0 3px #3ddc9733}#st.bad i{background:var(--bad);box-shadow:0 0 0 3px #ff6b6b33}#st.demo i{background:#f5b94a;box-shadow:0 0 0 3px #f5b94a33}\n.round{width:48px;height:48px;border-radius:24px;background:linear-gradient(180deg,#1d2739,#121a29);border:1px solid var(--line);display:grid;place-items:center;flex:none;color:#cdd7e6}\n\n/* La télé */\n#tv{display:none}\n#halo{position:absolute;inset:-14% -10% -4%;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--glow) 55%,transparent),transparent);opacity:.75;pointer-events:none;transition:opacity .6s}\n#tv.off #halo{opacity:0}\n#frame{position:relative;aspect-ratio:16/9;border-radius:10px;padding:1.4%;background:linear-gradient(180deg,#30384a,#151a24 40%,#0b0e15);box-shadow:0 1px 0 #ffffff26 inset,0 30px 50px -24px #000}\n#scr{position:relative;width:100%;height:100%;border-radius:4px;overflow:hidden;background:#020306;container-type:inline-size}\n#gloss{position:absolute;inset:0;background:linear-gradient(115deg,#ffffff12 0%,#ffffff05 38%,transparent 38.2%);pointer-events:none;z-index:5}\n#stand{display:flex;justify-content:center}\n#stand:before{content:\"\";width:30%;height:10px;margin-top:-1px;border-radius:0 0 6px 6px;background:linear-gradient(#202737,#0c1018)}\n#ui{position:absolute;inset:0;padding:3.6cqw 4.6cqw;transform-origin:center;transition:transform .45s cubic-bezier(.5,0,.3,1),opacity .45s;background:#0a0f1a}\n#tv.off #ui,#tv.off #splash{transform:scaleY(.005) scaleX(.6);opacity:0}\n#nav{display:flex;gap:4cqw;align-items:center;font-size:3.1cqw;font-weight:700;color:#ffffff99}\n#nav b{color:#fff}#nav span:last-child{margin-left:auto;font-weight:600}\n#hero{position:relative;height:17cqw;margin:2.4cqw 0 2.8cqw;border-radius:2cqw;overflow:hidden;background:linear-gradient(160deg,#ff9a5a,#3b1f6e)}\n#hero:before{content:\"\";position:absolute;width:13cqw;height:13cqw;right:10cqw;top:1.6cqw;border-radius:50%;background:radial-gradient(#fff3d6,#ffd08a88 60%,transparent 62%)}\n#hero:after{content:\"\";position:absolute;inset:0;background:linear-gradient(172deg,transparent 62%,#0007 62.3%),linear-gradient(transparent 50%,#000a)}\n#hero p{position:absolute;left:3cqw;bottom:2.4cqw;margin:0;z-index:1;font-size:4.2cqw;font-weight:800;line-height:1;color:#fff}\n#hero p small{display:block;font-size:2.6cqw;font-weight:600;opacity:.8;margin-top:1cqw}\n.row{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:2.2cqw;margin-bottom:2.4cqw}\n.t{aspect-ratio:16/9;border-radius:1.4cqw;transition:transform .18s,box-shadow .18s;position:relative}\n.t.f{transform:scale(1.14);z-index:2;box-shadow:0 0 0 .6cqw #fff,0 2cqw 4cqw #000c}\n#splash{position:absolute;inset:0;display:grid;place-items:center;font-size:7cqw;opacity:0;transition:opacity .35s,transform .45s;pointer-events:none;z-index:3}\n#splash.v{opacity:1}\n#splash span{transform:scale(.8);transition:transform .7s cubic-bezier(.2,.8,.2,1)}\n#splash.v span{transform:scale(1.25)}\n#toast{position:absolute;left:50%;bottom:6%;z-index:4;transform:translate(-50%,6px);background:#000c;border:1px solid #ffffff26;padding:.6cqw 2.6cqw;border-radius:20px;font-size:max(12px,3cqw);font-weight:700;white-space:nowrap;opacity:0;transition:.25s}\n#toast.v{opacity:1;transform:translate(-50%,0)}\n\n/* La télécommande */\n#remote{margin-top:18px;padding:20px 18px 22px;border-radius:34px;background:linear-gradient(180deg,#121a29,#0b111c);border:1px solid var(--line);box-shadow:0 1px 0 #ffffff12 inset,0 30px 60px -30px #000}\n#top{display:flex;align-items:center;justify-content:space-between;gap:10px}\n.cap{width:52px;height:52px;border-radius:26px;display:grid;place-items:center;flex:none;background:linear-gradient(180deg,#1f293c,#151d2c);border:1px solid var(--line);box-shadow:0 6px 14px -8px #000;transition:transform .1s}\n.cap:active{transform:scale(.93)}\n#pw{color:#ff7d7d}#pw.on{color:var(--ok)}\n#modes{display:flex;background:#0a0f19;border:1px solid var(--line);border-radius:24px;padding:4px}\n#modes button{min-height:40px;padding:0 15px;border-radius:20px;font-size:14px;font-weight:700;color:var(--mute);transition:background .2s,color .2s}\n#modes button[aria-pressed=true]{background:linear-gradient(180deg,#3489ff,#2468d6);color:#fff;box-shadow:0 6px 16px -6px #2f7df6}\n\n#pad{position:relative;width:min(80vw,320px);aspect-ratio:1;margin:26px auto 28px;border-radius:50%;background:radial-gradient(circle at 50% 22%,#263350,#141c2c 62%,#0e1522);box-shadow:0 26px 40px -22px #000,0 0 0 1px #ffffff14 inset,0 -8px 18px #0008 inset;touch-action:none}\n#ring{position:absolute;inset:0;border-radius:50%;opacity:0;transition:opacity .25s;-webkit-mask:radial-gradient(closest-side,transparent 86%,#000 87%,#000 99%,transparent);mask:radial-gradient(closest-side,transparent 86%,#000 87%,#000 99%,transparent)}\n#ring.v{opacity:1;transition:opacity .05s}\n#pad .d{position:absolute;display:grid;place-items:center;color:#9fb0c8;width:30%;height:30%;transition:color .15s}\n#pad .d svg{transition:transform .12s}\n#pad .d.p{color:var(--acc2)}#pad .d.p svg{transform:scale(.82)}\n#u{top:0;left:35%}#dn{bottom:0;left:35%}#l{left:0;top:35%}#r{right:0;top:35%}\n#ok{position:absolute;inset:30%;border-radius:50%;background:radial-gradient(circle at 50% 28%,#34446a,#1b2640 70%);box-shadow:0 10px 20px -8px #000,0 0 0 1px #ffffff1f inset,0 1px 0 #ffffff30 inset;font-weight:800;font-size:22px;letter-spacing:1px;color:#e6edf7;transition:transform .1s,box-shadow .15s}\n#ok.p{transform:scale(.94);background:radial-gradient(circle at 50% 28%,#59b8ff,#2f7df6 70%);color:#fff;box-shadow:0 0 30px -4px #38d0ff}\n#pad.touch .d,#pad.touch #ok{opacity:0;pointer-events:none}\n#hint{position:absolute;inset:0;display:none;place-items:center;text-align:center;color:var(--mute);font-size:14px;font-weight:600;padding:24%}\n#pad.touch #hint{display:grid}\n#dot{position:absolute;width:70px;height:70px;margin:-35px;border-radius:50%;background:radial-gradient(#38d0ffaa,#38d0ff00 70%);opacity:0;pointer-events:none}\n\n.keys{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-bottom:14px}\n.keys button{height:64px;border-radius:32px;display:grid;place-items:center;color:#d5deeb;background:linear-gradient(180deg,#1d2638,#141c2b);border:1px solid var(--line);box-shadow:0 8px 16px -12px #000;transition:transform .1s,color .15s}\n.keys button:active{transform:scale(.95);color:var(--acc2)}\n.keys button.play{background:linear-gradient(180deg,#3489ff,#2468d6);color:#fff;border-color:#ffffff2a;box-shadow:0 10px 24px -10px #2f7df6}\n.keys button.play:active{color:#fff}\n\nh2{font-size:14px;color:var(--mute);font-weight:700;margin:24px 2px 12px}\n#apps{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}\n#apps button{position:relative;height:66px;border-radius:18px;font-size:19px;overflow:hidden;box-shadow:0 12px 22px -14px #000;transition:transform .1s}\n#apps button:after{content:\"\";position:absolute;inset:0;background:linear-gradient(180deg,#ffffff24,transparent 50%);pointer-events:none}\n#apps button:active{transform:scale(.96)}\n.pv{display:block;font-weight:800;letter-spacing:-.3px;line-height:1}.pv i{display:block;width:44%;height:6px;margin:1px auto 0;border-bottom:2.5px solid #7fd0ff;border-radius:0 0 50% 50%}\n.nf{display:block;font-weight:800;letter-spacing:1px;transform:scaleY(1.2)}\n.tm{display:flex;align-items:center;justify-content:center;gap:8px;font-weight:800;letter-spacing:-.3px}.tm svg{color:#7aa2ff}\n.yt{display:flex;align-items:center;justify-content:center;gap:6px;font-weight:800;letter-spacing:-.8px}\n\n/* Feuilles */\ndialog{width:min(100%,440px);max-width:100%;margin:auto auto 0;border:1px solid var(--line);border-bottom:0;border-radius:28px 28px 0 0;background:#0f1726;color:var(--ink);padding:10px 20px calc(24px + env(safe-area-inset-bottom));box-shadow:0 -20px 60px #0009}\ndialog::backdrop{background:#02040acc}\n.grab{width:40px;height:5px;border-radius:3px;background:#ffffff26;margin:0 auto 14px}\ndialog h3{margin:0;font-size:26px;line-height:1.1;font-weight:800;letter-spacing:-.4px}\ndialog p{margin:6px 0 4px;color:var(--mute);font-size:15px}\n.step{display:flex;gap:12px;margin-top:18px}\n.step>b{flex:none;width:28px;height:28px;border-radius:14px;display:grid;place-items:center;background:#2f7df622;color:#7fb2ff;font-size:14px}\n.step>div{flex:1}\n.step h4{margin:2px 0 8px;font-size:16px}\ninput{-webkit-user-select:text;user-select:text;width:100%;height:52px;border-radius:16px;border:1px solid #ffffff1f;background:#070b14;color:var(--ink);font:600 17px Manrope,system-ui,sans-serif;padding:0 16px}\n#pin{letter-spacing:18px;text-align:center;font-size:28px;font-weight:800;padding-left:34px}\n.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}\n.b{flex:1 1 130px;min-height:48px;border-radius:16px;background:#1c263a;border:1px solid var(--line);font-weight:700;padding:0 14px}\n.b.main{background:linear-gradient(180deg,#3489ff,#2468d6);border-color:#ffffff2a;color:#fff}\n#found{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}\n#found:empty{display:none}\n#found button{min-height:40px;padding:0 14px;border-radius:20px;background:#2f7df622;color:#a9cbff;font-weight:700}\n#msg{min-height:22px;font-size:14px;font-weight:700;margin-top:14px}\n#msg.ok{color:var(--ok)}#msg.bad{color:var(--bad)}\n.pair{display:block;width:100%;min-height:52px;margin-top:14px;border-radius:16px;background:linear-gradient(180deg,#3489ff,#2468d6);color:#fff;font-weight:800;font-size:17px}\n.pair[hidden],#err[hidden]{display:none}\n#err{margin-top:12px;padding:10px 14px;border-radius:14px;background:#ff6b6b22;color:#ffb3b3;font-size:13px;-webkit-user-select:text;user-select:text}\nsmall{display:block;color:var(--mute);font-size:13px;margin-top:12px;line-height:1.45}\n/* Onglets Clim / Télé (dans l'appli) */\n#tabs{display:none;position:fixed;left:0;right:0;bottom:0;z-index:20;padding:8px 20px calc(8px + env(safe-area-inset-bottom));background:#0b111cf0;border-top:1px solid var(--line);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}\nbody.tabs #tabs{display:block}\nbody.tabs #app{padding-bottom:calc(100px + env(safe-area-inset-bottom))}\n#tabs div{display:flex;max-width:360px;margin:0 auto;padding:4px;border-radius:26px;background:#ffffff0f}\n#tabs button{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;min-height:46px;border-radius:22px;font-weight:700;font-size:15px;color:var(--mute)}\n#tabs button[aria-selected=true]{background:linear-gradient(180deg,#3489ff,#2468d6);color:#fff;box-shadow:0 6px 16px -6px #2f7df6}\nbody.clim{color-scheme:light dark;background:light-dark(#fff,#0e1114)}\nbody.clim #tabs{background:light-dark(#fffffff0,#0e1114f0);border-top-color:light-dark(#dfe4e9,#262d34)}\nbody.clim #tabs div{background:light-dark(#eef1f4,#1c2228)}\nbody.clim #tabs button{color:light-dark(#5b6670,#9aa6b0)}\nbody.clim #tabs button[aria-selected=true]{color:#fff}\n#climf{display:none;position:fixed;left:0;right:0;top:0;width:100%;height:calc(100% - 70px - env(safe-area-inset-bottom));border:0;z-index:10;background:transparent}\nbody.clim #climf{display:block}\nbody.clim #app{display:none}\n/* Dans Scriptable, la croix et le bouton partager flottent en haut : on laisse la place */\nbody.native #app{padding-top:max(108px,calc(env(safe-area-inset-top) + 52px))}\nbody.native #climf{top:max(100px,calc(env(safe-area-inset-top) + 44px));height:calc(100% - max(100px,calc(env(safe-area-inset-top) + 44px)) - 70px - env(safe-area-inset-bottom))}\n@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}\n</style>\n</head>\n<body>\n<div id=\"app\">\n  <header>\n    <div>\n      <h1>Ma télé</h1>\n      <div id=\"st\" class=\"demo\"><i></i><span>Démo</span></div>\n    </div>\n    <button class=\"round\" id=\"gear\" aria-label=\"Réglages\">\n      <svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z\"/></svg>\n    </button>\n  </header>\n\n  <button id=\"pairBtn\" class=\"pair\" hidden>Relier le Fire TV</button>\n  <div id=\"err\" hidden></div>\n  <div id=\"tv\" aria-hidden=\"true\">\n    <div id=\"halo\"></div>\n    <div id=\"frame\"><div id=\"scr\">\n      <div id=\"ui\">\n        <div id=\"nav\"><b>Accueil</b><span>Films</span><span>Séries</span><span>Applis</span><span id=\"clock\"></span></div>\n        <div id=\"hero\"><p><span id=\"heroT\">À la une</span><small>Sélection du soir</small></p></div>\n        <div class=\"row\" id=\"r0\"></div><div class=\"row\" id=\"r1\"></div>\n      </div>\n      <div id=\"splash\"><span></span></div>\n      <div id=\"toast\"></div>\n      <div id=\"gloss\"></div>\n    </div></div>\n    <div id=\"stand\"></div>\n  </div>\n\n  <section id=\"remote\">\n    <div id=\"top\">\n      <button class=\"cap on\" id=\"pw\" aria-label=\"Allumer ou mettre en veille\">\n        <svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.6\" stroke-linecap=\"round\"><path d=\"M12 3v8\"/><path d=\"M6.3 6.6a8 8 0 1 0 11.4 0\"/></svg>\n      </button>\n      <div id=\"modes\" role=\"group\" aria-label=\"Mode du pavé\">\n        <button id=\"mArrows\" aria-pressed=\"true\">Flèches</button>\n        <button id=\"mTouch\" aria-pressed=\"false\">Glisser</button>\n      </div>\n      <button class=\"cap\" id=\"kbd\" aria-label=\"Écrire sur la télé\">\n        <svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\"><rect x=\"2\" y=\"6\" width=\"20\" height=\"13\" rx=\"3\"/><path d=\"M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 15h10\"/></svg>\n      </button>\n    </div>\n\n    <div id=\"pad\">\n      <div id=\"ring\"></div>\n      <button class=\"d\" id=\"u\" data-k=\"dpad_up\" aria-label=\"Haut\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M12 7l6 8H6z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"/></svg></button>\n      <button class=\"d\" id=\"r\" data-k=\"dpad_right\" aria-label=\"Droite\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M17 12l-8 6V6z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"/></svg></button>\n      <button class=\"d\" id=\"dn\" data-k=\"dpad_down\" aria-label=\"Bas\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M12 17l-6-8h12z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"/></svg></button>\n      <button class=\"d\" id=\"l\" data-k=\"dpad_left\" aria-label=\"Gauche\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M7 12l8-6v12z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"/></svg></button>\n      <button id=\"ok\" data-k=\"select\">OK</button>\n      <div id=\"hint\">Glisse pour bouger, touche pour valider</div>\n      <div id=\"dot\"></div>\n    </div>\n\n    <div class=\"keys\">\n      <button data-k=\"back\" aria-label=\"Retour\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9 14L4 9l5-5\"/><path d=\"M4 9h10a6 6 0 0 1 0 12h-3\"/></svg></button>\n      <button data-k=\"home\" aria-label=\"Accueil\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linejoin=\"round\"><path d=\"M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z\"/></svg></button>\n      <button data-k=\"menu\" aria-label=\"Menu\"><svg width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></svg></button>\n      <button data-m=\"back\" aria-label=\"Retour rapide\"><svg width=\"26\" height=\"26\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M11 6v12L3 12zM20 6v12l-8-6z\"/></svg></button>\n      <button data-m=\"play\" class=\"play\" aria-label=\"Lecture ou pause\"><svg width=\"28\" height=\"28\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M3 5v14l9-7z\"/><rect x=\"14\" y=\"5\" width=\"3\" height=\"14\" rx=\"1\"/><rect x=\"19\" y=\"5\" width=\"3\" height=\"14\" rx=\"1\"/></svg></button>\n      <button data-m=\"forward\" aria-label=\"Avance rapide\"><svg width=\"26\" height=\"26\" viewBox=\"0 0 24 24\" fill=\"currentColor\"><path d=\"M13 6v12l8-6zM4 6v12l8-6z\"/></svg></button>\n    </div>\n\n    <h2>Applis</h2>\n    <div id=\"apps\"></div>\n  </section>\n</div>\n\n<dialog id=\"setup\">\n  <div class=\"grab\"></div>\n  <h3>Relier le Fire TV</h3>\n  <p>L'iPhone et le Fire TV doivent être sur le Wi-Fi de la Livebox. Rien ne sort de chez toi.</p>\n  <div class=\"step\"><b>1</b><div>\n    <h4>Trouver le Fire TV</h4>\n    <input id=\"ip\" inputmode=\"decimal\" placeholder=\"192.168.1.23\" autocomplete=\"off\" aria-label=\"Adresse du Fire TV\">\n    <div class=\"btns\"><button class=\"b\" id=\"scan\">Chercher</button><button class=\"b\" id=\"saveIp\">Enregistrer</button></div>\n    <div id=\"found\"></div>\n  </div></div>\n  <div class=\"step\"><b>2</b><div>\n    <h4>Taper le code de la télé</h4>\n    <button class=\"b main\" id=\"showPin\" style=\"width:100%\">Afficher le code sur la télé</button>\n    <input id=\"pin\" inputmode=\"numeric\" maxlength=\"4\" placeholder=\"····\" autocomplete=\"one-time-code\" aria-label=\"Code à 4 chiffres\" style=\"margin-top:10px\">\n    <div class=\"btns\"><button class=\"b main\" id=\"verify\">Valider le code</button><button class=\"b\" id=\"close1\">Fermer</button></div>\n  </div></div>\n  <div id=\"msg\" role=\"status\"></div>\n  <small><b id=\"ver\"></b> L'adresse est aussi dans le Fire TV : Paramètres, Mon Fire TV, À propos, Réseau. Le volume reste sur la vraie télécommande, le Fire TV ne le partage pas sur le réseau.</small>\n</dialog>\n\n<dialog id=\"type\">\n  <div class=\"grab\"></div>\n  <h3>Écrire sur la télé</h3>\n  <p>Ouvre d'abord une barre de recherche sur la télé, puis tape ici.</p>\n  <input id=\"txt\" placeholder=\"Nom d'un film, d'une série…\" autocomplete=\"off\" enterkeyhint=\"send\" style=\"margin-top:14px\">\n  <div class=\"btns\"><button class=\"b main\" id=\"sendTxt\">Envoyer</button><button class=\"b\" id=\"close2\">Fermer</button></div>\n</dialog>\n\n<nav id=\"tabs\"><div role=\"tablist\" aria-label=\"Appareil\">\n  <button role=\"tab\" id=\"tClim\" aria-selected=\"false\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.2\" stroke-linecap=\"round\"><rect x=\"2\" y=\"4\" width=\"20\" height=\"9\" rx=\"3\"/><path d=\"M6 17c0 2 1 3 1 3M12 17v3M18 17c0 2-1 3-1 3\"/></svg>Clim</button>\n  <button role=\"tab\" id=\"tTv\" aria-selected=\"true\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.2\" stroke-linecap=\"round\"><rect x=\"2\" y=\"4\" width=\"20\" height=\"13\" rx=\"2.5\"/><path d=\"M8 21h8\"/></svg>Télé</button>\n</div></nav>\n\n<script>\nwindow.onerror = (m, src, l) => { const e = document.getElementById('err'); if (e) { e.hidden = false; e.textContent = 'Erreur : ' + m + ' (ligne ' + l + ')'; } };\n{\nconst $ = id => document.getElementById(id);\nconst YT = '<svg width=\"28\" height=\"20\" viewBox=\"0 0 28 20\"><rect width=\"28\" height=\"20\" rx=\"6\" fill=\"#ff0033\"/><path d=\"M11 5.5l7.5 4.5-7.5 4.5z\" fill=\"#fff\"/></svg>';\nconst APPS = [\n  {n:'Prime Video', h:'<span class=\"pv\">prime video<i></i></span>', bg:'linear-gradient(180deg,#1f8bff,#0f5fd6)', c:'#1a73e8', fg:'#fff', pk:['com.amazon.avod','com.amazon.cloud9','com.amazon.firebat']},\n  {n:'Netflix', h:'<span class=\"nf\">NETFLIX</span>', bg:'#141414', c:'#e50914', fg:'#e50914', pk:['com.netflix.ninja']},\n  {n:'TiviMate', h:'<span class=\"tm\"><svg width=\"22\" height=\"18\" viewBox=\"0 0 22 18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.2\" stroke-linecap=\"round\"><rect x=\"1.5\" y=\"4\" width=\"19\" height=\"12.5\" rx=\"3\"/><path d=\"M7 1l4 3 4-3\"/></svg>TiviMate</span>', bg:'linear-gradient(160deg,#2b3550,#141a2b)', c:'#4c7dff', fg:'#fff', pk:['ar.tvplayer.tv']},\n  {n:'YouTube', h:'<span class=\"yt\">'+YT+'YouTube</span>', bg:'#fff', c:'#ff0033', fg:'#111', pk:['com.amazon.firetv.youtube']}\n];\nconst LABEL = {dpad_up:'Haut',dpad_down:'Bas',dpad_left:'Gauche',dpad_right:'Droite',select:'OK',home:'Accueil',back:'Retour',menu:'Menu',play:'Lecture / pause',forward:'Avance rapide',rew:'Retour rapide',wake:'Réveil'};\n$('apps').innerHTML = APPS.map((a,i)=>`<button data-a=\"${i}\" aria-label=\"${a.n}\" style=\"background:${a.bg};color:${a.fg}\">${a.h}</button>`).join('');\n\n/* Affiches de démo */\nconst POST = [\n  ['#ff7a59','#7b2ff7','Nuit d\\'été'],['#00c9a7','#1e3a8a','Océan'],['#f9d423','#ff4e50','Désert'],['#43cea2','#185a9d','Montagnes'],['#ee9ca7','#5b247a','Aurore'],\n  ['#2f7df6','#0b1a3a','Polar'],['#f857a6','#ff5858','Comédie'],['#56ab2f','#1d3b1d','Forêt'],['#ffb347','#8e3b0a','Western'],['#8e9eab','#2c3e50','Brume']\n];\nconst tileBg = ([a,b]) => `radial-gradient(circle at 72% 32%,#fff7 0 11%,transparent 12%),linear-gradient(168deg,transparent 60%,#0005 60.5%),linear-gradient(160deg,${a},${b})`;\n$('r0').innerHTML = POST.slice(0,5).map(p=>`<span class=\"t\" style=\"background:${tileBg(p)}\"></span>`).join('');\n$('r1').innerHTML = POST.slice(5).map(p=>`<span class=\"t\" style=\"background:${tileBg(p)}\"></span>`).join('');\nconst tick = () => { const d = new Date(); $('clock').textContent = d.getHours()+':'+String(d.getMinutes()).padStart(2,'0'); };\ntick(); setInterval(tick, 30000);\n\n/* ---------- pont avec Scriptable (vraie commande) ou démo ---------- */\nlet native = false, state = {ip:'', paired:false};\nconst br = {q:[], wait:null, pend:{}, id:0};\nconst flush = () => { if (br.wait && br.q.length) { const w = br.wait; br.wait = null; w(JSON.stringify(br.q.splice(0))); } };\nwindow.__wait = (cb, replies) => {\n  (replies||[]).forEach(r => { const p = br.pend[r.id]; if (p) { delete br.pend[r.id]; p(r); } });\n  br.wait = cb; flush();\n  setTimeout(() => { if (br.wait === cb) { br.wait = null; cb('[]'); } }, 300);\n};\nconst call = (type, data={}) => new Promise(res => {\n  if (!native) return res({ok:true, demo:true});\n  const id = ++br.id; br.pend[id] = res; br.q.push({id,type,data}); flush();\n});\n\nfunction status(txt, cls) {\n  const st = $('st');\n  if (!txt) {\n    if (!native) { txt = 'Démo, rien n\\'est envoyé'; cls = 'demo'; }\n    else if (!state.paired) { txt = 'Pas encore relié'; cls = 'bad'; }\n    else { txt = 'Fire TV relié'; cls = 'ok'; }\n  }\n  st.className = cls; st.lastChild.textContent = txt;\n  $('pairBtn').hidden = !(native && !state.paired);\n}\nstatus();\n\n/* ---------- la télé dessinée ---------- */\nlet focus = 0, tvOn = true, tt, rt;\nconst glow = c => document.documentElement.style.setProperty('--glow', c);\nfunction show() {\n  document.querySelectorAll('.t').forEach((s,i)=>s.classList.toggle('f', i===focus));\n  const p = POST[focus]; $('hero').style.background = `linear-gradient(160deg,${p[0]},${p[1]})`;\n  $('heroT').textContent = p[2]; glow('#2f7df6');\n}\nshow();\nfunction toast(t) { const e = $('toast'); e.textContent = t; e.classList.add('v'); clearTimeout(tt); tt = setTimeout(()=>e.classList.remove('v'), 900); }\nfunction splash(a) {\n  const s = $('splash');\n  if (a) { s.firstChild.innerHTML = a.h; s.style.background = a.bg; s.style.color = a.fg; glow(a.c); }\n  else show();\n  s.classList.toggle('v', !!a);\n}\nconst ANG = {dpad_up:0,dpad_right:90,dpad_down:180,dpad_left:270};\nfunction ring(k) {\n  const r = $('ring'); r.style.background = `conic-gradient(from ${ANG[k]-35}deg,transparent 0deg,#38d0ff 35deg,transparent 70deg)`;\n  r.classList.add('v'); clearTimeout(rt); rt = setTimeout(()=>r.classList.remove('v'), 220);\n}\nfunction mirror(k) {\n  if (k in ANG) ring(k);\n  if (!tvOn) return;\n  if (k==='dpad_right' && focus%5<4) focus++;\n  if (k==='dpad_left' && focus%5>0) focus--;\n  if (k==='dpad_down' && focus<5) focus+=5;\n  if (k==='dpad_up' && focus>=5) focus-=5;\n  if (k==='home' || k==='back') splash(null); else if (k in ANG) show();\n  if (LABEL[k]) toast(LABEL[k]);\n}\n\n/* ---------- envoi ---------- */\nasync function send(type, data, k) {\n  mirror(k);\n  const r = await call(type, data);\n  if (!r.ok) {\n    status(r.auth ? 'Code expiré, relie à nouveau' : (r.err || 'Fire TV injoignable'), 'bad');\n    if (r.auth) { state.paired = false; openSetup(); }\n  } else if (native) status();\n  return r;\n}\nconst key = k => send('key', {action:k}, k);\nconst media = m => send('media', {action:m}, m==='back'?'rew':m);\n\ndocument.querySelectorAll('.keys [data-k]').forEach(b => b.addEventListener('click', () => key(b.dataset.k)));\ndocument.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => media(b.dataset.m)));\n$('apps').addEventListener('click', e => {\n  const b = e.target.closest('button'); if (!b) return;\n  const a = APPS[b.dataset.a];\n  if (!tvOn) $('pw').click();\n  splash(a); toast(a.n);\n  send('app', {pk:a.pk}, '');\n});\n\n/* pavé : appui maintenu = répétition */\nconst pad = $('pad');\npad.querySelectorAll('[data-k]').forEach(b => {\n  let t1, t2;\n  const stop = () => { clearTimeout(t1); clearInterval(t2); b.classList.remove('p'); };\n  b.addEventListener('pointerdown', e => {\n    if (pad.classList.contains('touch')) return;\n    e.preventDefault(); b.classList.add('p'); key(b.dataset.k);\n    if (b.dataset.k !== 'select') t1 = setTimeout(() => t2 = setInterval(() => key(b.dataset.k), 160), 420);\n  });\n  ['pointerup','pointerleave','pointercancel'].forEach(ev => b.addEventListener(ev, stop));\n  b.addEventListener('keydown', e => { if (e.key==='Enter'||e.key===' ') { e.preventDefault(); key(b.dataset.k); } });\n});\n\n/* mode glisser */\nlet sx, sy, moved;\nconst dot = $('dot');\nconst place = e => { const r = pad.getBoundingClientRect(); dot.style.left = (e.clientX-r.left)+'px'; dot.style.top = (e.clientY-r.top)+'px'; };\npad.addEventListener('pointerdown', e => {\n  if (!pad.classList.contains('touch')) return;\n  pad.setPointerCapture(e.pointerId); sx = e.clientX; sy = e.clientY; moved = false; place(e); dot.style.opacity = 1;\n});\npad.addEventListener('pointermove', e => {\n  if (!pad.classList.contains('touch') || sx == null) return;\n  place(e);\n  const dx = e.clientX - sx, dy = e.clientY - sy;\n  if (Math.hypot(dx,dy) > 34) {\n    moved = true;\n    key(Math.abs(dx) > Math.abs(dy) ? (dx>0?'dpad_right':'dpad_left') : (dy>0?'dpad_down':'dpad_up'));\n    sx = e.clientX; sy = e.clientY;\n  }\n});\npad.addEventListener('pointerup', () => {\n  if (!pad.classList.contains('touch') || sx == null) return;\n  if (!moved) key('select');\n  sx = null; dot.style.opacity = 0;\n});\nconst mode = t => { pad.classList.toggle('touch', t); $('mTouch').setAttribute('aria-pressed', t); $('mArrows').setAttribute('aria-pressed', !t); try{localStorage.tvMode = t?'t':'a'}catch(e){} };\n$('mArrows').onclick = () => mode(false);\n$('mTouch').onclick = () => mode(true);\ntry { if (localStorage.tvMode === 't') mode(true); } catch(e) {}\n\n/* marche / veille */\n$('pw').onclick = async () => {\n  tvOn = !tvOn;\n  $('pw').classList.toggle('on', tvOn); $('tv').classList.toggle('off', !tvOn);\n  if (!tvOn) { $('splash').classList.remove('v'); glow('#1a2233'); } else show();\n  await send(tvOn ? 'wake' : 'sleep', {}, tvOn ? 'wake' : '');\n};\n\n/* écrire */\n$('kbd').onclick = () => { $('type').showModal(); $('txt').focus(); };\nconst sendText = async () => { const t = $('txt').value.trim(); if (!t) return; await send('text', {text:t}, ''); toast('« ' + t + ' »'); $('txt').value=''; $('type').close(); };\n$('sendTxt').onclick = sendText;\n$('txt').addEventListener('keydown', e => { if (e.key==='Enter') sendText(); });\n$('close2').onclick = () => $('type').close();\n\n/* réglages et appairage */\nconst msg = (t, c='') => { $('msg').textContent = t; $('msg').className = c; };\nfunction openSetup() { $('ip').value = state.ip || ''; msg(native ? '' : 'Démo : dans l\\'appli Scriptable, ces boutons parlent vraiment au Fire TV.'); if (!$('setup').open) $('setup').showModal(); }\n$('gear').onclick = openSetup;\n$('pairBtn').onclick = openSetup;\n$('close1').onclick = () => $('setup').close();\ndocument.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));\n$('saveIp').onclick = async () => { state.ip = $('ip').value.trim(); await call('setIp', {ip:state.ip}); msg('Adresse enregistrée', 'ok'); status(); };\n$('scan').onclick = async () => {\n  msg('Je cherche sur la Livebox… (10 s environ)');\n  const r = await call('scan', {});\n  const list = r.found || (r.demo ? ['192.168.1.23'] : []);\n  $('found').innerHTML = '';\n  list.forEach(ip => { const b = document.createElement('button'); b.textContent = ip; b.onclick = () => { $('ip').value = ip; $('saveIp').click(); }; $('found').append(b); });\n  msg(list.length ? 'Touche l\\'adresse trouvée' : 'Rien trouvé : allume le Fire TV, ou tape l\\'adresse', list.length ? 'ok' : 'bad');\n};\n$('showPin').onclick = async () => {\n  state.ip = $('ip').value.trim() || state.ip;\n  if (!state.ip && native) return msg('Mets d\\'abord l\\'adresse', 'bad');\n  msg('Regarde la télé…');\n  const r = await call('pinShow', {ip:state.ip});\n  r.ok ? (msg('Un code à 4 chiffres est sur la télé', 'ok'), $('pin').focus()) : msg(r.err || 'Le Fire TV ne répond pas', 'bad');\n};\n$('verify').onclick = async () => {\n  const pin = $('pin').value.trim();\n  if (!/^\\d{4}$/.test(pin)) return msg('Le code fait 4 chiffres', 'bad');\n  const r = await call('pinVerify', {pin});\n  if (r.ok) { state.paired = true; status(); msg('C\\'est relié !', 'ok'); setTimeout(() => $('setup').close(), 700); $('pin').value=''; }\n  else msg(r.err || 'Code refusé, redemande un code', 'bad');\n};\n/* ---------- onglets Clim / Télé ---------- */\nconst hosted = /workers\\.dev$/.test(location.hostname);\nlet climSeen = '';\nfunction tab(t) {\n  document.body.classList.toggle('clim', t === 'clim');\n  $('tClim').setAttribute('aria-selected', t === 'clim'); $('tTv').setAttribute('aria-selected', t !== 'clim');\n  if (t === 'clim' && !$('climf')) { const f = document.createElement('iframe'); f.id = 'climf'; f.title = 'Ma clim'; f.src = '../'; document.body.prepend(f); }\n  try { localStorage.setItem('maison.tab', t); } catch(e) {}\n}\nfunction tabsOn() {\n  if (document.body.classList.contains('tabs')) return;\n  document.body.classList.add('tabs');\n  $('tClim').onclick = () => tab('clim'); $('tTv').onclick = () => tab('tv');\n  let t = 'tv'; try { t = localStorage.getItem('maison.tab') || 'tv'; } catch(e) {}\n  tab(t);\n  /* garde les réglages de la clim (relais, mot de passe) dans le trousseau de l'iPhone */\n  setInterval(() => { let c = ''; try { c = localStorage.getItem('clim.cfg') || ''; } catch(e) {}\n    if (c && c !== climSeen) { climSeen = c; if (native) call('saveClim', {cfg:c}); } }, 3000);\n}\nif (hosted) tabsOn();\nwindow.__init = s => {\n  native = true; document.body.classList.add('native'); state = s; status(); if (s.v) $('ver').textContent = 'Version ' + s.v;\n  if (s.clim) { try { if (!localStorage.getItem('clim.cfg')) localStorage.setItem('clim.cfg', s.clim); climSeen = s.clim; } catch(e) {} }\n  if (s.tabs || hosted) tabsOn();\n};\n}\n</script>\n</body>\n</html>\n";
  const wv = new WebView();
  let open = true;
  // On affiche d'abord un écran de chargement, puis on charge l'appli une fois la vue à l'écran.
  await wv.loadHTML('<meta name="viewport" content="width=device-width"><body style="margin:0;height:100vh;display:grid;place-items:center;background:#070b14;color:#8c9ab0;font:600 17px -apple-system,sans-serif">Chargement…</body>');
  wv.present(true).then(() => { open = false; Script.complete(); });
  await new Promise(r => Timer.schedule(300, false, r));
  const ready = async () => { try { return (await wv.evaluateJavaScript("typeof __wait")) === "function"; } catch (e) { return false; } };
  // En ligne : l'appli complète (onglets Clim + Télé). Sans réseau : la télécommande seule.
  let online = false;
  try {
    await Promise.race([wv.loadURL(BASE + "tele/app.html"), new Promise((_, no) => Timer.schedule(8000, false, () => no("lent")))]);
    online = await ready();
  } catch (e) {}
  if (!online) { await wv.loadHTML(HTML); }
  await wv.evaluateJavaScript(`__init(${JSON.stringify({ ip: IP, paired: !!(IP && TOKEN), clim: get("clim_cfg"), tabs: online, v: VERSION })})`);
  let replies = [];
  while (open) {
    const out = replies.splice(0);
    let raw;
    try { raw = await wv.evaluateJavaScript(`__wait(completion, ${JSON.stringify(out)})`, true); }
    catch (e) { break; }
    for (const m of JSON.parse(raw || "[]")) {
      handle(m).then(r => replies.push(Object.assign({ id: m.id }, r)))
               .catch(e => replies.push({ id: m.id, ok: false, err: String(e.message || e) }));
    }
  }
}
