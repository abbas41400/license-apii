const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const app = express();

app.use(express.json());

// ====================================
// قاعدة البيانات
// ====================================
const db = new Database('licenses.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS licenses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key         TEXT UNIQUE NOT NULL,
    server_ip   TEXT DEFAULT NULL,
    active      INTEGER DEFAULT 1,
    customer    TEXT DEFAULT '',
    note        TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now')),
    last_check  TEXT DEFAULT NULL,
    check_count INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key        TEXT,
    ip         TEXT,
    status     TEXT,
    reason     TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// ====================================
// توليد رخصة جديدة
// ====================================
function generateKey() {
  const seg = () => crypto.randomBytes(3).toString('hex').toUpperCase();
  return `EM-${seg()}-${seg()}-${seg()}-${seg()}`;
}

// ====================================
// ADMIN_SECRET — غيره لشي سري
// ====================================
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'CHANGE_THIS_SECRET_2024';

function adminAuth(req, res, next) {
  const token = req.headers['x-admin-key'];
  if (token !== ADMIN_SECRET) {
    return res.status(401).json({ error: 'غير مصرح' });
  }
  next();
}

function logAction(key, ip, status, reason) {
  try {
    db.prepare(`INSERT INTO logs (key, ip, status, reason) VALUES (?,?,?,?)`)
      .run(key, ip, status, reason);
  } catch(e) {}
}

// ====================================
// ✅ التحقق من الرخصة (السكربت يستدعيها)
// ====================================
app.post('/check', (req, res) => {
  const { key, server_ip } = req.body;

  if (!key || !server_ip) {
    return res.json({ valid: false, reason: 'missing_params' });
  }

  const license = db.prepare('SELECT * FROM licenses WHERE key = ?').get(key);

  // رخصة غير موجودة
  if (!license) {
    logAction(key, server_ip, 'REJECTED', 'not_found');
    return res.json({ valid: false, reason: 'invalid_key' });
  }

  // رخصة موقوفة
  if (!license.active) {
    logAction(key, server_ip, 'REJECTED', 'disabled');
    return res.json({ valid: false, reason: 'license_disabled' });
  }

  // أول مرة تستخدم → ربط الـ IP تلقائياً
  if (!license.server_ip) {
    db.prepare('UPDATE licenses SET server_ip = ?, last_check = datetime("now"), check_count = check_count + 1 WHERE key = ?')
      .run(server_ip, key);
    logAction(key, server_ip, 'ACTIVATED', 'first_use');
    return res.json({ valid: true, reason: 'activated' });
  }

  // IP مختلف
  if (license.server_ip !== server_ip) {
    logAction(key, server_ip, 'REJECTED', `wrong_ip:expected=${license.server_ip}`);
    return res.json({ valid: false, reason: 'ip_mismatch' });
  }

  // كل شي تمام ✅
  db.prepare('UPDATE licenses SET last_check = datetime("now"), check_count = check_count + 1 WHERE key = ?')
    .run(key);
  logAction(key, server_ip, 'OK', 'valid');
  return res.json({ valid: true, reason: 'ok' });
});

// ====================================
// 🔧 API الإدارة
// ====================================

// إنشاء رخصة جديدة
app.post('/admin/create', adminAuth, (req, res) => {
  const { customer, note } = req.body;
  const key = generateKey();
  db.prepare('INSERT INTO licenses (key, customer, note) VALUES (?,?,?)')
    .run(key, customer || '', note || '');
  res.json({ success: true, key });
});

// عرض كل الرخص
app.get('/admin/list', adminAuth, (req, res) => {
  const licenses = db.prepare('SELECT * FROM licenses ORDER BY id DESC').all();
  res.json(licenses);
});

// تفعيل / إيقاف رخصة
app.post('/admin/toggle', adminAuth, (req, res) => {
  const { key } = req.body;
  const license = db.prepare('SELECT * FROM licenses WHERE key = ?').get(key);
  if (!license) return res.json({ error: 'مو موجودة' });
  const newStatus = license.active ? 0 : 1;
  db.prepare('UPDATE licenses SET active = ? WHERE key = ?').run(newStatus, key);
  res.json({ success: true, active: newStatus, key });
});

// تغيير IP (لو الزبون غير سيرفره)
app.post('/admin/reset-ip', adminAuth, (req, res) => {
  const { key, new_ip } = req.body;
  db.prepare('UPDATE licenses SET server_ip = ? WHERE key = ?').run(new_ip || null, key);
  res.json({ success: true, message: new_ip ? `IP تغير لـ ${new_ip}` : 'IP اتمسح، رح يتربط من جديد' });
});

// حذف رخصة
app.delete('/admin/delete', adminAuth, (req, res) => {
  const { key } = req.body;
  db.prepare('DELETE FROM licenses WHERE key = ?').run(key);
  res.json({ success: true });
});

// آخر سجلات
app.get('/admin/logs', adminAuth, (req, res) => {
  const logs = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 200').all();
  res.json(logs);
});

// لوحة التحكم
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard.html'));
});

// ====================================
// تشغيل السيرفر
// ====================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ License API شغال على port ${PORT}`);
});
