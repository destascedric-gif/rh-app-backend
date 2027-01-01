const PDFDocument = require('pdfkit');
const { buildXlsx } = require('../utils/xlsx');
const {
  fmtDecimal, fmtEuros, shortDate, longDate, rangesLabel, ABSENCE_COLUMNS, holidayWorkedText, holidaysNote,
} = require('./payrollRecap.service');
const { frDate } = require('../utils/date');

// ─────────────────────────────────────────────
// PDF et Excel du récap de paie (6 déc. 2026)
// Maquettes validées par Cédric : Maquette design/Récap de paie (6 déc 2026)/
// (4 - PDF pour le comptable, 5 - Fichier Excel). Heures en décimales
// (201,50 = 201 h 30), comme les logiciels de paie les attendent.
// ─────────────────────────────────────────────

const C = {
  ink: '#1A2238', text: '#2B3245', muted: '#5F6577', light: '#8A90A2',
  border: '#DDE1EA', band: '#EEF1FA', blue: '#3457D5', total: '#F2F4FA', group: '#F6F7FA',
};

const parisDate = (iso, withTime = false) => frDate(new Date(iso), {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris',
  ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
}).replace(':', ' h ');

const fileBase = (data) => `Elements-de-paie-${data.month}`;

// Salariés rangés par magasin (plusieurs magasins) ou en une seule liste
const groupsOf = (data) => {
  if (!data.sites || data.sites.length < 2) return [{ site: null, employees: data.employees }];
  return data.sites
    .map((site) => ({ site, employees: data.employees.filter((e) => e.siteId === site.id) }))
    .filter((g) => g.employees.length > 0);
};

const contractText = (e) => {
  if (e.fixedPay) return 'Dirigeant · rémunération fixe';
  const parts = [e.contractType || null, `${String(e.weeklyHours).replace('.', ',')} h`].filter(Boolean);
  return parts.join(' · ');
};
// Gérant payé au fixe : son montant, s'il l'a saisi, va dans les remarques
const fixedPayText = (e) => (e.fixedPay && e.monthlySalary
  ? `Rémunération fixe : ${fmtEuros(e.monthlySalary)} brut par mois` : null);

// Primes, acomptes, remarques, entrée et sortie : textes courts
const primesOf = (e) => e.items.filter((i) => i.kind === 'prime');
const acomptesOf = (e) => e.items.filter((i) => i.kind === 'acompte');
const remarksOf = (e) => {
  const out = [];
  if (fixedPayText(e)) out.push(fixedPayText(e));
  if (e.entry) out.push(`Entrée le ${shortDate(e.entry)}`);
  if (e.exit) out.push(`Sortie le ${shortDate(e.exit)} (dernier jour)`);
  const tickets = e.items.filter((x) => x.kind === 'tickets').reduce((s, i) => s + (i.quantity || 0), 0);
  if (tickets) out.push(`Tickets restaurant : ${tickets}`);
  for (const i of e.items.filter((x) => x.kind === 'remarque')) if (i.note) out.push(i.note);
  for (const h of e.holidaysWorked ?? []) out.push(holidayWorkedText(h));
  return out;
};
const sumAmounts = (list) => list.reduce((s, i) => s + (i.amount || 0), 0);

// ── PDF ─────────────────────────────────────────────────────────────────

const buildRecapPdf = (data, meta = {}) => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28, bufferPages: true,
    info: { Title: `Éléments de paie · ${data.label}`, Author: data.company.name, Creator: 'Orgaly' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);

  const M = 28;
  const W = doc.page.width - 2 * M;
  const r = data.rates;

  // Colonnes (largeur totale = W)
  const cols = [
    { key: 'name', label: 'Salarié', w: 118 },
    { key: 'contract', label: 'Contrat', w: 78 },
    { key: 'hours', label: 'Heures\ntravaillées', w: 54, num: true },
    { key: 'hs1', label: `HS\n+${r.tier1} %`, w: 42, num: true },
    { key: 'hs2', label: `HS\n+${r.tier2} %`, w: 42, num: true },
    { key: 'hc1', label: 'HC\n+10 %', w: 42, num: true },
    { key: 'hc2', label: 'HC\n+25 %', w: 42, num: true },
    // gap : marge à gauche, pour ne pas coller au tiret de la colonne HC
    { key: 'abs', label: 'Absences', w: 162, gap: 12 },
    { key: 'primes', label: 'Primes\n(brut)', w: 70, num: true },
    { key: 'acomptes', label: 'Acomptes\n(net versé)', w: 58, num: true },
  ];
  const used = cols.reduce((s, c) => s + c.w, 0);
  cols.push({ key: 'notes', label: 'Remarques', w: W - used });

  const PAD = 5;
  const dash = '–';
  const num = (v) => (v ? fmtDecimal(v) : dash);

  // ── En-tête de la première page ──
  let y = M;
  doc.font('Helvetica-Bold').fontSize(14).fillColor(C.ink).text(data.company.name, M, y, { width: W * 0.55 });
  y = doc.y + 2;
  const sub = [data.company.address, data.company.siret ? `SIRET ${data.company.siret}` : null].filter(Boolean).join(' · ');
  if (sub) { doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(sub, M, y, { width: W * 0.55 }); y = doc.y + 1; }
  if (data.company.collectiveAgreement || data.company.idcc) {
    const conv = [data.company.collectiveAgreement, data.company.idcc ? `IDCC ${data.company.idcc}` : null].filter(Boolean).join(' · ');
    doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(`Convention : ${conv}`, M, y, { width: W * 0.55 });
    y = doc.y;
  }
  const right = M + W * 0.55;
  const rw = W * 0.45;
  doc.font('Helvetica-Bold').fontSize(15).fillColor(C.blue)
    .text(`Éléments de paie · ${data.label}`, right, M, { width: rw, align: 'right' });
  const prepared = meta.sentAt
    ? `Envoyé à l'expert-comptable le ${parisDate(meta.sentAt, true)}`
    : `Préparé le ${parisDate(data.computedAt)} pour l'expert-comptable`;
  doc.font('Helvetica').fontSize(8.5).fillColor(C.muted)
    .text(prepared, right, doc.y + 2, { width: rw, align: 'right' });
  if (meta.version > 1) {
    doc.font('Helvetica-Bold').fillColor(C.ink)
      .text(`Version corrigée n° ${meta.version}${meta.replacesSentAt ? ` : remplace celle du ${parisDate(meta.replacesSentAt, true)}` : ''}`, right, doc.y + 1, { width: rw, align: 'right' });
  }
  y = Math.max(y, doc.y) + 10;

  // Bandeau : périodes
  const w1 = data.period.weeksStart; const w2 = data.period.weeksEnd;
  const band = `Heures : semaines du lundi ${longDate(w1)} au dimanche ${longDate(w2)}, d'après le planning (pauses déduites).   `
    + `Absences : du ${longDate(data.period.monthStart)} au ${longDate(data.period.monthEnd)}, d'après le planning et les congés validés.`;
  doc.font('Helvetica').fontSize(8.5);
  const bandH = doc.heightOfString(band, { width: W - 20 }) + 10;
  doc.roundedRect(M, y, W, bandH, 6).fill(C.band);
  doc.fillColor(C.ink).text(band, M + 10, y + 5, { width: W - 20 });
  y += bandH + 10;

  // ── Tableau ──
  const headerH = 28;
  const drawHeader = () => {
    doc.roundedRect(M, y, W, headerH, 5).fill(C.ink);
    let x = M;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#FFFFFF');
    for (const c of cols) {
      doc.text(c.label, x + PAD + (c.gap || 0), y + 5, { width: c.w - 2 * PAD - (c.gap || 0), align: c.num ? 'right' : 'left', lineGap: 0 });
      x += c.w;
    }
    y += headerH;
  };
  const bottom = doc.page.height - M - 18;
  const newPage = () => { doc.addPage(); y = M; drawHeader(); };

  const cellLines = (e) => ({
    name: [{ t: `${e.lastName.toUpperCase()} ${e.firstName}`, bold: true }, ...(e.jobTitle ? [{ t: e.jobTitle, small: true }] : [])],
    contract: [{ t: contractText(e) }],
    hours: e.fixedPay ? [{ t: dash }] : [{ t: fmtDecimal(e.hours), bold: true }],
    hs1: [{ t: num(e.overtime.tier1) }],
    hs2: [{ t: num(e.overtime.tier2) }],
    hc1: [{ t: num(e.complementary.low) }],
    hc2: [{ t: num(e.complementary.high) }],
    abs: e.absences.length
      ? e.absences.flatMap((a) => [
        { t: `${a.label} : ${String(a.days).replace('.', ',')} j${a.unit === 'ouvres' ? ` ouvré${a.days > 1 ? 's' : ''}` : ''}`, bold: true },
        { t: rangesLabel(a.ranges), small: true }])
      : [{ t: dash }],
    primes: primesOf(e).length
      ? primesOf(e).flatMap((i) => [{ t: fmtEuros(i.amount), bold: true }, { t: [i.label, i.note].filter(Boolean).join(' · '), small: true }])
      : [{ t: dash }],
    acomptes: acomptesOf(e).length
      ? acomptesOf(e).flatMap((i) => [{ t: fmtEuros(i.amount), bold: true }, ...(i.note ? [{ t: i.note, small: true }] : [])])
      : [{ t: dash }],
    notes: remarksOf(e).length ? remarksOf(e).map((t) => ({ t, small: true })) : [{ t: '' }],
  });

  const lineFont = (l) => {
    doc.font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.small ? 7.5 : 8.5);
  };
  const cellHeight = (lines, w) => lines.reduce((h, l) => {
    lineFont(l);
    return h + (l.t ? doc.heightOfString(l.t, { width: w - 2 * PAD }) : 0) + 1;
  }, 0);

  const drawRow = (e, shaded) => {
    const lines = cellLines(e);
    const h = Math.max(22, ...cols.map((c) => cellHeight(lines[c.key], c.w - (c.gap || 0)))) + 2 * PAD - 2;
    if (y + h > bottom) newPage();
    if (shaded) doc.rect(M, y, W, h).fill('#FBFBFD');
    let x = M;
    for (const c of cols) {
      let ly = y + PAD;
      for (const l of lines[c.key]) {
        if (!l.t) continue;
        lineFont(l);
        doc.fillColor(l.small ? C.muted : (l.t === dash ? C.light : C.text))
          .text(l.t, x + PAD + (c.gap || 0), ly, { width: c.w - 2 * PAD - (c.gap || 0), align: c.num ? 'right' : 'left' });
        ly = doc.y + 1;
      }
      x += c.w;
    }
    doc.moveTo(M, y + h).lineTo(M + W, y + h).lineWidth(0.6).strokeColor(C.border).stroke();
    y += h;
  };

  drawHeader();
  const groups = groupsOf(data);
  for (const g of groups) {
    if (g.site) {
      if (y + 20 + 26 > bottom) newPage();
      doc.rect(M, y, W, 18).fill(C.group);
      doc.circle(M + 10, y + 9, 3.5).fill(g.site.color || C.blue);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink)
        .text(`Magasin : ${g.site.name}${g.site.siret && g.site.siret !== data.company.siret ? ` · SIRET ${g.site.siret}` : ''} · ${g.employees.length} personne${g.employees.length > 1 ? 's' : ''}`, M + 20, y + 4.5, { width: W - 30 });
      y += 18;
    }
    g.employees.forEach((e, i) => drawRow(e, i % 2 === 1));
  }

  // Total
  const t = data.totals;
  const totalH = 22;
  if (y + totalH > bottom) newPage();
  doc.rect(M, y, W, totalH).fill(C.total);
  const totals = {
    name: `Total · ${data.employees.length} personne${data.employees.length > 1 ? 's' : ''}`,
    contract: '',
    hours: fmtDecimal(t.hours), hs1: num(t.tier1), hs2: num(t.tier2), hc1: num(t.complementaryLow), hc2: num(t.complementaryHigh),
    abs: '', primes: t.primes ? fmtEuros(t.primes) : dash, acomptes: t.acomptes ? fmtEuros(t.acomptes) : dash, notes: '',
  };
  let x = M;
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink);
  for (const c of cols) {
    if (totals[c.key]) doc.text(totals[c.key], x + PAD, y + 7, { width: c.key === 'name' ? c.w + 60 : c.w - 2 * PAD, align: c.num ? 'right' : 'left' });
    x += c.w;
  }
  y += totalH + 12;

  // Notes de lecture
  const notes = [
    'Heures en décimales : 201,50 = 201 h 30. Heures travaillées et heures supplémentaires comptées semaine par semaine (du lundi au dimanche), d\'après le planning.',
    `HS = heures supplémentaires : au-delà de 35 h par semaine (+${r.tier1} % jusqu'à ${String(r.threshold).replace('.', ',')} h, +${r.tier2} % au-delà). HC = heures complémentaires (temps partiel) : au-delà de la durée du contrat, +10 % jusqu'à un dixième de cette durée, +25 % au-delà. Les heures prévues au contrat au-delà de 35 h (contrat de 39 h par exemple) ne sont pas dans les colonnes HS : elles sont déjà dans le salaire mensuel.`,
    'Congés payés et RTT en jours ouvrés (du lundi au vendredi, hors jours fériés où la boutique est fermée) ; autres absences en jours calendaires. Primes : montants bruts. Acomptes : montants nets déjà versés, à déduire du salaire.',
    ...(holidaysNote(data.holidays) ? [holidaysNote(data.holidays)] : []),
    'Ce document n\'est pas un bulletin de paie : il rassemble les éléments variables du mois pour l\'établissement de la paie par l\'expert-comptable.',
  ];
  doc.font('Helvetica').fontSize(7.5);
  const notesH = notes.reduce((h, n) => h + doc.heightOfString(n, { width: W }) + 2, 0);
  if (y + notesH > bottom + 10) { doc.addPage(); y = M; }
  doc.fillColor(C.muted);
  for (const n of notes) { doc.text(n, M, y, { width: W }); y = doc.y + 2; }

  // Pied de page : numéros de page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // sinon écrire sous la marge ajoute une page
    doc.font('Helvetica').fontSize(7.5).fillColor(C.light);
    const footer = `${data.company.name} · Éléments de paie · ${data.label} · page ${i + 1} sur ${range.count} · préparé avec Orgaly`;
    doc.text(footer, M, doc.page.height - M - 8, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
});

// ── Excel ───────────────────────────────────────────────────────────────

const buildRecapXlsx = (data, meta = {}) => {
  const r = data.rates;
  const multi = data.sites && data.sites.length >= 2;
  const siteName = new Map((data.sites || []).map((s) => [s.id, s.name]));

  const header = [
    ...(multi ? ['Magasin'] : []),
    'Nom', 'Prénom', 'Poste', 'Contrat', 'Durée du contrat (h/sem.)', 'Entrée', 'Sortie (dernier jour)',
    'Heures travaillées', `Heures sup. +${r.tier1} %`, `Heures sup. +${r.tier2} %`, 'Heures compl. +10 %', 'Heures compl. +25 %',
    ...ABSENCE_COLUMNS.map((c) => c.header),
    'Dates des absences', 'Primes (€ brut)', 'Détail des primes', 'Acomptes (€ net versé)', 'Remarques',
  ];
  const widths = [
    ...(multi ? [16] : []),
    16, 14, 18, 12, 11, 11, 12,
    11, 11, 11, 11, 11,
    ...ABSENCE_COLUMNS.map(() => 11),
    34, 11, 30, 12, 40,
  ];

  const absDays = (e, key) => {
    const list = key === 'autre'
      ? e.absences.filter((a) => a.key === 'autre_conge' || a.key === 'autre_absence')
      : e.absences.filter((a) => a.key === key);
    const days = list.reduce((s, a) => s + a.days, 0);
    return days ? { v: days, s: 'num' } : null;
  };
  const numCell = (v) => (v ? { v, s: 'num' } : null);
  const euroCell = (v) => (v ? { v, s: 'euro' } : null);

  const rows = [header.map((h) => ({ v: h, s: 'header' }))];
  const ordered = multi ? groupsOf(data).flatMap((g) => g.employees) : data.employees;
  for (const e of ordered) {
    const primes = primesOf(e);
    const acomptes = acomptesOf(e);
    rows.push([
      ...(multi ? [{ v: siteName.get(e.siteId) || '', s: 'text' }] : []),
      { v: e.lastName, s: 'bold' },
      e.firstName,
      e.jobTitle || '',
      e.fixedPay ? 'Dirigeant (rémunération fixe)' : e.contractType || '',
      e.fixedPay ? null : { v: Number(e.weeklyHours), s: 'num' },
      e.entry ? { v: e.entry, s: 'date' } : null,
      e.exit ? { v: e.exit, s: 'date' } : null,
      e.fixedPay ? null : { v: e.hours, s: 'num' },
      numCell(e.overtime.tier1), numCell(e.overtime.tier2),
      numCell(e.complementary.low), numCell(e.complementary.high),
      ...ABSENCE_COLUMNS.map((c) => absDays(e, c.key)),
      e.absences.map((a) => `${a.label} : ${rangesLabel(a.ranges)}`).join(' ; '),
      euroCell(sumAmounts(primes)),
      primes.map((i) => [i.label, i.note].filter(Boolean).join(' · ') + (primes.length > 1 ? ` (${fmtEuros(i.amount)})` : '')).join(' ; '),
      euroCell(sumAmounts(acomptes)),
      [...acomptes.map((i) => (i.note ? `Acompte : ${i.note}` : null)).filter(Boolean), ...remarksOf(e)].join(' ; '),
    ].map((c) => (c === null || c === '' ? { v: '', s: 'text' } : c)));
  }
  // Ligne de total
  const t = data.totals;
  const sumAbs = (key) => data.employees.reduce((s, e) => s + (absDays(e, key)?.v || 0), 0);
  rows.push([
    ...(multi ? [{ v: '', s: 'totalText' }] : []),
    { v: `Total (${data.employees.length} personne${data.employees.length > 1 ? 's' : ''})`, s: 'totalText' },
    ...Array(6).fill({ v: '', s: 'totalText' }),
    { v: t.hours, s: 'totalNum' },
    { v: t.tier1, s: 'totalNum' }, { v: t.tier2, s: 'totalNum' },
    { v: t.complementaryLow, s: 'totalNum' }, { v: t.complementaryHigh, s: 'totalNum' },
    ...ABSENCE_COLUMNS.map((c) => ({ v: sumAbs(c.key), s: 'totalNum' })),
    { v: '', s: 'totalText' },
    { v: t.primes, s: 'totalEuro' },
    { v: '', s: 'totalText' },
    { v: t.acomptes, s: 'totalEuro' },
    { v: '', s: 'totalText' },
  ]);

  const status = meta.sentAt
    ? `Envoyé le ${parisDate(meta.sentAt, true)}${meta.version > 1 ? ` (version corrigée n° ${meta.version}${meta.replacesSentAt ? `, remplace celle du ${parisDate(meta.replacesSentAt, true)}` : ''})` : ''}`
    : `Préparé le ${parisDate(data.computedAt)}`;
  const info = [
    [{ v: `Éléments de paie · ${data.label}`, s: 'title' }],
    [],
    [{ v: 'Entreprise', s: 'bold' }, data.company.name],
    ...(data.company.siret ? [[{ v: 'SIRET', s: 'bold' }, data.company.siret]] : []),
    ...(data.company.address ? [[{ v: 'Adresse', s: 'bold' }, data.company.address]] : []),
    ...(data.company.collectiveAgreement || data.company.idcc
      ? [[{ v: 'Convention collective', s: 'bold' }, [data.company.collectiveAgreement, data.company.idcc ? `IDCC ${data.company.idcc}` : null].filter(Boolean).join(' · ')]] : []),
    [{ v: 'Heures', s: 'bold' }, `Semaines du lundi ${longDate(data.period.weeksStart)} au dimanche ${longDate(data.period.weeksEnd)}, d'après le planning (pauses déduites).`],
    [{ v: 'Absences', s: 'bold' }, `Du ${longDate(data.period.monthStart)} au ${longDate(data.period.monthEnd)}, d'après le planning et les congés validés.`],
    [{ v: 'État', s: 'bold' }, status],
    [],
    [{ v: 'Comment lire ce fichier', s: 'bold' }],
    [{ v: 'Heures en décimales : 201,50 = 201 h 30. Heures et heures supplémentaires comptées semaine par semaine (du lundi au dimanche) ; une semaine compte dans le mois où elle se termine.', s: 'muted' }],
    [{ v: `Heures supplémentaires : au-delà de 35 h par semaine, +${r.tier1} % jusqu'à ${String(r.threshold).replace('.', ',')} h, +${r.tier2} % au-delà. Heures complémentaires (temps partiel) : au-delà de la durée du contrat, +10 % jusqu'à un dixième de cette durée, +25 % au-delà.`, s: 'muted' }],
    [{ v: 'Les heures prévues au contrat au-delà de 35 h (contrat de 39 h par exemple) ne sont pas dans les colonnes des heures supplémentaires : elles sont déjà dans le salaire mensuel.', s: 'muted' }],
    [{ v: 'Congés payés et RTT en jours ouvrés (du lundi au vendredi, hors jours fériés où la boutique est fermée) ; autres absences en jours calendaires. Les dates exactes sont dans la colonne « Dates des absences ».', s: 'muted' }],
    ...(holidaysNote(data.holidays) ? [[{ v: holidaysNote(data.holidays), s: 'muted' }]] : []),
    [{ v: 'Primes : montants bruts. Acomptes : montants nets déjà versés au salarié, à déduire du salaire du mois.', s: 'muted' }],
    [{ v: 'Ce fichier n\'est pas un bulletin de paie : il rassemble les éléments variables du mois pour l\'établissement de la paie. Préparé avec Orgaly (myorgaly.fr).', s: 'muted' }],
  ];

  const monthTitle = data.label.charAt(0).toUpperCase() + data.label.slice(1);
  return buildXlsx([
    { name: monthTitle, columns: widths, rows, freezeRows: 1, rowHeights: { 0: 32 } },
    { name: 'Explications', columns: [24, 110], rows: info.map((row) => (row.length === 1 && row[0]?.s === 'muted' ? [{ v: '' }, row[0]] : row)) },
  ]);
};

module.exports = { buildRecapPdf, buildRecapXlsx, fileBase };
