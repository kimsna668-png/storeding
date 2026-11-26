"""
Telegram digital-product shop with KHQR (Bakong) payment  —  v2
 + Khmer / English UI      + license-key stock per purchase
 + admin sales report      + webhook mode (or polling)
 + pending payments resume after restart

pip install aiogram bakong-khqr "qrcode[pil]" python-dotenv
"""
import asyncio
import io
import os
import sqlite3
import time

import qrcode
from aiogram import Bot, Dispatcher, F
from aiogram.filters import Command, CommandStart
from aiogram.types import (BufferedInputFile, CallbackQuery,
                           InlineKeyboardButton, InlineKeyboardMarkup, Message)
from bakong_khqr import KHQR
from dotenv import load_dotenv

load_dotenv()
BOT_TOKEN = os.environ["BOT_TOKEN"]
BAKONG_TOKEN = os.environ["BAKONG_TOKEN"]
BANK_ACCOUNT = os.environ["BANK_ACCOUNT"]
MERCHANT_NAME = os.environ.get("MERCHANT_NAME", "My Shop")
MERCHANT_CITY = os.environ.get("MERCHANT_CITY", "Phnom Penh")
PHONE = os.environ.get("PHONE", "855123456789")
CURRENCY = os.environ.get("CURRENCY", "USD")
ADMIN_IDS = {int(x) for x in os.environ.get("ADMIN_IDS", "").split(",") if x}
DEFAULT_LANG = os.environ.get("DEFAULT_LANG", "km")
QR_TIMEOUT = 180

# Webhook (leave WEBHOOK_URL empty to use long polling)
WEBHOOK_URL = os.environ.get("WEBHOOK_URL", "").rstrip("/")  # https://shop.example.com
WEBHOOK_PATH = "/webhook"
WEBHOOK_SECRET = os.environ.get("WEBHOOK_SECRET", "change-me-secret")
PORT = int(os.environ.get("PORT", "8080"))

khqr = KHQR(BAKONG_TOKEN)
bot = Bot(BOT_TOKEN)
dp = Dispatcher()

# -------------------------------------------------------------------- i18n
TEXT = {
    "en": {
        "choose": "🛒 Choose a product:",
        "no_products": "No products yet.",
        "sold_out": "sold out",
        "sold_out_alert": "This product is sold out.",
        "not_found": "Not found",
        "order": ("🧾 Order #{id}\n{name}\nAmount: {price}\n\n"
                  "Scan with any Bakong/KHQR banking app.\nExpires in {min} minutes."),
        "paid_btn": "✅ I've paid",
        "not_yet": "Payment not received yet ⏳",
        "already": "Already delivered ✅",
        "expired_alert": "Order expired. Please order again.",
        "expired_msg": "⌛ Order #{id} expired. Please order again.",
        "received": "✅ Payment received for order #{id}. Thank you!",
        "your_key": "🔑 Your license key:",
        "lang_btn": "🌐 ភាសាខ្មែរ",
    },
    "km": {
        "choose": "🛒 សូមជ្រើសរើសផលិតផល៖",
        "no_products": "មិនទាន់មានផលិតផលទេ។",
        "sold_out": "អស់ស្តុក",
        "sold_out_alert": "ផលិតផលនេះអស់ស្តុកហើយ។",
        "not_found": "រកមិនឃើញ",
        "order": ("🧾 ការបញ្ជាទិញ #{id}\n{name}\nចំនួនទឹកប្រាក់៖ {price}\n\n"
                  "ស្កែនជាមួយកម្មវិធីធនាគារណាមួយដែលគាំទ្រ KHQR។\nផុតកំណត់ក្នុង {min} នាទី។"),
        "paid_btn": "✅ ខ្ញុំបានបង់ហើយ",
        "not_yet": "មិនទាន់ទទួលបានការទូទាត់ទេ ⏳",
        "already": "បានដឹកជញ្ជូនរួចហើយ ✅",
        "expired_alert": "ការបញ្ជាទិញផុតកំណត់។ សូមបញ្ជាទិញម្តងទៀត។",
        "expired_msg": "⌛ ការបញ្ជាទិញ #{id} ផុតកំណត់។ សូមបញ្ជាទិញម្តងទៀត។",
        "received": "✅ បានទទួលការទូទាត់សម្រាប់ការបញ្ជាទិញ #{id}។ អរគុណ!",
        "your_key": "🔑 កូដអាជ្ញាប័ណ្ណរបស់អ្នក៖",
        "lang_btn": "🌐 English",
    },
}

# ---------------------------------------------------------------- database
db = sqlite3.connect("shop.db", check_same_thread=False)
db.executescript("""
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, name TEXT, price REAL, kind TEXT, content TEXT);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, user_id INTEGER, product_id INTEGER,
  amount REAL, md5 TEXT, status TEXT DEFAULT 'pending',
  created TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS keys(
  id INTEGER PRIMARY KEY, product_id INTEGER, key TEXT, order_id INTEGER,
  UNIQUE(product_id, key));
CREATE TABLE IF NOT EXISTS users(user_id INTEGER PRIMARY KEY, lang TEXT);
""")
try:  # migration from v1
    db.execute("ALTER TABLE orders ADD COLUMN paid_at TIMESTAMP")
except sqlite3.OperationalError:
    pass
db.commit()


def get_lang(uid: int) -> str:
    row = db.execute("SELECT lang FROM users WHERE user_id=?", (uid,)).fetchone()
    return row[0] if row else DEFAULT_LANG


def t(uid: int, key: str, **kw) -> str:
    return TEXT[get_lang(uid)][key].format(**kw)


def fmt(p: float) -> str:
    return f"{p:,.0f} ៛" if CURRENCY == "KHR" else f"${p:,.2f}"


def stock(pid: int) -> int:
    return db.execute("SELECT COUNT(*) FROM keys WHERE product_id=? AND order_id IS NULL",
                      (pid,)).fetchone()[0]


# -------------------------------------------------------------------- shop
def shop_view(uid: int):
    rows = db.execute("SELECT id, name, price, kind FROM products").fetchall()
    kb = []
    for pid, name, price, kind in rows:
        label = f"{name} — {fmt(price)}"
        if kind == "keys" and stock(pid) == 0:
            label += f" ({t(uid, 'sold_out')})"
        kb.append([InlineKeyboardButton(text=label, callback_data=f"buy:{pid}")])
    kb.append([InlineKeyboardButton(text=t(uid, "lang_btn"), callback_data="lang")])
    text = t(uid, "choose") if rows else t(uid, "no_products")
    return text, InlineKeyboardMarkup(inline_keyboard=kb)


@dp.message(CommandStart())
async def start(m: Message):
    text, kb = shop_view(m.from_user.id)
    await m.answer(text, reply_markup=kb)


@dp.callback_query(F.data == "lang")
async def toggle_lang(c: CallbackQuery):
    uid = c.from_user.id
    new = "en" if get_lang(uid) == "km" else "km"
    db.execute("INSERT INTO users(user_id, lang) VALUES(?,?) "
               "ON CONFLICT(user_id) DO UPDATE SET lang=excluded.lang", (uid, new))
    db.commit()
    text, kb = shop_view(uid)
    await c.message.edit_text(text, reply_markup=kb)
    await c.answer()


@dp.callback_query(F.data.startswith("buy:"))
async def buy(c: CallbackQuery):
    uid = c.from_user.id
    pid = int(c.data.split(":")[1])
    prod = db.execute("SELECT name, price, kind FROM products WHERE id=?", (pid,)).fetchone()
    if not prod:
        return await c.answer(t(uid, "not_found"), show_alert=True)
    name, price, kind = prod

    cur = db.execute("INSERT INTO orders(user_id, product_id, amount) VALUES(?,?,?)",
                     (uid, pid, price))
    order_id = cur.lastrowid

    if kind == "keys":  # reserve one key for this order (atomic, no await in between)
        r = db.execute(
            "UPDATE keys SET order_id=? WHERE id=("
            "SELECT id FROM keys WHERE product_id=? AND order_id IS NULL LIMIT 1)",
            (order_id, pid))
        if r.rowcount == 0:
            db.execute("DELETE FROM orders WHERE id=?", (order_id,))
            db.commit()
            return await c.answer(t(uid, "sold_out_alert"), show_alert=True)

    qr_str = khqr.create_qr(
        bank_account=BANK_ACCOUNT, merchant_name=MERCHANT_NAME,
        merchant_city=MERCHANT_CITY, amount=price, currency=CURRENCY,
        store_label=MERCHANT_NAME, phone_number=PHONE,
        bill_number=f"INV{order_id}", terminal_label="BOT-01", static=False)
    md5 = khqr.generate_md5(qr_str)
    db.execute("UPDATE orders SET md5=? WHERE id=?", (md5, order_id))
    db.commit()

    buf = io.BytesIO()
    qrcode.make(qr_str).save(buf, format="PNG")
    await c.message.answer_photo(
        BufferedInputFile(buf.getvalue(), "khqr.png"),
        caption=t(uid, "order", id=order_id, name=name, price=fmt(price),
                  min=QR_TIMEOUT // 60),
        reply_markup=InlineKeyboardMarkup(inline_keyboard=[[
            InlineKeyboardButton(text=t(uid, "paid_btn"), callback_data=f"chk:{order_id}")]]))
    await c.answer()
    asyncio.create_task(poll_payment(order_id, QR_TIMEOUT))


# ----------------------------------------------------------------- payment
async def is_paid(md5: str) -> bool:
    try:
        return await asyncio.to_thread(khqr.check_payment, md5) == "PAID"
    except Exception as e:
        print("check_payment error:", e)
        return False


async def deliver(order_id: int) -> bool:
    """Mark paid + deliver exactly once."""
    cur = db.execute(
        "UPDATE orders SET status='paid', paid_at=CURRENT_TIMESTAMP "
        "WHERE id=? AND status='pending'", (order_id,))
    db.commit()
    if cur.rowcount == 0:
        return False
    uid, pid, kind, content, name = db.execute(
        """SELECT o.user_id, p.id, p.kind, p.content, p.name FROM orders o
           JOIN products p ON p.id=o.product_id WHERE o.id=?""", (order_id,)).fetchone()
    await bot.send_message(uid, t(uid, "received", id=order_id))
    if kind == "file":
        await bot.send_document(uid, content, caption=name)
    elif kind == "keys":
        key = db.execute("SELECT key FROM keys WHERE order_id=?", (order_id,)).fetchone()[0]
        await bot.send_message(uid, f"{t(uid, 'your_key')}\n{key}")
    else:
        await bot.send_message(uid, content)
    return True


async def expire(order_id: int):
    cur = db.execute("UPDATE orders SET status='expired' WHERE id=? AND status='pending'",
                     (order_id,))
    if cur.rowcount:
        db.execute("UPDATE keys SET order_id=NULL WHERE order_id=?", (order_id,))  # release
        db.commit()
        uid = db.execute("SELECT user_id FROM orders WHERE id=?", (order_id,)).fetchone()[0]
        try:
            await bot.send_message(uid, t(uid, "expired_msg", id=order_id))
        except Exception:
            pass
    db.commit()


async def poll_payment(order_id: int, timeout: float):
    md5 = db.execute("SELECT md5 FROM orders WHERE id=?", (order_id,)).fetchone()[0]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        await asyncio.sleep(5)
        status = db.execute("SELECT status FROM orders WHERE id=?", (order_id,)).fetchone()[0]
        if status != "pending":
            return
        if await is_paid(md5):
            await deliver(order_id)
            return
    await expire(order_id)


@dp.callback_query(F.data.startswith("chk:"))
async def check(c: CallbackQuery):
    uid = c.from_user.id
    order_id = int(c.data.split(":")[1])
    row = db.execute("SELECT md5, status, user_id FROM orders WHERE id=?",
                     (order_id,)).fetchone()
    if not row or row[2] != uid:
        return await c.answer(t(uid, "not_found"), show_alert=True)
    md5, status, _ = row
    if status == "paid":
        return await c.answer(t(uid, "already"), show_alert=True)
    if status == "expired":
        return await c.answer(t(uid, "expired_alert"), show_alert=True)
    if await is_paid(md5):
        await deliver(order_id)
        await c.answer()
    else:
        await c.answer(t(uid, "not_yet"), show_alert=True)


def resume_pending():
    """After a restart, keep watching orders that are still inside the QR window."""
    rows = db.execute(
        "SELECT id, ? - (strftime('%s','now') - strftime('%s', created)) "
        "FROM orders WHERE status='pending' AND md5 IS NOT NULL", (QR_TIMEOUT,)).fetchall()
    for oid, remaining in rows:
        asyncio.create_task(poll_payment(oid, max(remaining, 1)))


# ------------------------------------------------------------------- admin
def is_admin(m: Message) -> bool:
    return m.from_user.id in ADMIN_IDS


@dp.message(Command("add"))
async def add_text(m: Message):
    """/add Name | 5.00 | link or text to deliver"""
    if not is_admin(m):
        return
    try:
        name, price, content = [x.strip() for x in m.text.split(" ", 1)[1].split("|", 2)]
        db.execute("INSERT INTO products(name, price, kind, content) VALUES(?,?,?,?)",
                   (name, float(price), "text", content))
        db.commit()
        await m.answer("✅ Added.")
    except Exception:
        await m.answer("Usage: /add Name | 5.00 | link or text")


@dp.message(Command("newkeys"))
async def new_keys_product(m: Message):
    """/newkeys Name | 5.00   -> product that sells one license key per purchase"""
    if not is_admin(m):
        return
    try:
        name, price = [x.strip() for x in m.text.split(" ", 1)[1].split("|", 1)]
        cur = db.execute("INSERT INTO products(name, price, kind, content) VALUES(?,?,?,?)",
                         (name, float(price), "keys", ""))
        db.commit()
        await m.answer(f"✅ Product #{cur.lastrowid} created.\n"
                       f"Add stock:\n/addkeys {cur.lastrowid}\nKEY1\nKEY2\n…\n"
                       f"(or send a .txt file with caption /addkeys {cur.lastrowid})")
    except Exception:
        await m.answer("Usage: /newkeys Name | 5.00")


async def import_keys(m: Message, pid: int, keys: list[str]):
    p = db.execute("SELECT kind FROM products WHERE id=?", (pid,)).fetchone()
    if not p or p[0] != "keys":
        return await m.answer("Product not found or not a keys product.")
    before = stock(pid)
    db.executemany("INSERT OR IGNORE INTO keys(product_id, key) VALUES(?,?)",
                   [(pid, k) for k in keys])
    db.commit()
    await m.answer(f"✅ Added {stock(pid) - before} new keys (duplicates skipped). "
                   f"Stock: {stock(pid)}")


@dp.message(Command("addkeys"))
async def add_keys(m: Message):
    if not is_admin(m):
        return
    try:
        lines = m.text.split("\n")
        pid = int(lines[0].split()[1])
        keys = [l.strip() for l in lines[1:] if l.strip()]
        if not keys:
            raise ValueError
    except Exception:
        return await m.answer("Usage:\n/addkeys <product_id>\nKEY1\nKEY2")
    await import_keys(m, pid, keys)


@dp.message(F.document)
async def add_file(m: Message):
    """File + caption 'Name | 5.00'  -> file product.
       .txt + caption '/addkeys <id>' -> bulk import keys."""
    if not is_admin(m) or not m.caption:
        return
    cap = m.caption.strip()
    try:
        if cap.startswith("/addkeys"):
            buf = io.BytesIO()
            await bot.download(m.document, destination=buf)
            keys = [l.strip() for l in buf.getvalue().decode("utf-8", "ignore").splitlines()
                    if l.strip()]
            return await import_keys(m, int(cap.split()[1]), keys)
        name, price = [x.strip() for x in cap.split("|", 1)]
        db.execute("INSERT INTO products(name, price, kind, content) VALUES(?,?,?,?)",
                   (name, float(price), "file", m.document.file_id))
        db.commit()
        await m.answer("✅ File product added.")
    except Exception:
        await m.answer("Caption: 'Name | 5.00'  or  '/addkeys <id>' with a .txt file")


@dp.message(Command("list"))
async def list_products(m: Message):
    if not is_admin(m):
        return
    rows = db.execute("SELECT id, name, price, kind FROM products").fetchall()
    out = [f"{i}. {n} — {fmt(p)} [{k}]" + (f" stock: {stock(i)}" if k == "keys" else "")
           for i, n, p, k in rows]
    await m.answer("\n".join(out) or "Empty")


@dp.message(Command("del"))
async def delete(m: Message):
    if not is_admin(m):
        return
    try:
        pid = int(m.text.split()[1])
        db.execute("DELETE FROM keys WHERE product_id=? AND order_id IS NULL", (pid,))
        db.execute("DELETE FROM products WHERE id=?", (pid,))
        db.commit()
        await m.answer("🗑 Deleted.")
    except Exception:
        await m.answer("Usage: /del <id>")


@dp.message(Command("report"))
async def report(m: Message):
    if not is_admin(m):
        return
    tz = "'+7 hours'"  # Cambodia time (UTC+7)

    def summary(where: str):
        return db.execute(
            f"SELECT COUNT(*), COALESCE(SUM(amount),0) FROM orders "
            f"WHERE status='paid' AND {where}").fetchone()

    periods = [
        ("Today", f"date(paid_at,{tz}) = date('now',{tz})"),
        ("Last 7 days", "paid_at >= datetime('now','-7 days')"),
        ("Last 30 days", "paid_at >= datetime('now','-30 days')"),
        ("All time", "1=1"),
    ]
    lines = ["📊 Sales report"]
    for label, where in periods:
        n, total = summary(where)
        lines.append(f"{label}: {n} orders — {fmt(total)}")

    top = db.execute(
        """SELECT p.name, COUNT(*), SUM(o.amount) FROM orders o
           JOIN products p ON p.id=o.product_id
           WHERE o.status='paid' AND o.paid_at >= datetime('now','-30 days')
           GROUP BY p.id ORDER BY SUM(o.amount) DESC LIMIT 10""").fetchall()
    if top:
        lines.append("\n🏆 Top products (30 days)")
        lines += [f"• {n}: {c} sold — {fmt(s)}" for n, c, s in top]

    low = [(n, stock(i)) for i, n in
           db.execute("SELECT id, name FROM products WHERE kind='keys'").fetchall()
           if stock(i) < 5]
    if low:
        lines.append("\n⚠️ Low stock")
        lines += [f"• {n}: {s} left" for n, s in low]
    await m.answer("\n".join(lines))


# -------------------------------------------------------------------- run
async def on_startup(bot: Bot):
    if WEBHOOK_URL:
        await bot.set_webhook(f"{WEBHOOK_URL}{WEBHOOK_PATH}", secret_token=WEBHOOK_SECRET)
    else:
        await bot.delete_webhook()
    resume_pending()


def main():
    dp.startup.register(on_startup)
    if WEBHOOK_URL:
        from aiohttp import web
        from aiogram.webhook.aiohttp_server import SimpleRequestHandler, setup_application
        app = web.Application()
        SimpleRequestHandler(dispatcher=dp, bot=bot,
                             secret_token=WEBHOOK_SECRET).register(app, path=WEBHOOK_PATH)
        setup_application(app, dp, bot=bot)
        web.run_app(app, host="0.0.0.0", port=PORT)
    else:
        asyncio.run(dp.start_polling(bot))


if __name__ == "__main__":
    main()
