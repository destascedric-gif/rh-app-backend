const PDFDocument = require('pdfkit');

// ─────────────────────────────────────────────────────────────
// PDF du planning d'un mois (2 déc. 2026, demande de Cédric)
// Deux mises en page, au choix du gérant :
//   - « ensemble »  : vue d'ensemble, une ligne par salarié et une colonne
//                     par jour (A4 paysage), puis les heures par semaine ;
//   - « semaines »  : semaine par semaine, comme la vue Semaine (A4 portrait).
// Deux périodes : « semaines » = semaines complètes du lundi au dimanche
// (les jours du mois d'avant et d'après avec leurs vrais horaires, pour que
// chaque semaine ait son vrai total) ; « mois » = du 1er au dernier jour.
// Heures = celles du PLANNING (jamais le pointage), pauses déduites, plus
// les réunions hors créneau si l'entreprise les compte comme travail : le
// même calcul que la colonne Total de la vue Semaine.
// Maquettes validées : Maquette design/PDF du planning (2 déc 2026)/.
// ─────────────────────────────────────────────────────────────

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin',
  'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const DAYS_SHORT = ['Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.', 'Dim.'];
const DAYS_LETTER = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

const C = {
  ink: '#1C1A17', muted: '#5F574C', light: '#8A8072', border: '#E2D9CA', borderDark: '#C7BBA7',
  subtle: '#FAF8F4', zebra: '#FCFBF8', grey: '#EFEDE8', free: '#2B3245', over: '#9A5B12',
};
const M = 28; // marges (points)

// ── Petits outils ────────────────────────────────────────────

// Couleur mêlée de blanc (part = proportion de couleur), ou assombrie
const channels = (hex) => {
  const n = parseInt(String(hex).slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (ch) => `#${ch.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const tint = (hex, part) => toHex(channels(hex).map((v) => 255 - (255 - v) * part));
const shade = (hex, part) => toHex(channels(hex).map((v) => v * part));
const validColor = (hex) => /^#[0-9a-f]{6}$/i.test(String(hex ?? ''));

// Espaces insécables fines (dates, nombres) : la police standard des PDF ne
// les connaît pas (voir pdf.service.js) → espace normale
const clean = (s) => String(s ?? '').replace(/[  ]/g, ' ');

const hhmm = (t) => String(t ?? '').slice(0, 5);

// Coupe un texte trop long pour sa case (police déjà choisie) : « … » à la fin
const fit = (doc, text, width) => {
  let t = String(text ?? '');
  if (doc.widthOfString(t) <= width) return t;
  while (t.length > 1 && doc.widthOfString(`${t}…`) > width) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
};
const fmtH = (min) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
};

// Dates « AAAA-MM-JJ » manipulées en UTC : aucun décalage de fuseau possible
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const isoDay = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = parseDay(s); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); };
const weekday = (s) => (parseDay(s).getUTCDay() + 6) % 7; // 0 = lundi
const dayNum = (s) => Number(s.slice(8, 10));
const monthIdx = (s) => Number(s.slice(5, 7)) - 1;
const shortDate = (s) => `${dayNum(s) === 1 ? '1er' : dayNum(s)} ${MONTHS_SHORT[monthIdx(s)]}`;
const isoWeek = (s) => {
  const t = parseDay(s);
  t.setUTCDate(t.getUTCDate() - weekday(s) + 3); // jeudi de la semaine
  const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((t - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
};

// Jours affichés : semaines complètes (lundi → dimanche) ou du 1er au dernier
const periodDays = (year, month, period) => {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = isoDay(new Date(Date.UTC(year, month, 0)));
  let start = first;
  let end = last;
  if (period === 'semaines') {
    start = addDays(first, -weekday(first));
    end = addDays(last, 6 - weekday(last));
  }
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return days;
};

// Découpe une liste de jours en semaines (index de début et de fin)
const weekSpans = (days) => {
  const spans = [];
  let i = 0;
  while (i < days.length) {
    let j = i;
    while (j + 1 < days.length && weekday(days[j + 1]) !== 0) j += 1;
    spans.push([i, j]);
    i = j + 1;
  }
  return spans;
};

// Jours fériés avec leur nom (mêmes règles que l'écran :
// frontend-propre/src/utils/holidays.js et leaves.service.js)
const holidayNames = (years, pentecostWorked) => {
  const map = new Map();
  for (const y of years) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    const easter = isoDay(new Date(Date.UTC(y, month - 1, day)));
    const list = [
      [`${y}-01-01`, 'Jour de l\'an'], [addDays(easter, 1), 'Lundi de Pâques'],
      [`${y}-05-01`, 'Fête du Travail'], [`${y}-05-08`, 'Victoire 1945'],
      [addDays(easter, 39), 'Ascension'], [`${y}-07-14`, 'Fête nationale'],
      [`${y}-08-15`, 'Assomption'], [`${y}-11-01`, 'Toussaint'],
      [`${y}-11-11`, 'Armistice'], [`${y}-12-25`, 'Noël'],
    ];
    if (!pentecostWorked) list.push([addDays(easter, 50), 'Lundi de Pentecôte']);
    list.forEach(([dateStr, name]) => map.set(dateStr, name));
  }
  return map;
};

// ── Données préparées pour le dessin ─────────────────────────

const prepare = (input) => {
  const { year, month, period, company } = input;
  const days = periodDays(year, month, period);
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
  const inMonth = (s) => s.startsWith(monthPrefix);
  const years = [...new Set(days.map((s) => Number(s.slice(0, 4))))];
  const holidays = holidayNames(years, company.pentecost_monday_worked);
  const openDays = /^[01]{7}$/.test(company.open_days ?? '') ? company.open_days : '1111100';

  const shiftByKey = new Map();
  for (const s of input.shifts) shiftByKey.set(`${s.user_id}|${s.date}`, s);
  const shiftOf = (userId, day) => shiftByKey.get(`${userId}|${day}`);
  const extraOf = (userId, day) => input.extraMinutes?.[userId]?.[day] ?? 0;
  const minutesOf = (userId, day) => {
    const s = shiftOf(userId, day);
    const work = s && (s.type || 'travail') === 'travail' ? (s.net_minutes ?? 0) : 0;
    return work + extraOf(userId, day);
  };
  const totalOver = (userId, list) => list.reduce((sum, d) => sum + minutesOf(userId, d), 0);

  // Jour fermé sans aucun créneau de travail : colonne étroite
  const narrow = (day) => openDays[weekday(day)] === '0'
    && !input.people.some((p) => { const s = shiftOf(p.id, day); return s && (s.type || 'travail') === 'travail'; });

  const primary = validColor(company.primary_color) ? company.primary_color : '#3457D5';
  return { ...input, days, inMonth, holidays, shiftOf, minutesOf, totalOver, narrow, primary };
};

// ── Morceaux communs ─────────────────────────────────────────

const newDoc = (layout) => new PDFDocument({
  size: 'A4', layout, margin: M, bufferPages: true,
  info: { Title: 'Planning', Author: 'Orgaly' },
});

const periodText = (P) => (P.period === 'semaines'
  ? `semaines complètes, du lundi ${shortDate(P.days[0])} au dimanche ${shortDate(P.days[P.days.length - 1])}`
  : `du 1er au ${dayNum(P.days[P.days.length - 1])} ${MONTHS[P.month - 1]}`);

const header = (doc, P, title) => {
  const W = doc.page.width;
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.muted)
     .text(fit(doc, clean(P.company.name).toUpperCase(), (W - 2 * M - 240) * 0.9), M, M, { characterSpacing: 0.6, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(17).fillColor(C.ink)
     .text(`Planning de ${MONTHS[P.month - 1]} ${P.year}`, M, M + 11, { lineBreak: false });
  const who = P.filtered ? ` · ${P.people.length} salarié${P.people.length > 1 ? 's' : ''} choisi${P.people.length > 1 ? 's' : ''}` : '';
  doc.font('Helvetica').fontSize(8.5).fillColor(C.muted)
     .text(fit(doc, `${title} · ${periodText(P)}${who}`, W - 2 * M), M, M + 32, { lineBreak: false });
  doc.font('Helvetica').fontSize(7.5).fillColor(C.muted)
     .text('Heures prévues au planning, pauses déduites', W - M - 230, M + 14, { width: 230, align: 'right' })
     .text(`Édité le ${clean(P.editedOn)}`, W - M - 230, M + 25, { width: 230, align: 'right' });
  doc.rect(M, M + 46, W - 2 * M, 1.5).fill(P.primary);
  return M + 56;
};

const footers = (doc) => {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const W = doc.page.width, H = doc.page.height;
    doc.page.margins.bottom = 0; // sinon pdfkit ouvre une page vide
    doc.font('Helvetica').fontSize(6.5).fillColor(C.light)
       .text('Orgaly · myorgaly.fr', M, H - M - 2, { lineBreak: false })
       .text(`Page ${i + 1} / ${range.count}`, W - M - 100, H - M - 2, { width: 100, align: 'right', lineBreak: false });
  }
};

// Légende : horaires types de l'entreprise puis cas particuliers (sur
// plusieurs lignes s'il le faut). Renvoie la hauteur utilisée.
const legend = (doc, P, x, y, maxW, extra) => {
  const items = [
    ...P.templates.filter((t) => validColor(t.color)).map((t) => ({
      kind: 'tpl', color: t.color, label: `${clean(t.name)} ${hhmm(t.start_time)}–${hhmm(t.end_time)}`,
    })),
    { kind: 'free', label: 'Autre horaire' },
    { kind: 'leave', label: 'Congé / absence' },
    { kind: 'holiday', label: 'Jour férié' },
  ];
  if (extra) items.push({ kind: 'text', label: extra });
  doc.font('Helvetica').fontSize(6.8);
  let cx = x, cy = y;
  for (const it of items) {
    const w = (it.kind === 'text' ? 0 : 12) + doc.widthOfString(it.label);
    if (cx > x && cx + w > x + maxW) { cx = x; cy += 11; }
    if (it.kind === 'tpl') { doc.rect(cx, cy, 9, 7).fill(tint(it.color, 0.14)); doc.rect(cx, cy, 2, 7).fill(it.color); }
    if (it.kind === 'free') doc.rect(cx + 0.5, cy + 0.5, 8, 6).lineWidth(0.8).fillAndStroke('#fff', C.free);
    if (it.kind === 'leave') doc.rect(cx, cy, 9, 7).fill(C.grey);
    if (it.kind === 'holiday') doc.rect(cx, cy, 9, 7).fill(tint(P.primary, 0.12));
    doc.fillColor(it.kind === 'text' ? C.over : C.muted)
       .text(it.label, cx + (it.kind === 'text' ? 0 : 12), cy + 0.5, { lineBreak: false });
    cx += w + 14;
  }
  return cy - y + 11;
};

// Réunions de la période (seulement celles des personnes affichées)
const meetingsText = (P) => {
  const ids = new Set(P.people.map((p) => p.id));
  const list = P.meetings
    .filter((m) => !m.participants?.length || m.participants.some((id) => ids.has(id)))
    .sort((a, b) => `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`));
  if (list.length === 0) return '';
  const parts = list.map((m) => `${DAYS_SHORT[weekday(m.date)].toLowerCase()} ${shortDate(m.date)}, ${hhmm(m.start_time)} – ${hhmm(m.end_time)} (${clean(m.title)})`);
  return `${list.length > 1 ? 'Réunions' : 'Réunion'} : ${parts.join(' ; ')}.`;
};

const fullName = (p) => clean(`${p.first_name ?? ''} ${p.last_name ?? ''}`.trim());
const overContract = (p, minutes) => Number(p.weekly_hours) > 0 && minutes > Number(p.weekly_hours) * 60 + 0.5;
const leaveLabel = (s, short) => {
  if (s.type === 'repos') return 'Repos';
  if (s.type === 'conge') return 'Congé';
  // Jamais le motif d'une absence (donnée personnelle, souvent de santé) :
  // le PDF peut être affiché dans la boutique
  return short ? 'Abs.' : 'Absence';
};

// ── A : vue d'ensemble (paysage) ─────────────────────────────

const drawOverview = (doc, P) => {
  const W = doc.page.width - 2 * M;
  const bottomLimit = () => doc.page.height - M - 16;
  const { days } = P;
  const spans = weekSpans(days);
  const many = days.length > 35;
  const NAME_W = many ? 92 : 104, TOTAL_W = 44, NARROW_W = 11;
  const nNarrow = days.filter(P.narrow).length;
  const DAY_W = (W - NAME_W - TOTAL_W - nNarrow * NARROW_W) / (days.length - nNarrow);
  const colX = [];
  let cx = M + NAME_W;
  for (const d of days) { colX.push(cx); cx += P.narrow(d) ? NARROW_W : DAY_W; }
  const colW = (i) => (P.narrow(days[i]) ? NARROW_W : DAY_W);
  const totalX = cx;
  const spanX = ([i, j]) => [colX[i], colX[j] + colW(j)];
  const timeSize = Math.max(5.2, Math.min(6.6, (DAY_W - 2.4) / 2.62));
  const labelSize = Math.max(4.8, Math.min(5.8, (DAY_W - 2) / 2.95));
  const WEEK_H = 13, HEAD_H = 24, ROW_H = 32;
  const totalLabel = P.period === 'semaines' ? `${shortDate(days[0])} – ${shortDate(days[days.length - 1])}` : 'du mois';

  const drawHead = (y) => {
    for (const sp of spans) {
      const [x0, x1] = spanX(sp);
      doc.rect(x0 + 0.5, y, x1 - x0 - 1, WEEK_H - 2).fill(C.subtle);
      const t1 = `Sem. ${isoWeek(days[sp[0]])}`;
      const t2 = `  ·  ${shortDate(days[sp[0]])} – ${shortDate(days[sp[1]])}`;
      doc.fontSize(6.5);
      const w1 = doc.font('Helvetica-Bold').widthOfString(t1);
      const w2 = doc.font('Helvetica').widthOfString(t2);
      const room = x1 - x0 - 4;
      if (w1 + w2 <= room) {
        const tx = x0 + (x1 - x0 - w1 - w2) / 2;
        doc.font('Helvetica-Bold').fillColor(C.muted).text(t1, tx, y + 3, { lineBreak: false });
        doc.font('Helvetica').fillColor(C.muted).text(t2, tx + w1, y + 3, { lineBreak: false });
      } else if (w1 <= room) {
        doc.font('Helvetica-Bold').fillColor(C.muted).text(t1, x0, y + 3, { width: x1 - x0, align: 'center', lineBreak: false });
      }
    }
    y += WEEK_H;
    days.forEach((d, k) => {
      const hol = P.holidays.get(d);
      const out = !P.inMonth(d);
      if (hol) doc.rect(colX[k], y, colW(k), HEAD_H).fill(tint(P.primary, 0.26));
      else if (P.narrow(d)) doc.rect(colX[k], y, colW(k), HEAD_H).fill(C.grey);
      if (P.narrow(d)) {
        doc.font('Helvetica').fontSize(5.5).fillColor(C.light)
           .text(DAYS_LETTER[weekday(d)], colX[k], y + 4, { width: colW(k), align: 'center', lineBreak: false })
           .text(String(dayNum(d)), colX[k], y + 13, { width: colW(k), align: 'center', lineBreak: false });
        return;
      }
      doc.font('Helvetica').fontSize(out ? 5.8 : 6.5).fillColor(C.muted)
         .text(out ? MONTHS_SHORT[monthIdx(d)] : DAYS_LETTER[weekday(d)], colX[k], y + 3, { width: colW(k), align: 'center', lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(9).fillColor(out ? C.light : C.ink)
         .text(String(dayNum(d)), colX[k], y + 12, { width: colW(k), align: 'center', lineBreak: false });
    });
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.muted)
       .text('Salarié', M + 4, y + 12, { lineBreak: false })
       .text('Total', totalX, y + 6, { width: TOTAL_W, align: 'center', lineBreak: false })
       .font('Helvetica').fontSize(5.5)
       .text(totalLabel, totalX, y + 14, { width: TOTAL_W, align: 'center', lineBreak: false });
    return y + HEAD_H;
  };

  // Cadre, traits des semaines, changement de mois, nom des fériés
  const drawFrame = (top, bottom, headH, withHolidayNames) => {
    for (const [i] of spans.slice(1)) doc.moveTo(colX[i], top).lineTo(colX[i], bottom).lineWidth(1).stroke(C.borderDark);
    doc.moveTo(totalX, top).lineTo(totalX, bottom).lineWidth(1).stroke(C.borderDark);
    doc.moveTo(M + NAME_W, top).lineTo(M + NAME_W, bottom).lineWidth(1).stroke(C.borderDark);
    doc.rect(M, top, W, bottom - top).lineWidth(1).stroke(C.borderDark);
    doc.moveTo(M, top + headH).lineTo(M + W, top + headH).lineWidth(1).stroke(C.borderDark);
    if (!withHolidayNames) return;
    days.forEach((d, k) => {
      if (k > 0 && monthIdx(d) !== monthIdx(days[k - 1])) {
        doc.moveTo(colX[k], top).lineTo(colX[k], bottom).lineWidth(1).dash(2.5, { space: 2 }).stroke(P.primary).undash();
      }
      const hol = P.holidays.get(d);
      if (!hol || P.narrow(d)) return;
      // Pas de nom en travers si quelqu'un travaille ce jour-là (il
      // cacherait les horaires) : la couleur de la colonne suffit
      if (P.people.some((p) => { const s = P.shiftOf(p.id, d); return s && (s.type || 'travail') === 'travail'; })) return;
      const h = bottom - top - headH;
      doc.font('Helvetica-Bold').fontSize(7.5);
      let label = `Férié · ${hol}`;
      if (doc.widthOfString(label) > h - 6) label = 'Férié';
      if (doc.widthOfString(label) > h - 6) return;
      const cxm = colX[k] + colW(k) / 2, cym = top + headH + h / 2;
      doc.save().rotate(-90, { origin: [cxm, cym] })
         .fillColor(P.primary).text(label, cxm - 80, cym - 4, { width: 160, align: 'center', lineBreak: false })
         .restore();
    });
  };

  // Tableau principal, sur plusieurs pages si l'équipe est grande
  let y = header(doc, P, 'Vue d\'ensemble');
  let top = y + WEEK_H;
  y = drawHead(y);
  P.people.forEach((p, r) => {
    if (y + ROW_H > bottomLimit()) {
      drawFrame(top, y, HEAD_H, true);
      doc.addPage();
      y = header(doc, P, 'Vue d\'ensemble (suite)');
      top = y + WEEK_H;
      y = drawHead(y);
    }
    if (r % 2 === 1) doc.rect(M, y, W, ROW_H).fill(C.zebra);
    doc.font('Helvetica-Bold').fontSize(8.3).fillColor(C.ink);
    doc.text(fit(doc, fullName(p), NAME_W - 8), M + 4, y + (p.job_title ? 7.5 : 12), { lineBreak: false });
    if (p.job_title) {
      doc.font('Helvetica').fontSize(6.3).fillColor(C.light);
      doc.text(fit(doc, clean(p.job_title), NAME_W - 8), M + 4, y + 18.5, { lineBreak: false });
    }
    days.forEach((d, k) => {
      const x = colX[k], w = colW(k);
      if (P.holidays.get(d) && !P.narrow(d)) doc.rect(x, y, w, ROW_H).fill(tint(P.primary, 0.18));
      if (P.narrow(d)) { doc.rect(x, y, w, ROW_H).fill(C.grey); return; }
      const s = P.shiftOf(p.id, d);
      if (!s) return;
      const bx = x + 0.8, bw = w - 1.6, by = y + 2, bh = ROW_H - 4;
      if ((s.type || 'travail') === 'travail') {
        const color = validColor(s.color) ? s.color : null;
        if (color) { doc.rect(bx, by, bw, bh).fill(tint(color, 0.14)); doc.rect(bx, by, 1.1, bh).fill(color); }
        else doc.rect(bx + 0.4, by + 0.4, bw - 0.8, bh - 0.8).lineWidth(0.8).fillAndStroke('#fff', C.free);
        doc.font('Helvetica-Bold').fontSize(timeSize).fillColor(color ? shade(color, 0.7) : C.free)
           .text(hhmm(s.start_time), bx + 1, y + 8.5, { width: bw - 1, align: 'center', lineBreak: false })
           .text(hhmm(s.end_time), bx + 1, y + 17.5, { width: bw - 1, align: 'center', lineBreak: false });
      } else if (s.type === 'repos') {
        doc.font('Helvetica').fontSize(labelSize).fillColor(C.light)
           .text('Repos', x, y + 13, { width: w, align: 'center', lineBreak: false });
      } else {
        doc.rect(bx, by, bw, bh).fill(C.grey);
        doc.font('Helvetica-Bold').fontSize(labelSize).fillColor(C.muted)
           .text(leaveLabel(s, true), x, y + 13, { width: w, align: 'center', lineBreak: false });
      }
    });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink)
       .text(fmtH(P.totalOver(p.id, days)), totalX, y + 12, { width: TOTAL_W, align: 'center', lineBreak: false });
    y += ROW_H;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).stroke(C.border);
  });
  drawFrame(top, y, HEAD_H, true);

  // Heures par semaine, alignées sous chaque semaine du tableau
  const SUM_HEAD = 14, SUM_ROW = 14;
  const drawSumHead = (yy) => {
    doc.rect(M, yy, W, SUM_HEAD).fill(C.subtle);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.muted).text('Heures par semaine', M + 4, yy + 4, { lineBreak: false });
    for (const sp of spans) {
      const [x0, x1] = spanX(sp);
      const partial = sp[1] - sp[0] < 6;
      let label = `Sem. ${isoWeek(days[sp[0]])}${partial ? ' (incomplète)' : ''}`;
      doc.font('Helvetica-Bold').fontSize(6.5);
      if (doc.widthOfString(label) > x1 - x0 - 4) label = partial ? 'incompl.' : `S${isoWeek(days[sp[0]])}`;
      if (doc.widthOfString(label) <= x1 - x0 - 2) {
        doc.fillColor(C.muted).text(label, x0, yy + 4, { width: x1 - x0, align: 'center', lineBreak: false });
      }
    }
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.muted).text('Total', totalX, yy + 4, { width: TOTAL_W, align: 'center', lineBreak: false });
    return yy + SUM_HEAD;
  };
  y += 14;
  if (y + SUM_HEAD + SUM_ROW * Math.min(P.people.length, 3) > bottomLimit()) {
    doc.addPage();
    y = header(doc, P, 'Vue d\'ensemble (suite)');
  }
  let sumTop = y;
  y = drawSumHead(y);
  for (const p of P.people) {
    if (y + SUM_ROW > bottomLimit()) {
      drawFrame(sumTop, y, SUM_HEAD, false);
      doc.addPage();
      y = header(doc, P, 'Vue d\'ensemble (suite)');
      sumTop = y;
      y = drawSumHead(y);
    }
    doc.font('Helvetica').fontSize(7.5).fillColor(C.ink);
    doc.text(fit(doc, fullName(p), NAME_W - 8), M + 4, y + 3.8, { lineBreak: false });
    for (const sp of spans) {
      const [x0, x1] = spanX(sp);
      const min = P.totalOver(p.id, days.slice(sp[0], sp[1] + 1));
      const full = sp[1] - sp[0] === 6;
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(full && overContract(p, min) ? C.over : C.ink)
         .text(fmtH(min), x0, y + 3.8, { width: x1 - x0, align: 'center', lineBreak: false });
    }
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink)
       .text(fmtH(P.totalOver(p.id, days)), totalX, y + 3.8, { width: TOTAL_W, align: 'center', lineBreak: false });
    y += SUM_ROW;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.4).stroke(C.border);
  }
  drawFrame(sumTop, y, SUM_HEAD, false);

  // Légende et réunions
  const meet = meetingsText(P);
  doc.font('Helvetica').fontSize(7);
  const meetH = meet ? doc.heightOfString(meet, { width: W }) + 4 : 0;
  if (y + 12 + 24 + meetH > bottomLimit()) { doc.addPage(); y = header(doc, P, 'Vue d\'ensemble (suite)'); } else y += 10;
  y += legend(doc, P, M, y, W, 'En orange : semaine au-dessus du contrat.') + 3;
  if (meet) doc.font('Helvetica').fontSize(7).fillColor(C.muted).text(meet, M, y, { width: W });
};

// ── B : semaine par semaine (portrait) ───────────────────────

const drawWeeks = (doc, P) => {
  const W = doc.page.width - 2 * M;
  const bottomLimit = () => doc.page.height - M - 16;
  const NAME_W = 98, TOTAL_W = 40, NARROW_W = 20;
  const HEAD_H = 21, ROW_H = 18, GAP = 7;
  const mondays = [];
  for (const [i] of weekSpans(P.days)) mondays.push(addDays(P.days[i], -weekday(P.days[i])));

  let y = header(doc, P, 'Semaine par semaine');

  for (const monday of mondays) {
    const week = Array.from({ length: 7 }, (_, d) => addDays(monday, d));
    const shown = (day) => P.days.includes(day);
    const narrowCol = week.map((day) => P.narrow(day));
    const nNarrow = narrowCol.filter(Boolean).length;
    const DAY_W = (W - NAME_W - TOTAL_W - nNarrow * NARROW_W) / (7 - nNarrow);
    const colX = [];
    let cx = M + NAME_W;
    week.forEach((_, d) => { colX.push(cx); cx += narrowCol[d] ? NARROW_W : DAY_W; });
    const colW = (d) => (narrowCol[d] ? NARROW_W : DAY_W);
    const totalX = cx;
    const partial = week.some((day) => !shown(day));

    const drawHead = (yy) => {
      doc.rect(M, yy, W, HEAD_H).fill(C.subtle);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink)
         .text(`Semaine ${isoWeek(monday)}`, M + 5, yy + 3.5, { lineBreak: false });
      doc.font('Helvetica').fontSize(6.5).fillColor(C.muted)
         .text(`${shortDate(week[0])} – ${shortDate(week[6])}`, M + 5, yy + 12.5, { lineBreak: false });
      week.forEach((day, d) => {
        const x = colX[d], w = colW(d);
        const hol = P.holidays.get(day);
        if (hol && shown(day) && !narrowCol[d]) doc.rect(x, yy, w, HEAD_H).fill(tint(P.primary, 0.26));
        if (narrowCol[d]) {
          doc.font('Helvetica').fontSize(5.5).fillColor(C.light)
             .text(DAYS_SHORT[d], x, yy + 4, { width: w, align: 'center', lineBreak: false })
             .text(String(dayNum(day)), x, yy + 12, { width: w, align: 'center', lineBreak: false });
          return;
        }
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(shown(day) ? C.ink : C.light)
           .text(`${DAYS_SHORT[d]} ${dayNum(day) === 1 ? '1er' : dayNum(day)}`, x, yy + 4, { width: w, align: 'center', lineBreak: false });
        if (hol && shown(day)) {
          doc.font('Helvetica-Bold').fontSize(6).fillColor(P.primary);
          doc.text(fit(doc, `Férié · ${hol}`, w - 4), x, yy + 12.5, { width: w, align: 'center', lineBreak: false });
        } else if (!P.inMonth(day)) {
          doc.font('Helvetica').fontSize(6).fillColor(C.light)
             .text(MONTHS[monthIdx(day)], x, yy + 12.5, { width: w, align: 'center', lineBreak: false });
        }
      });
      doc.font('Helvetica-Bold').fontSize(7).fillColor(C.muted)
         .text('Total', totalX, yy + (partial ? 4.5 : 7.5), { width: TOTAL_W, align: 'center', lineBreak: false });
      if (partial) {
        doc.font('Helvetica').fontSize(5.5).fillColor(C.light)
           .text('incomplète', totalX, yy + 12.5, { width: TOTAL_W, align: 'center', lineBreak: false });
      }
      return yy + HEAD_H;
    };
    const drawFrame = (top, bottom) => {
      doc.moveTo(M + NAME_W, top).lineTo(M + NAME_W, bottom).lineWidth(0.8).stroke(C.borderDark);
      doc.moveTo(totalX, top).lineTo(totalX, bottom).lineWidth(0.8).stroke(C.borderDark);
      doc.moveTo(M, top + HEAD_H).lineTo(M + W, top + HEAD_H).lineWidth(0.8).stroke(C.borderDark);
      doc.rect(M, top, W, bottom - top).lineWidth(0.8).stroke(C.borderDark);
    };

    // Toute la semaine sur la page si possible, sinon page suivante
    const blockH = HEAD_H + P.people.length * ROW_H;
    if (y + blockH > bottomLimit() && y > M + 70) {
      doc.addPage();
      y = header(doc, P, 'Semaine par semaine (suite)');
    }
    let top = y;
    y = drawHead(y);
    for (const p of P.people) {
      if (y + ROW_H > bottomLimit()) { // équipe trop grande pour une page
        drawFrame(top, y);
        doc.addPage();
        y = header(doc, P, 'Semaine par semaine (suite)');
        top = y;
        y = drawHead(y);
      }
      doc.font('Helvetica-Bold').fontSize(7.8).fillColor(C.ink);
      doc.text(fit(doc, fullName(p), NAME_W - 9), M + 5, y + 5.5, { lineBreak: false });
      week.forEach((day, d) => {
        const x = colX[d], w = colW(d);
        if (!shown(day) || narrowCol[d]) { doc.rect(x, y, w, ROW_H).fill(C.grey); return; }
        if (P.holidays.get(day)) doc.rect(x, y, w, ROW_H).fill(tint(P.primary, 0.18));
        const s = P.shiftOf(p.id, day);
        if (!s) return;
        const px = x + 2, pw = w - 4, py = y + 1.5, ph = ROW_H - 3;
        if ((s.type || 'travail') === 'travail') {
          const color = validColor(s.color) ? s.color : null;
          if (color) { doc.rect(px, py, pw, ph).fill(tint(color, 0.13)); doc.rect(px, py, 2, ph).fill(color); }
          else doc.rect(px + 0.4, py + 0.4, pw - 0.8, ph - 0.8).lineWidth(0.8).fillAndStroke('#fff', C.free);
          const breaks = s.breaks ?? [];
          doc.font('Helvetica-Bold').fontSize(7.3).fillColor(color ? shade(color, 0.7) : C.free)
             .text(`${hhmm(s.start_time)} – ${hhmm(s.end_time)}`, px + 2, py + (breaks.length ? 2 : 4.5), { width: pw - 2, align: 'center', lineBreak: false });
          if (breaks.length) {
            const txt = breaks.length === 1
              ? `pause ${hhmm(breaks[0].start_time)}–${hhmm(breaks[0].end_time)}`
              : `${breaks.length} pauses`;
            doc.font('Helvetica').fontSize(5.6).fillColor(C.muted)
               .text(txt, px + 2, py + 9.6, { width: pw - 2, align: 'center', lineBreak: false });
          }
        } else if (s.type === 'repos') {
          doc.font('Helvetica').fontSize(6.5).fillColor(C.light).text('Repos', x, y + 6, { width: w, align: 'center', lineBreak: false });
        } else {
          doc.rect(px, py, pw, ph).fill(C.grey);
          doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.muted).text(leaveLabel(s, false), x, y + 6, { width: w, align: 'center', lineBreak: false });
        }
      });
      const min = P.totalOver(p.id, week.filter(shown));
      doc.font('Helvetica-Bold').fontSize(8).fillColor(!partial && overContract(p, min) ? C.over : C.ink)
         .text(fmtH(min), totalX, y + 5.5, { width: TOTAL_W, align: 'center', lineBreak: false });
      y += ROW_H;
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.4).stroke(C.border);
    }
    drawFrame(top, y);
    y += GAP;
  }

  // Total de la période (une étiquette par personne, jamais coupée en
  // deux), légende, réunions
  const totLabel = P.period === 'semaines'
    ? `Total du ${shortDate(P.days[0])} au ${shortDate(P.days[P.days.length - 1])} :`
    : 'Total du mois :';
  const parts = P.people.map((p) => `${clean(p.first_name)} ${fmtH(P.totalOver(p.id, P.days))}`);
  const meet = meetingsText(P);
  doc.font('Helvetica-Bold').fontSize(7.5);
  const labelW = doc.widthOfString(totLabel) + 6;
  doc.font('Helvetica');
  const placed = [];
  let lx = M + labelW, ly = 0;
  for (const part of parts) {
    const w = doc.widthOfString(part);
    if (lx > M + labelW && lx + w > M + W) { lx = M + labelW; ly += 10; }
    placed.push({ part, x: lx, dy: ly });
    lx += w + 14;
  }
  doc.fontSize(6.8);
  const need = ly + 10 + 5 + 13 + (meet ? doc.heightOfString(meet, { width: W }) : 0);
  // Le pied de page (numéro de page) reste libre en dessous
  if (y + need > doc.page.height - M - 8) { doc.addPage(); y = header(doc, P, 'Semaine par semaine (suite)'); }
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink).text(totLabel, M, y, { lineBreak: false });
  doc.font('Helvetica').fillColor(C.muted);
  for (const { part, x, dy } of placed) doc.text(part, x, y + dy, { lineBreak: false });
  y += ly + 15;
  y += legend(doc, P, M, y, W, 'En orange : semaine au-dessus du contrat.') + 2;
  if (meet) doc.font('Helvetica').fontSize(6.8).fillColor(C.muted).text(meet, M, y, { width: W });
};

/**
 * Fabrique le PDF et le renvoie en Buffer.
 * input : { layout: 'ensemble'|'semaines', period: 'semaines'|'mois', year, month (1-12),
 *           company, people, shifts (enrichis : date 'AAAA-MM-JJ', breaks, color, net_minutes),
 *           extraMinutes { userId: { jour: minutes } }, templates, meetings, filtered, editedOn }
 */
const generateSchedulePdf = (input) => new Promise((resolve, reject) => {
  try {
    const P = prepare(input);
    const doc = newDoc(input.layout === 'ensemble' ? 'landscape' : 'portrait');
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.info.Title = `Planning de ${MONTHS[input.month - 1]} ${input.year}`;
    if (input.layout === 'ensemble') drawOverview(doc, P);
    else drawWeeks(doc, P);
    footers(doc);
    doc.end();
  } catch (err) {
    reject(err);
  }
});

module.exports = { generateSchedulePdf, periodDays, MONTHS };
