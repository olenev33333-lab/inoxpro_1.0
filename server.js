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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(helmet());
app.use(express.json({limit:'2mb'}));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('tiny'));

const allowed = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowed.includes('*') || allowed.includes(origin)) return cb(null, true);
    return cb(new Error('Not allowed by CORS'), false);
  }
}));

// Static
app.use('/', express.static(path.join(__dirname, 'src', 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// DB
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

// Ensure default admin
const adminUser = process.env.ADMIN_USER || 'admin';
const adminPassHash = process.env.ADMIN_PASS_HASH || '';
if (adminPassHash) {
  const existing = db.prepare('SELECT username FROM admins WHERE username = ?').get(adminUser);
  if (!existing) {
    db.prepare('INSERT INTO admins (username, pass_hash) VALUES (?, ?)').run(adminUser, adminPassHash);
    console.log('Admin user created:', adminUser);
  }
}

// SMTP transport (optional)
let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

// Basic auth middleware
function auth(req, res, next) {
  const hdr = req.headers.authorization || '';
  const token = hdr.split(' ')[1] || '';
  if (!token) return res.status(401).json({ error: 'auth_required' });
  const b = Buffer.from(token, 'base64').toString('utf8');
  const [u,p] = b.split(':');
  const row = db.prepare('SELECT * FROM admins WHERE username = ?').get(u);
  if (!row) return res.status(403).json({ error: 'bad_credentials' });
  if (!bcrypt.compareSync(p, row.pass_hash)) return res.status(403).json({ error: 'bad_credentials' });
  req.user = u;
  next();
}

// Uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, 'uploads')),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, nanoid() + ext);
  }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

app.post('/api/upload', auth, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  const url = '/uploads/' + req.file.filename;
  res.json({ ok: true, url });
});

// Leads
app.post('/api/leads', (req, res) => {
  const { name='', phone='', email='', segment='', comment='' } = req.body || {};
  const id = nanoid();
  const created_at = new Date().toISOString();
  db.prepare('INSERT INTO leads (id, name, phone, email, segment, comment, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, name.trim(), phone.trim(), email.trim(), segment.trim(), comment.trim(), created_at);
  if (transporter) {
    transporter.sendMail({
      from: `Инокс Про <${process.env.SMTP_USER||'no-reply@example.ru'}>`,
      to: process.env.SMTP_USER,
      subject: `Новая заявка №${id}`,
      text: `Имя: ${name}
Телефон: ${phone}
Email: ${email}
Тип: ${segment}
Комментарий: ${comment}`
    }).catch(()=>{});
  }
  res.json({ ok: true, id });
});

app.get('/api/leads', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM leads ORDER BY created_at DESC LIMIT 1000').all();
  res.json(rows);
});

// SKUs
app.get('/api/skus', (req,res) => {
  const rows = db.prepare('SELECT id,title,slug,description,specs,category,image,price,active FROM skus WHERE active = 1 ORDER BY created_at DESC').all();
  res.json(rows);
});
app.get('/api/skus/all', auth, (req,res) => {
  const rows = db.prepare('SELECT * FROM skus ORDER BY created_at DESC').all();
  res.json(rows);
});
app.post('/api/skus', auth, (req,res) => {
  const { title, slug, description='', specs='', category='', image='', price, active=1 } = req.body || {};
  if (!title || !price) return res.status(400).json({ error: 'missing_fields' });
  const id = nanoid();
  const created_at = new Date().toISOString();
  db.prepare('INSERT INTO skus (id,title,slug,description,specs,category,image,price,active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, title, slug||null, description, specs, category, image, Number(price), Number(active), created_at);
  res.json({ ok:true, id });
});
app.put('/api/skus/:id', auth, (req,res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT * FROM skus WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const { title=row.title, slug=row.slug, description=row.description, specs=row.specs, category=row.category, image=row.image, price=row.price, active=row.active } = req.body || {};
  db.prepare('UPDATE skus SET title=?, slug=?, description=?, specs=?, category=?, image=?, price=?, active=? WHERE id=?')
    .run(title, slug, description, specs, category, image, Number(price), Number(active), id);
  res.json({ ok:true });
});
app.delete('/api/skus/:id', auth, (req,res) => {
  db.prepare('DELETE FROM skus WHERE id = ?').run(req.params.id);
  res.json({ ok:true });
});

// Admin page
app.get('/admin', (req,res) => {
  res.sendFile(path.join(__dirname, 'src', 'public', 'admin.html'));
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => console.log('Server running on http://localhost:'+port));
