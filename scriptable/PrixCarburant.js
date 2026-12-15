// Widget iPhone « Prix Carburant » — à utiliser avec l'app gratuite Scriptable (App Store).
// Paramètre du widget (optionnel) : carburant[,rayon_km]   ex. :  gazole   |   e10,8   |   sp98,15
// Carburants : gazole, e10, sp95, sp98, e85, gplc
const SITE_URL = "https://razooor91.github.io/prix-carburant/"; // PWA ouverte au toucher du widget

const API = "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/records";
const NAMES = { gazole: "Gazole", e10: "SP95-E10", sp95: "SP95", sp98: "SP98", e85: "E85", gplc: "GPLc" };
const [pf, pr] = (args.widgetParameter || "gazole").split(",").map(s => s.trim());
const fuel = NAMES[pf] ? pf : "gazole";
const radius = Number(pr) || 10;

const toRad = d => d * Math.PI / 180;
const dist = (a, b, c, d) => {
  const x = toRad(c - a), y = toRad(d - b);
  const h = Math.sin(x / 2) ** 2 + Math.cos(toRad(a)) * Math.cos(toRad(c)) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const eur = n => n.toFixed(3).replace(".", ",");
const cap = s => s.toLowerCase().replace(/(^|[\s-])\S/g, m => m.toUpperCase());

async function getBrands() {
  try { return await new Request(SITE_URL + "brands.json").loadJSON(); } catch (e) { return null; }
}

async function getData() {
  let loc;
  try { Location.setAccuracyToThreeKilometers(); loc = await Location.current(); }
  catch (e) { return { error: "Localisation indisponible" }; }
  const q = `select=id,adresse,ville,geom,${fuel}_prix&limit=3&order_by=${fuel}_prix asc` +
    `&where=${fuel}_prix is not null and within_distance(geom, geom'POINT(${loc.longitude} ${loc.latitude})', ${radius}km)`;
  try {
    const r = await new Request(`${API}?${encodeURI(q)}`).loadJSON();
    const B = await getBrands();
    return { rows: r.results.map(s => ({ ...s, brand: B && B.b[s.id] != null ? B.n[B.b[s.id]] : null,
      price: s[`${fuel}_prix`], d: dist(loc.latitude, loc.longitude, s.geom.lat, s.geom.lon) })) };
  } catch (e) { return { error: "Pas de réseau" }; }
}

const data = await getData();
const w = new ListWidget();
w.url = SITE_URL + "?fuel=" + fuel;
w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
const grad = new LinearGradient();
grad.colors = [new Color("#0f766e"), new Color("#115e59")]; grad.locations = [0, 1];
w.backgroundGradient = grad;
w.setPadding(12, 14, 12, 14);

const t = w.addText(`⛽ ${NAMES[fuel]} · moins cher`);
t.font = Font.boldSystemFont(12); t.textColor = new Color("#ccfbf1");
w.addSpacer(6);

if (data.error || !data.rows.length) {
  const e = w.addText(data.error || `Aucune station à ${radius} km`);
  e.font = Font.systemFont(13); e.textColor = Color.white();
} else {
  const family = config.widgetFamily || "medium";
  const rows = data.rows.slice(0, family === "small" ? 2 : 3);
  rows.forEach((s, i) => {
    const line = w.addStack(); line.centerAlignContent();
    const left = line.addStack(); left.layoutVertically();
    const a = left.addText(s.brand || cap(s.ville)); a.font = Font.semiboldSystemFont(13); a.textColor = Color.white(); a.lineLimit = 1;
    if (true) {
      const b = left.addText(`${cap(s.ville)} · ${s.d.toFixed(1)} km`);
      b.font = Font.systemFont(10); b.textColor = new Color("#99f6e4"); b.lineLimit = 1;
    }
    line.addSpacer();
    const p = line.addText(eur(s.price) + " €");
    p.font = Font.boldMonospacedSystemFont(i === 0 ? 18 : 15);
    p.textColor = i === 0 ? new Color("#bbf7d0") : Color.white();
    w.addSpacer(5);
  });
}
if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
Script.complete();
