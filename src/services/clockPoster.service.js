const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');

// ─────────────────────────────────────────────────────────────
// AFFICHE DU POINTAGE (6 déc. 2026) : A4 portrait à imprimer et à coller
// près de la caisse. Le QR est dessiné en carrés (net à l'impression).
// ─────────────────────────────────────────────────────────────

const BLUE = '#3457D5';
const INK = '#1C1A17';
const LIGHT = '#8A8072';
const BORDER = '#E8E1D6';

// Logo Orgaly (comme BrandMark du site) : trois points reliés en triangle,
// blancs sur un carré bleu arrondi
const logo = (doc, x, y, size) => {
  doc.roundedRect(x, y, size, size, size * 0.22).fill(BLUE);
  const k = (size * 0.78) / 30; // dessin de 30 unités (9 → 39), un peu de marge
  const ox = x + size * 0.11 - 9 * k;
  const oy = y + size * 0.11 - 8.5 * k;
  const pt = (px, py) => [ox + px * k, oy + py * k];
  const [a, b, c] = [pt(24, 16), pt(15, 30), pt(33, 30)];
  doc.save().lineWidth(2.5 * k).strokeColor('#FFFFFF')
     .moveTo(...a).lineTo(...b).lineTo(...c).closePath().stroke().restore();
  for (const p of [a, b, c]) doc.circle(p[0], p[1], 4.4 * k).fill('#FFFFFF');
};

const drawQr = (doc, text, x, y, size) => {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const cell = size / n;
  doc.save();
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      // léger débord pour éviter les fines lignes blanches entre carrés
      if (qr.modules.get(r, c)) doc.rect(x + c * cell, y + r * cell, cell + 0.15, cell + 0.15).fill(INK);
    }
  }
  doc.restore();
};

// { companyName, siteName (null avec un seul magasin), url, createdOn : date du code, pauseScan }
// Version simple (demande de Cédric, 6 déc.) : seulement les étapes pour
// scanner. La phrase « jamais votre position » est sur l'écran du téléphone.
const generateClockPoster = ({ companyName, siteName, url, createdOn, pauseScan = false }) => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: 'Affiche de pointage', Author: 'Orgaly' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);

  const W = doc.page.width; // 595
  const H = doc.page.height; // 842
  const M = 48;

  // Bandeau bleu
  doc.rect(0, 0, W, 140).fill(BLUE);
  doc.font('Helvetica-Bold').fontSize(44).fillColor('#FFFFFF')
     .text('Pointez ici', M, 36, { width: W - 2 * M, align: 'center' });
  doc.font('Helvetica').fontSize(18).fillColor('#DCE3FA')
     .text(pauseScan ? 'Arrivée, pause et départ' : 'Arrivée et départ', M, 92, { width: W - 2 * M, align: 'center' });

  // Entreprise et magasin
  const place = siteName ? `${companyName} - ${siteName}` : companyName;
  doc.font('Helvetica-Bold').fontSize(18).fillColor(INK)
     .text(place, M, 170, { width: W - 2 * M, align: 'center', lineBreak: false, ellipsis: true });

  // QR dans un cadre
  const qrSize = 320;
  const frame = qrSize + 48;
  const fx = (W - frame) / 2;
  const fy = 208;
  doc.roundedRect(fx, fy, frame, frame, 24).lineWidth(3).fillAndStroke('#FFFFFF', BLUE);
  drawQr(doc, url, fx + 24, fy + 24, qrSize);

  // Les 3 étapes
  const steps = [
    ['1', 'Ouvrez l\'appareil photo de votre téléphone.'],
    ['2', 'Visez ce code.'],
    ['3', 'Touchez le lien qui apparaît : c\'est noté.'],
  ];
  let sy = fy + frame + 40;
  const sx = 124;
  for (const [n, text] of steps) {
    doc.circle(sx, sy + 10, 15).fill(BLUE);
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#FFFFFF').text(n, sx - 15, sy + 4, { width: 30, align: 'center' });
    doc.font('Helvetica').fontSize(17).fillColor(INK).text(text, sx + 28, sy + 1, { width: W - sx - 28 - M });
    sy += 44;
  }

  // Pied de page : logo et date du QR (pour reconnaître la bonne affiche
  // après « Changer le QR »)
  doc.moveTo(M, H - 34).lineTo(W - M, H - 34).lineWidth(0.6).stroke(BORDER);
  logo(doc, M, H - 26, 14);
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text('Orgaly', M + 20, H - 23, { lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor(LIGHT)
     .text(`QR du ${createdOn}`, M, H - 23, { width: W - 2 * M, align: 'right', lineBreak: false });

  doc.end();
});

module.exports = { generateClockPoster };
