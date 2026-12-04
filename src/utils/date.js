// Convertit un objet Date en chaîne 'YYYY-MM-DD' à partir de ses composantes
// LOCALES (getFullYear/getMonth/getDate), pas de toISOString() (UTC).
// Nécessaire car le driver pg construit les colonnes DATE en heure locale :
// repasser par toISOString() décale la date d'un jour dès que le serveur
// tourne dans un fuseau horaire en avance sur UTC (ex. Europe/Paris).
const toLocalDateString = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// Date en français avec « 1er » pour le premier jour du mois (« 1er janvier »,
// pas « 1 janvier » ; 4 déc. 2026). Comme toLocaleDateString('fr-FR', options) ;
// seules les dates dont le mois est en lettres sont retouchées.
const frDate = (d, options = {}) => {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return date.toLocaleDateString('fr-FR', options);
  const monthInLetters = options.month === 'long' || options.month === 'short';
  return new Intl.DateTimeFormat('fr-FR', options)
    .formatToParts(date)
    .map((p) => {
      if (p.type !== 'day' || !monthInLetters) return p.value;
      return Number(p.value) === 1 ? '1er' : String(Number(p.value));
    })
    .join('');
};

module.exports = { toLocalDateString, frDate };
