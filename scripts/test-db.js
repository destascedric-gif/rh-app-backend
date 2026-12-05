// Base d'essai LOCALE (audit du 28 nov. 2026) : un vrai PostgreSQL 18 qui
// tourne sur l'ordinateur, sans droits d'administrateur, pour que les
// serveurs d'essai (.claude/run-backend-test*.cmd) ne touchent plus jamais
// la base du site en ligne. Elle ne contient que la démo (fausses données)
// et un compte propriétaire d'essai.
//
//   node scripts/test-db.js            → démarre la base (la crée au besoin) et reste ouverte
//   node scripts/test-db.js --ensure   → la démarre en arrière-plan si besoin, puis rend la main
//   node scripts/test-db.js --reset    → efface la base d'essai et la recrée de zéro
//   node scripts/test-db.js --stop     → l'arrête
//
// Programme PostgreSQL et données : C:\Users\<nom>\.orgaly-base-essai (hors
// OneDrive et hors AppData : ~100 Mo de programmes, propres à chaque ordinateur). Installé
// tout seul au premier lancement (paquet npm embedded-postgres).
// Adresse : postgresql://orgaly:essai-local@localhost:5433/orgaly_essai
// (accessible seulement depuis l'ordinateur lui-même).
// Connexions d'essai : celles de la démo (Identifiants/demo-identifiants.txt) ;
// propriétaire d'essai : contact@myorgaly.fr / Pilotage-essai-2026! (cette base seulement).
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { Client } = require('pg');

// Dans le dossier de l'utilisateur, PAS dans AppData : l'appli Claude redirige
// en coulisse les fichiers écrits dans AppData, ce qui empêche PostgreSQL de
// créer sa base (« could not rename file … Improper link », vu le 28 nov. 2026).
// Pas dans OneDrive non plus (synchronisation inutile, fichiers verrouillés).
const ROOT = path.join(require('os').homedir(), '.orgaly-base-essai');
const TOOL = path.join(ROOT, 'outil');
const DATA = path.join(ROOT, 'donnees');
const READY = path.join(ROOT, 'prete.txt'); // écrit quand la création est allée au bout
const PORT = 5433;
const USER = 'orgaly';
const PASSWORD = 'essai-local';
const DB = 'orgaly_essai';
// Base locale de fausses données, joignable seulement depuis l'ordinateur :
// ce mot de passe d'essai n'est PAS celui du vrai pilotage
const OWNER_TEST_PASSWORD = 'Pilotage-essai-2026!';
const PKG = 'embedded-postgres@18.7.0-beta.19'; // même version majeure que le site en ligne (18)
const URL_ESSAI = `postgresql://${USER}:${PASSWORD}@localhost:${PORT}/${DB}`;
const BACKEND = path.join(__dirname, '..');
const MODELS = path.join(BACKEND, 'src', 'models');

const log = (m) => console.log(`[base d'essai] ${m}`);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const canConnect = async (database = DB) => {
  const c = new Client({ connectionString: `postgresql://${USER}:${PASSWORD}@localhost:${PORT}/${database}`, connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.end(); return true; } catch { return false; }
};

const installTool = () => {
  if (fs.existsSync(path.join(TOOL, 'node_modules', 'embedded-postgres'))) return;
  log('première fois sur cet ordinateur : installation de PostgreSQL (~100 Mo)…');
  fs.mkdirSync(TOOL, { recursive: true });
  const pj = path.join(TOOL, 'package.json');
  if (!fs.existsSync(pj)) fs.writeFileSync(pj, '{"name":"orgaly-base-essai","private":true}\n');
  const npm = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  // --cpu=x64 : il n'existe pas de version ARM ; Windows ARM fait tourner la version x64
  const r = spawnSync(`"${npm}"`, ['install', PKG, '--no-audit', '--no-fund', '--cpu=x64', '--os=win32',
    '--cache', `"${path.join(ROOT, 'npm-cache')}"`], { cwd: TOOL, stdio: 'inherit', shell: true });
  if (r.status !== 0) throw new Error('installation de PostgreSQL impossible');
};

const loadEmbedded = async () => {
  const entry = path.join(TOOL, 'node_modules', 'embedded-postgres', 'dist', 'index.js');
  return (await import(pathToFileURL(entry).href)).default;
};

const pgCtl = () => path.join(TOOL, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin', 'pg_ctl.exe');

// Applique les fichiers src/models/*.schema.sql (schema.sql d'abord) ; un
// fichier qui dépend d'un autre pas encore appliqué est retenté au tour suivant.
const applySchema = async (client) => {
  let pending = fs.readdirSync(MODELS).filter((f) => f.endsWith('.sql'))
    .sort((a, b) => (a === 'schema.sql' ? -1 : b === 'schema.sql' ? 1 : a.localeCompare(b)));
  for (let pass = 1; pending.length && pass <= 6; pass += 1) {
    const failed = [];
    for (const f of pending) {
      try {
        await client.query('BEGIN');
        await client.query(fs.readFileSync(path.join(MODELS, f), 'utf8'));
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        failed.push(f);
        if (pass === 6) log(`ERREUR ${f} : ${err.message}`);
      }
    }
    pending = failed;
  }
  if (pending.length) throw new Error(`structure incomplète : ${pending.join(', ')}`);
};

const fillDatabase = async () => {
  const client = new Client({ connectionString: URL_ESSAI });
  await client.connect();
  try {
    log('création des tables…');
    await applySchema(client);
    // Comme sur le site en ligne (comparé le 28 nov. 2026) : type de congé et
    // statut en texte, pas en liste fermée comme dans leaves.schema.sql
    await client.query(`
      ALTER TABLE leave_balances ALTER COLUMN leave_type TYPE VARCHAR(50);
      ALTER TABLE leave_requests ALTER COLUMN leave_type TYPE VARCHAR(50);
      ALTER TABLE leave_requests ALTER COLUMN status DROP DEFAULT;
      ALTER TABLE leave_requests ALTER COLUMN status TYPE VARCHAR(20);
      ALTER TABLE leave_requests ALTER COLUMN status SET DEFAULT 'en_attente';
    `);
  } finally {
    await client.end();
  }
  log('création de la démo…');
  const r = spawnSync(process.execPath, [path.join(__dirname, 'demo-seed.js')], {
    cwd: BACKEND, stdio: 'inherit', env: { ...process.env, DATABASE_URL: URL_ESSAI },
  });
  if (r.status !== 0) throw new Error('création de la démo impossible');

  const c2 = new Client({ connectionString: URL_ESSAI });
  await c2.connect();
  try {
    // Comme sur le site en ligne : la démo a l'option IA
    await c2.query("UPDATE company SET ai_planning_enabled = TRUE WHERE name LIKE '%(démo)'");
    // Paie sur demande (2 déc. 2026) : la démo garde la paie
    await c2.query("UPDATE company SET payroll_enabled = TRUE WHERE name LIKE '%(démo)'");
    // Multi-magasins (5 déc. 2026) : la démo a la fonction (choix de Cédric)
    await c2.query("UPDATE company SET multi_site_enabled = TRUE WHERE name LIKE '%(démo)'");
    // Propriétaire d'essai : mot de passe d'essai propre à cette base locale
    // (jamais celui du vrai pilotage), pour tester la page de pilotage
    const hash = await require('bcryptjs').hash(OWNER_TEST_PASSWORD, 12);
    await c2.query(
      `INSERT INTO platform_owners (email, name, password_hash) VALUES ('contact@myorgaly.fr', 'Cédric', $1)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash]
    );
    log(`propriétaire d'essai : contact@myorgaly.fr / ${OWNER_TEST_PASSWORD}`);
  } finally {
    await c2.end();
  }
};

const run = async ({ reset }) => {
  installTool();
  const EmbeddedPostgres = await loadEmbedded();
  // Création interrompue (pas de marque « prête ») ou --reset : on repart de zéro
  if ((reset || !fs.existsSync(READY)) && fs.existsSync(DATA)) {
    log('effacement de l\'ancienne base d\'essai…');
    spawnSync(pgCtl(), ['-D', DATA, 'stop', '-m', 'fast'], { stdio: 'ignore' });
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.rmSync(READY, { force: true });
  }
  if (await canConnect('postgres')) {
    log(`déjà en marche : ${URL_ESSAI}`);
    setInterval(() => {}, 1 << 30); // reste ouvert (aperçu « base-essai »)
    return;
  }
  const firstRun = !fs.existsSync(path.join(DATA, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: DATA, port: PORT, user: USER, password: PASSWORD, persistent: true,
    // UTF-8 comme le site en ligne (sinon Windows choisit WIN1252 et refuse
    // les flèches et accents de certains fichiers de structure)
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=localhost'],
    onLog: () => {},
    onError: (e) => log(String(e?.message || e)),
  });
  if (firstRun) {
    log('création de la base d\'essai…');
    await pg.initialise();
  }
  await pg.start();
  if (firstRun) {
    await pg.createDatabase(DB);
    await fillDatabase();
    fs.writeFileSync(READY, `Base d'essai créée le ${new Date().toLocaleString('fr-FR')}\n`);
  }
  log(`prête : ${URL_ESSAI}`);
};

const ensure = async () => {
  if (fs.existsSync(READY) && await canConnect()) { log('déjà en marche'); return; }
  if (!(await canConnect('postgres'))) { // sinon : création déjà en cours, on attend
    installTool();
    log('démarrage en arrière-plan…');
    const child = spawn(process.execPath, [__filename], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  }
  for (let i = 0; i < 240; i += 1) { // jusqu'à 2 minutes (création complète la première fois)
    await sleep(500);
    // « prête.txt » n'est écrit qu'une fois la démo et le propriétaire créés
    if (fs.existsSync(READY) && await canConnect()) { log('prête'); return; }
  }
  throw new Error('la base d\'essai n\'a pas démarré (lancer « node scripts/test-db.js » pour voir le détail)');
};

const stop = () => {
  if (!fs.existsSync(pgCtl())) { log('pas installée sur cet ordinateur'); return; }
  const r = spawnSync(pgCtl(), ['-D', DATA, 'stop', '-m', 'fast'], { stdio: 'inherit' });
  log(r.status === 0 ? 'arrêtée' : 'n\'était pas en marche');
};

const args = process.argv.slice(2);
(async () => {
  if (args.includes('--stop')) return stop();
  if (args.includes('--ensure')) return ensure();
  return run({ reset: args.includes('--reset') });
})().catch((err) => { console.error(`[base d'essai] ${err.message}`); process.exit(1); });
