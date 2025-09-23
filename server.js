import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import multer from 'multer';
import { nanoid } from 'nanoid';
import nodemailer from 'nodemailer';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(helmet());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('tiny'));

const allowed = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowed.includes('*') || allowed.includes(origin)) return cb(null, true);
    return cb(new Error('Not allowed by CORS'), false);
  }
}));

// статика
app.use('/', express.static(path.join(__dirname, 'src', 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// БД
const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY,
    name TEXT,
    phone TEXT,
    email TEXT,
    segment TEXT,
    comment TEXT,
    created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS skus (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    slug TEXT UNIQUE,
    description TEXT,
    specs TEXT,
    category TEXT,
    image TEXT,
    price INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS admins (
    username TEXT PRIMARY KEY,
    pass_hash TEXT NOT NULL
  );
`);

// дефолтный админ из .env
const adminUser = process.env.ADMIN_USER || 'admin';
const adminPassHash = process.env.ADMIN_PASS_HASH || '';
if (adminPassHash) {
  const exists = db.prepare('SELECT 1 FROM admins WHERE username=?').get(adminUser);
  if (!exists) {
    db.prepare('INSERT INTO admins (username, pass_hash) VALUES (?, ?)').run(adminUser, adminPassHash);
    console.log('Admin user created:', adminUser);
  }
}

// SMTP (опционально)
let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

// ====== Токены для админки (форма логина) ======
const SECRET = process.env.SESSION_SECRET || 'changeme';
function signToken(payload, ttlSec = 60 * 60 * 12) { // 12h
  const data = { ...payload, exp: Math.floor(Date.now()/1000) + ttlSec };
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token) {
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  const check = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig !== check) return null;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (!data.exp || data.exp < Math.floor(Date.now()/1000)) return null;
  return data;
}
function basicOk(req) {
  const hdr = req.headers.authorization || '';
  const token = hdr.split(' ')[1] || '';
  if (!token) return null;
  const [u, p] = Buffer.from(token, 'base64').toString('utf8').split(':');
  const row = db.prepare('SELECT * FROM admins WHERE username=?').get(u);
  if (!row) return null;
  if (!bcrypt.compareSync(p, row.pass_hash)) return null;
  return u;
}
function authAny(req, res, next) {
  const hdr = req.headers.authorization || '';
  if (hdr.startsWith('Bearer ')) {
    const data = verifyToken(hdr.slice(7));
    if (data && data.u) { req.user = data.u; return next(); }
    return res.status(401).json({ error: 'bad_token' });
  }
  const u = basicOk(req);
  if (u) { req.user = u; return next(); }
  return res.status(401).json({ error: 'auth_required' });
}

// ====== Загрузка файлов ======
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, 'uploads')),
  filename: (req, file, cb) => cb(null, nanoid() + path.extname(file.originalname).toLowerCase())
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

// ====== Публичные маршруты ======
app.post('/api/leads', (req, res) => {
  const { name='', phone='', email='', segment='', comment='' } = req.body || {};
  const id = nanoid();
  const created_at = new Date().toISOString();
  db.prepare('INSERT INTO leads (id,name,phone,email,segment,comment,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, name.trim(), phone.trim(), email.trim(), segment.trim(), comment.trim(), created_at);
  if (transporter) {
    transporter.sendMail({
      from: `Инокс Про <${process.env.SMTP_USER||'no-reply@example.ru'}>`,
      to: process.env.SMTP_USER,
      subject: `Новая заявка №${id}`,
      text: `Имя: ${name}\nТелефон: ${phone}\nEmail: ${email}\nТип: ${segment}\nКомментарий: ${comment}`
    }).catch(()=>{});
  }
  res.json({ ok: true, id });
});
app.get('/api/skus', (req,res) => {
  const rows = db.prepare('SELECT id,title,slug,description,specs,category,image,price,active FROM skus WHERE active=1 ORDER BY created_at DESC').all();
  res.json(rows);
});

// ====== Логин и защищенные маршруты ======
app.post('/api/login', (req, res) => {
  const { username='', password='' } = req.body || {};
  const row = db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  if (!row || !bcrypt.compareSync(password, row.pass_hash)) return res.status(403).json({ error: 'bad_credentials' });
  res.json({ ok: true, token: signToken({ u: username }) });
});

app.get('/api/leads', authAny, (req, res) => {
  const rows = db.prepare('SELECT * FROM leads ORDER BY created_at DESC LIMIT 1000').all();
  res.json(rows);
});
app.get('/api/skus/all', authAny, (req,res) => {
  const rows = db.prepare('SELECT * FROM skus ORDER BY created_at DESC').all();
  res.json(rows);
});
app.post('/api/skus', authAny, (req,res) => {
  const { title, slug, description='', specs='', category='', image='', price, active=1 } = req.body || {};
  if (!title || !price) return res.status(400).json({ error: 'missing_fields' });
  const id = nanoid();
  const created_at = new Date().toISOString();
  db.prepare('INSERT INTO skus (id,title,slug,description,specs,category,image,price,active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, title, slug||null, description, specs, category, image, Number(price), Number(active), created_at);
  res.json({ ok:true, id });
});
app.put('/api/skus/:id', authAny, (req,res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT * FROM skus WHERE id=?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const { title=row.title, slug=row.slug, description=row.description, specs=row.specs, category=row.category, image=row.image, price=row.price, active=row.active } = req.body || {};
  db.prepare('UPDATE skus SET title=?,slug=?,description=?,specs=?,category=?,image=?,price=?,active=? WHERE id=?')
    .run(title, slug, description, specs, category, image, Number(price), Number(active), id);
  res.json({ ok:true });
});
app.delete('/api/skus/:id', authAny, (req,res) => {
  db.prepare('DELETE FROM skus WHERE id=?').run(req.params.id);
  res.json({ ok:true });
});
app.post('/api/upload', authAny, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  res.json({ ok:true, url: '/uploads/' + req.file.filename });
});

// страница админки
app.get('/admin', (req,res) => {
  res.sendFile(path.join(__dirname, 'src', 'public', 'admin.html'));
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => console.log('Server running on http://localhost:'+port));


