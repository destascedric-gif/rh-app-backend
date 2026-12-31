const { buildXlsx } = require('../utils/xlsx');

// ─────────────────────────────────────────────
// FICHIERS D'IMPORT POUR SILAE (31 déc. 2026)
// Trois fichiers Excel, un par écran de saisie de Silae, aux colonnes
// identiques aux modèles donnés par le comptable de SAS LLDB (titres recopiés
// au caractère près, retours à la ligne compris : ne pas les « corriger »).
// Ils s'ajoutent au récap PDF + Excel, qui reste la référence lisible.
//
// Les absences (congés, maladie…) ne sont dans aucun de ces trois fichiers :
// le comptable les lit dans le récap.
//
// Tout part de l'objet du récap (computeRecap) : une version déjà envoyée se
// régénère donc à l'identique depuis sa copie.
// ─────────────────────────────────────────────

// Types de prime ↔ colonnes du fichier « Variables de paie »
const SILAE_PRIMES = [
  { code: 'excep',      column: 'Excep',      label: 'Prime exceptionnelle' },
  { code: 'assiduite',  column: 'Assiduité',  label: 'Prime d\'assiduité' },
  { code: 'anciennete', column: 'Ancienneté', label: 'Prime d\'ancienneté' },
  { code: 'carburant',  column: 'T_Carbu',    label: 'Carburant' },
  { code: 'transport',  column: 'TRANSPORT',  label: 'Transport' },
  { code: 'vehicule',   column: 'Véhicule',   label: 'Véhicule' },
  { code: 'precarite',  column: 'PRECARITE',  label: 'Prime de précarité (fin de CDD)' },
  { code: 'ppv',        column: 'PPV_MT',     label: 'Prime de partage de la valeur' },
];
const SILAE_CODES = SILAE_PRIMES.map((p) => p.code);
const columnOf = (code) => SILAE_PRIMES.find((p) => p.code === code)?.column ?? null;

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((s, n) => s + (Number(n) || 0), 0));

// Heures normales : la durée du CONTRAT ramenée au mois (35 h → 151,67 ;
// 24 h → 104), comme Silae les remplit lui-même. Surtout pas les heures du
// planning : elles changeraient le salaire de base. Laissées vides quand le
// calcul de Silae n'est pas connu (entrée ou sortie en cours de mois, contrat
// de plus de 35 h) plutôt que d'écraser sa valeur par une supposition.
const normalHours = (e) => {
  const weekly = Number(e.weeklyHours) || 0;
  if (!weekly || weekly > 35 || e.entry || e.exit) return null;
  return round2((weekly * 52) / 12);
};

// '2026-12-31' → '31122026' (format demandé par Silae)
const jjmmaaaa = (d) => `${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(0, 4)}`;

const itemsOf = (e, kind) => e.items.filter((i) => i.kind === kind);
const amountOf = (items) => sum(items.map((i) => i.amount)) || null;

// Un fichier = des colonnes [titre, valeur(salarié), largeur, sans total ?]
const FILES = {
  heures: {
    label: 'Heures',
    // Gérant payé au fixe (fixedPay) : pas de ligne, ses heures au planning ne
    // changent pas sa paie ; ses primes et acomptes sont dans les deux autres
    includes: (e) => !e.fixedPay,
    columns: () => [
      ['Heures\nnormales', normalHours, 10],
      // Heures complémentaires : +10 % et +25 % réunies, en attendant la
      // règle du comptable (« HC non exonérées » et « HS 100 » restent vides)
      ['HC', (e) => sum([e.complementary.low, e.complementary.high]) || null, 8],
      ['HC non\nexonérées', () => null, 11],
      ['HS 25', (e, r) => (r.tier1 === 25 && e.overtime.tier1) || null, 8],
      ['HS 50', (e, r) => (r.tier2 === 50 && e.overtime.tier2) || null, 8],
      ['HS 100', () => null, 8],
    ],
  },
  acomptes: {
    label: 'Acomptes',
    columns: (data) => {
      const month = `${data.month.slice(5, 7)}/${data.month.slice(0, 4)}`;
      return [
        [month, (e) => amountOf(itemsOf(e, 'acompte')), 10],
        [`Libellé ${month}`, (e) => {
          const list = itemsOf(e, 'acompte');
          return list.length ? (list.map((i) => i.note).filter(Boolean).join(' ; ') || 'Acompte') : null;
        }, 26],
      ];
    },
  },
  variables: {
    label: 'Variables de paie',
    columns: () => {
      const prime = (code) => [columnOf(code), (e) => amountOf(itemsOf(e, 'prime').filter((i) => i.silaeCode === code)), 12];
      return [
        prime('carburant'),
        ['NbTicket', (e) => sum(itemsOf(e, 'tickets').map((i) => i.quantity)) || null, 10],
        prime('precarite'), prime('transport'), prime('excep'), prime('assiduite'),
        prime('anciennete'), prime('vehicule'), prime('ppv'),
        // Une seule date par salarié : la dernière s'il y a plusieurs versements
        ['PPV_DateCumul jjmmaaaa', (e) => {
          const dates = itemsOf(e, 'prime').filter((i) => i.silaeCode === 'ppv' && i.date).map((i) => i.date).sort();
          return dates.length ? jjmmaaaa(dates[dates.length - 1]) : null;
        }, 26, true],
      ];
    },
  },
};
const FILE_KEYS = Object.keys(FILES);

// Lignes d'un fichier : les salariés que Silae peut reconnaître
const rowsOf = (data, key) => data.employees
  .filter((e) => e.matricule && (FILES[key].includes?.(e) ?? true));

const buildSilaeXlsx = (data, key) => {
  const columns = FILES[key].columns(data);
  const cell = (v) => {
    if (v === null || v === undefined) return { v: '', s: 'text' };
    return { v, s: typeof v === 'number' ? 'num' : 'text' };
  };
  const people = rowsOf(data, key);
  const values = people.map((e) => columns.map(([, value]) => value(e, data.rates)));
  const rows = [
    ['Matricule', 'Salarié', ...columns.map(([title]) => title)].map((v) => ({ v, s: 'header' })),
    ...people.map((e, i) => [
      { v: e.matricule, s: 'text' },
      { v: `${e.lastName.toUpperCase()} ${e.firstName}`, s: 'text' },
      ...values[i].map(cell),
    ]),
    // Ligne « Totaux », comme dans les modèles
    [
      { v: '', s: 'totalText' }, { v: 'Totaux', s: 'totalText' },
      ...columns.map(([, , , noTotal], c) => (noTotal
        ? { v: '', s: 'totalText' }
        : { v: sum(values.map((row) => (typeof row[c] === 'number' ? row[c] : 0))), s: 'totalNum' })),
    ],
  ];
  return buildXlsx(
    [{ name: 'Feuil1', columns: [12, 26, ...columns.map(([, , width]) => width)], rows, rowHeights: { 0: 30 } }],
    { sharedStrings: true }
  );
};

// Un fichier où tout est vide ne sert à rien : pas joint au mail
const isFilled = (data, key) => {
  const columns = FILES[key].columns(data);
  return rowsOf(data, key).some((e) => columns.some(([, value]) => value(e, data.rates) !== null));
};

const silaeFileName = (data, key) => `Silae-${key}-${data.month}`;

// Fichiers du mois : [{ key, label, attached }], ou null si l'entreprise n'a
// pas la fonction. attached = joint au mail : les fichiers remplis et, pour
// une version corrigée, ceux qui l'étaient dans la précédente (une ligne
// supprimée doit partir aussi).
const silaeFiles = (data, previous = null) => (data.silae
  ? FILE_KEYS.map((key) => ({
    key, label: FILES[key].label,
    attached: isFilled(data, key) || Boolean(previous?.silae && isFilled(previous, key)),
  }))
  : null);

const silaeAttachments = (data, previous = null) => (silaeFiles(data, previous) ?? [])
  .filter((f) => f.attached)
  .map(({ key }) => ({ name: `${silaeFileName(data, key)}.xlsx`, content: buildSilaeXlsx(data, key) }));

// Points à vérifier avant l'envoi, propres à Silae
const silaeAlerts = (employees, rates) => {
  const alerts = [];
  for (const e of employees) {
    const name = `${e.firstName} ${e.lastName}`;
    if (!e.matricule) {
      alerts.push({ kind: 'silae_matricule', userId: e.id, text: `Il manque le matricule de ${name} : cette personne ne sera pas dans les fichiers Silae.` });
      continue;
    }
    for (const i of itemsOf(e, 'prime')) {
      if (!columnOf(i.silaeCode)) {
        alerts.push({ kind: 'silae_prime', userId: e.id, text: `« ${i.label || 'Prime'} » de ${name} n'a pas de type Silae : elle sera seulement dans le récap.` });
      }
    }
  }
  const wrongRate = (rates.tier1 !== 25 && employees.some((e) => e.overtime.tier1))
    || (rates.tier2 !== 50 && employees.some((e) => e.overtime.tier2));
  if (wrongRate) {
    alerts.push({ kind: 'silae_rates', text: `Vos heures supplémentaires sont payées à +${rates.tier1} % et +${rates.tier2} % : les fichiers Silae n'ont que des colonnes à 25 et 50 %. Votre comptable prendra les autres dans le récap.` });
  }
  return alerts;
};

module.exports = {
  SILAE_PRIMES, SILAE_CODES, FILE_KEYS, columnOf,
  buildSilaeXlsx, silaeFiles, silaeAttachments, silaeAlerts, silaeFileName,
};
