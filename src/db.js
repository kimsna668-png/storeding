import Database from 'better-sqlite3';

// ប្រើប្រាស់ SQLite សម្រាប់ដំណើរការលឿន ងាយស្រួលតេស្តក្នុងម៉ាស៊ីន (អាចប្តូរជា PostgreSQL បានងាយស្រួល)
const db = new Database('data.db');
db.pragma('journal_mode = WAL');

// បង្កើតតារាងទាំងអស់
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    balance REAL DEFAULT 0.0,
    referred_by INTEGER,
    total_spent REAL DEFAULT 0.0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    description TEXT
  );

  CREATE TABLE IF NOT EXISTS stock_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    content TEXT NOT NULL,
    is_sold INTEGER DEFAULT 0,
    sold_to INTEGER,
    sold_at DATETIME,
    FOREIGN KEY(product_id) REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    product_id INTEGER,
    amount REAL,
    delivered_data TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS payments (
    bill_number TEXT PRIMARY KEY,
    user_id INTEGER,
    amount REAL,
    status TEXT DEFAULT 'PENDING',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// បញ្ចូលទិន្នន័យ Demo បើទទេ
const count = db.prepare('SELECT COUNT(*) as cnt FROM products').get().cnt;
if (count === 0) {
  const insertProd = db.prepare('INSERT INTO products (name, price, description) VALUES (?, ?, ?)');
  const p1 = insertProd.run('Canva Pro (1 Month)', 1.50, 'គណនី Canva Pro ប្រើប្រាស់បាន 30 ថ្ងៃ');
  const p2 = insertProd.run('ChatGPT Plus (Shared)', 3.00, 'គណនី ChatGPT Plus Shared');
  const p3 = insertProd.run('YouTube Premium (Family)', 2.00, 'អ៊ីមែលចូលរួម YouTube Premium គ្រួសារ');

  // បញ្ចូលស្តុកគំរូ
  const insertStock = db.prepare('INSERT INTO stock_items (product_id, content) VALUES (?, ?)');
  insertStock.run(p1.lastInsertRowid, 'canva_user1@gmail.com:pass1234');
  insertStock.run(p1.lastInsertRowid, 'canva_user2@gmail.com:pass5678');
  insertStock.run(p2.lastInsertRowid, 'chatgpt_shared@gmail.com:pass9999');
  insertStock.run(p3.lastInsertRowid, 'invite_link: https://families.google.com/join/demo123');
}

export default db;
