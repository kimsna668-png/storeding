# 🛍️ Telegram Digital Shop Bot (KHQR & Auto-Delivery)

ប្រព័ន្ធ Telegram Bot សម្រាប់លក់ទំនិញឌីជីថល (Account, License Keys, Software), បញ្ចូលលុយតាម Bakong KHQR, ប្រព័ន្ធ Referral, និង Admin Dashboard ពេញលេញ។

---

## 🚀 របៀបដំឡើង និងដំណើរការក្នុងម៉ាស៊ីន (Local Run)

### ១. ដំឡើង Packages
```bash
npm install
```

### ២. កំណត់ Configuration
ចម្លងឯកសារ `.env.example` ទៅជា `.env`៖
```bash
cp .env.example .env
```
រួចបើក `.env` បញ្ចូល `BOT_TOKEN` ដែលទទួលបានពី `@BotFather` និង `ADMIN_ID` (Telegram ID របស់អ្នក)។

### ៣. ចាប់ផ្ដើមដំណើរការ Bot
```bash
npm run dev
```

---

## 📁 រចនាសម្ព័ន្ធ Project
- `src/index.js` - កូដមេរបស់ Bot (Commands, Shop Menu, Auto-delivery, Admin controls)
- `src/db.js` - ប្រព័ន្ធ Database SQLite (អាចប្តូរទៅ PostgreSQL / Supabase បាន)
- `src/khqr.js` - ប្រព័ន្ធបង្កើត Bakong KHQR និង QR Code សម្រាប់បង់ប្រាក់
- `package.json` - បញ្ជី Dependency (grammy, better-sqlite3, qrcode, dotenv)

---

## 🛠️ ពាក្យបញ្ជាសម្រាប់ Admin
- `/stats` - មើលចំនួន User, ចំនួនការទិញ, ចំណូលសរុប និងស្តុក
- `/addstock <product_id> <content>` - បញ្ចូលស្តុកថ្មី (ឧ. `/addstock 1 test@gmail.com:pass123`)
- `/broadcast <សារ>` - ផ្ញើសារប្រកាសទៅកាន់សមាជិក Bot ទាំងអស់
