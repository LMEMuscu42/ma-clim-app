// Widget "Ma clim" pour l'appli gratuite Scriptable (iPhone).
// 1. Installe Scriptable, crée un script, colle ce fichier.
// 2. Lance-le une fois dans Scriptable : il te demande l'adresse du relais et la clé d'appli
//    (gardées dans le trousseau de l'iPhone, jamais dans le code).
// 3. Écran d'accueil > ajouter un widget Scriptable (petit ou moyen) > choisis ce script.
//    Paramètre du widget : "haut" ou "bas".
// Toucher le widget ouvre l'appli sur la bonne clim.

const unit = (args.widgetParameter || 'haut').trim();

const MODES = { auto: ['Auto', '#47586a'], cold: ['Froid', '#2f7df6'], hot: ['Chaud', '#f0582b'], wet: ['Déshum.', '#0f9b86'], wind: ['Ventil.', '#7b5cf0'] };

async function setting(name, label) {
  if (Keychain.contains(name)) return Keychain.get(name);
  if (config.runsInWidget) return null;
  const a = new Alert(); a.title = label; a.addTextField(label); a.addAction('OK');
  await a.present(); const v = a.textFieldValue(0).trim(); Keychain.set(name, v); return v;
}

async function load() {
  const url = await setting('clim.url', "Adresse de l'appli (https://ma-clim.xxx.workers.dev)");
  const key = await setting('clim.key', "Clé d'appli");
  if (!url || !key) return null;
  const r = new Request(url.replace(/\/$/, '') + '/status?unit=' + unit);
  r.headers = { 'x-app-key': key };
  const j = await r.loadJSON();
  if (!j.ok) throw new Error(j.error);
  return j.state;
}

// Dessin de la clim en perspective (face + dessus + volet + souffle)
function drawAC(s, color) {
  const W = 300, H = 170, d = new DrawContext();
  d.size = new Size(W, H); d.opaque = false; d.respectScreenScale = true;
  const top = new Path();
  top.move(new Point(40, 40)); top.addLine(new Point(260, 40)); top.addLine(new Point(282, 22)); top.addLine(new Point(62, 22)); top.closeSubpath();
  d.addPath(top); d.setFillColor(new Color('#e3e7eb')); d.fillPath();
  const side = new Path();
  side.move(new Point(260, 40)); side.addLine(new Point(282, 22)); side.addLine(new Point(282, 84)); side.addLine(new Point(260, 104)); side.closeSubpath();
  d.addPath(side); d.setFillColor(new Color('#cfd5db')); d.fillPath();
  d.setFillColor(new Color('#f7f8f9')); d.fill(new Rect(40, 40, 220, 64));
  d.setFillColor(new Color('#d5dbe1')); d.fill(new Rect(52, 84, 196, 10));
  d.setTextColor(new Color('#8b949c')); d.setFont(Font.semiboldSystemFont(9)); d.setTextAlignedCenter();
  d.drawTextInRect('AIRTON', new Rect(40, 56, 220, 14));
  if (s && s.power) {
    d.setTextColor(new Color(color)); d.setFont(Font.boldSystemFont(14)); d.setTextAlignedRight();
    d.drawTextInRect(String(s.temp ?? ''), new Rect(200, 52, 50, 18));
    d.setStrokeColor(new Color('#ffffff', 0.85)); d.setLineWidth(4);
    for (let i = 0; i < 4; i++) {
      const x = 80 + i * 46, p = new Path();
      p.move(new Point(x, 112)); p.addQuadCurve(new Point(x + 6, 140), new Point(x - 6, 128)); p.addQuadCurve(new Point(x + 4, 164), new Point(x + 8, 150));
      d.addPath(p); d.strokePath();
    }
  }
  return d.getImage();
}

const w = new ListWidget();
let s = null, err = null;
try { s = await load(); } catch (e) { err = e.message; }
const m = MODES[s?.mode] || MODES.cold;
const color = s?.power ? m[1] : '#8b96a1';
w.backgroundColor = new Color(color);
const base = Keychain.contains('clim.url') ? Keychain.get('clim.url').replace(/\/$/, '') : '';
if (base) w.url = base + '/?unit=' + encodeURIComponent(unit);
w.setPadding(12, 14, 12, 14);

const head = w.addStack(); head.centerAlignContent();
const t = head.addText(unit === 'bas' ? 'Clim bas' : 'Clim haut');
t.font = Font.semiboldSystemFont(13); t.textColor = Color.white();
head.addSpacer();
const st = head.addText(s ? (s.power ? m[0] : 'Éteinte') : (err ? 'Hors ligne' : 'À régler'));
st.font = Font.mediumSystemFont(12); st.textColor = new Color('#ffffff', 0.85);

w.addSpacer(2);
const img = w.addImage(drawAC(s, m[1])); img.centerAlignImage();
w.addSpacer(2);

const row = w.addStack(); row.bottomAlignContent();
const big = row.addText(s?.temp != null ? `${s.temp}°` : '–');
big.font = Font.heavySystemFont(30); big.textColor = Color.white();
row.addSpacer();
if (s?.room != null) { const r = row.addText(`pièce ${s.room}°`); r.font = Font.mediumSystemFont(12); r.textColor = new Color('#ffffff', 0.85); }

w.refreshAfterDate = new Date(Date.now() + 10 * 60 * 1000);
if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
Script.complete();
