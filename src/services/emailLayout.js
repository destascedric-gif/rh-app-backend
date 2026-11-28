// Mise en page commune des e-mails envoyés aux utilisateurs (invitation, mot
// de passe oublié, congés), aux couleurs d'Orgaly (28 nov. 2026) : logo
// (triangle blanc sur carré bleu), bleu #3457D5, polices simples. En tableaux
// et styles en ligne : c'est ce que les messageries (Gmail, Outlook…) lisent
// le mieux. Tout texte saisi par un utilisateur doit déjà être échappé
// (src/utils/html.js) avant d'arriver ici.
const BLUE = '#3457D5';
const NIGHT = '#1A2238';
const LOGO_URL = 'https://www.myorgaly.fr/apple-touch-icon.png';
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// bodyHtml : paragraphes déjà prêts ; button : { label, url } facultatif ;
// note : petite phrase grise sous le bouton (validité du lien…)
const brandedEmail = ({ title, bodyHtml, button, note }) => `
<!DOCTYPE html>
<html lang="fr">
<body style="margin:0;padding:0;background:#F4F5F8">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F5F8;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
        <tr><td style="padding:0 4px 16px">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle"><img src="${LOGO_URL}" width="36" height="36" alt="" style="display:block;border:0;border-radius:9px"></td>
            <td style="vertical-align:middle;padding-left:10px;font-family:${FONT};font-size:20px;font-weight:700;color:${NIGHT}">Orgaly</td>
          </tr></table>
        </td></tr>
        <tr><td style="background:#FFFFFF;border-radius:14px;padding:28px 28px 24px;font-family:${FONT};font-size:15px;line-height:1.55;color:#2B3245">
          <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:${NIGHT}">${title}</h1>
          ${bodyHtml}
          ${button ? `
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 6px"><tr>
            <td style="background:${BLUE};border-radius:8px">
              <a href="${button.url}" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none">${button.label}</a>
            </td>
          </tr></table>` : ''}
          ${note ? `<p style="margin:14px 0 0;font-size:13px;color:#7A8194">${note}</p>` : ''}
        </td></tr>
        <tr><td style="padding:16px 6px 0;font-family:${FONT};font-size:12px;line-height:1.5;color:#8A90A2;text-align:center">
          Orgaly · la gestion d'équipe simple, même sans service RH<br>
          <a href="https://www.myorgaly.fr" style="color:#8A90A2">myorgaly.fr</a> · contact@myorgaly.fr
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

// Petit tableau « libellé : valeur » (valeurs déjà échappées)
const detailsTable = (rows) => `
  <table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 4px;border-collapse:collapse">
    ${rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([label, value]) => `
    <tr>
      <td style="padding:5px 18px 5px 0;color:#7A8194;vertical-align:top">${label}</td>
      <td style="padding:5px 0;color:#2B3245"><strong>${value}</strong></td>
    </tr>`).join('')}
  </table>`;

module.exports = { brandedEmail, detailsTable };
