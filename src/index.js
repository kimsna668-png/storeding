import 'dotenv/config';
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import db from './db.js';
import { createPaymentQR } from './khqr.js';

const token = process.env.BOT_TOKEN || 'YOUR_BOT_TOKEN_HERE';
const bot = new Bot(token);
const ADMIN_ID = Number(process.env.ADMIN_ID) || 0;
const ALERT_CHANNEL = process.env.ALERT_CHANNEL_ID;

// Helper: ធានាថា User មានក្នុង Database
function getOrCreateUser(from, refId = null) {
  let user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(from.id);
  if (!user) {
    let referrer = null;
    if (refId && Number(refId) !== from.id) {
      const exists = db.prepare('SELECT telegram_id FROM users WHERE telegram_id = ?').get(Number(refId));
      if (exists) referrer = Number(refId);
    }
    db.prepare('INSERT INTO users (telegram_id, username, first_name, referred_by) VALUES (?, ?, ?, ?)').run(
      from.id,
      from.username || '',
      from.first_name || '',
      referrer
    );
    user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(from.id);
  }
  return user;
}

// Menu មេ (Main Keyboard)
function getMainMenu() {
  return new InlineKeyboard()
    .text('🛒 ទំនិញក្នុងហាង', 'menu_shop')
    .text('💳 កាបូបប្រាក់', 'menu_wallet').row()
    .text('🎁 រកលុយពី Referral', 'menu_referral')
    .text('📦 ប្រវត្តិទិញ', 'menu_orders').row()
    .text('💬 ជំនួយ & ទំនាក់ទំនង', 'menu_support');
}

// ១. Command /start (រួមទាំង Referral Deep-link)
bot.command('start', async (ctx) => {
  const payload = ctx.match; // ref_12345
  let refId = null;
  if (payload && payload.startsWith('ref_')) {
    refId = payload.replace('ref_', '');
  }

  const user = getOrCreateUser(ctx.from, refId);

  await ctx.reply(
    `👋 សួស្តី <b>${ctx.from.first_name}</b>!\n` +
    `សូមស្វាគមន៍មកកាន់ហាងទំនិញឌីជីថលស្វ័យប្រវត្តិ 24/7។\n\n` +
    `💰 សមតុល្យរបស់អ្នក: <b>$${user.balance.toFixed(2)}</b>\n` +
    `សូមជ្រើសរើសជម្រើសខាងក្រោម៖`,
    {
      parse_mode: 'HTML',
      reply_markup: getMainMenu()
    }
  );
});

// ២. មើលបញ្ជីទំនិញ (Shop Menu)
bot.callbackQuery('menu_shop', async (ctx) => {
  const products = db.prepare(`
    SELECT p.id, p.name, p.price, COUNT(s.id) as stock_count
    FROM products p
    LEFT JOIN stock_items s ON p.id = s.product_id AND s.is_sold = 0
    GROUP BY p.id
  `).all();

  const keyboard = new InlineKeyboard();
  for (const prod of products) {
    keyboard.text(`${prod.name} - $${prod.price.toFixed(2)} [ស្តុក: ${prod.stock_count}]`, `view_prod_${prod.id}`).row();
  }
  keyboard.text('⬅️ ត្រឡប់ក្រោយ', 'menu_home');

  await ctx.editMessageText('🛒 <b>បញ្ជីទំនិញឌីជីថលដែលមានក្នុងស្តុក៖</b>', {
    parse_mode: 'HTML',
    reply_markup: keyboard
  });
});

// ៣. មើលព័ត៌មានលម្អិតទំនិញ & ប៊ូតុងទិញ
bot.callbackQuery(/^view_prod_(\d+)$/, async (ctx) => {
  const prodId = Number(ctx.match[1]);
  const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
  const stockCount = db.prepare('SELECT COUNT(*) as cnt FROM stock_items WHERE product_id = ? AND is_sold = 0').get(prodId).cnt;

  const keyboard = new InlineKeyboard();
  if (stockCount > 0) {
    keyboard.text(`🛍️ ទិញភ្លាមៗ ($${prod.price.toFixed(2)})`, `buy_prod_${prod.id}`).row();
  }
  keyboard.text('⬅️ ថយក្រោយទៅហាង', 'menu_shop');

  await ctx.editMessageText(
    `📦 <b>${prod.name}</b>\n\n` +
    `📝 ការពិពណ៌នា: ${prod.description || 'គ្មាន'}\n` +
    `💵 តម្លៃ: <b>$${prod.price.toFixed(2)}</b>\n` +
    `📊 ស្តុកនៅសល់: <b>${stockCount}</b>\n`,
    {
      parse_mode: 'HTML',
      reply_markup: keyboard
    }
  );
});

// ៤. ដំណើរការទិញទំនិញ និងបញ្ជូន Account ភ្លាមៗ (Auto-Delivery)
bot.callbackQuery(/^buy_prod_(\d+)$/, async (ctx) => {
  const prodId = Number(ctx.match[1]);
  const userId = ctx.from.id;

  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(userId);
  const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
  const stock = db.prepare('SELECT * FROM stock_items WHERE product_id = ? AND is_sold = 0 LIMIT 1').get(prodId);

  if (!stock) {
    return ctx.answerCallbackQuery({ text: '❌ សុំទោស ទំនិញនេះអស់ពីស្តុកហើយ!', show_alert: true });
  }

  if (user.balance < prod.price) {
    return ctx.answerCallbackQuery({
      text: `❌ សមតុល្យមិនគ្រប់គ្រាន់! អ្នកមាន $${user.balance.toFixed(2)} ត្រូវការ $${prod.price.toFixed(2)}។ សូមបញ្ចូលលុយជាមុន!`,
      show_alert: true
    });
  }

  // ប្រតិបត្តិការកាត់ស្តុក & កាត់លុយ
  const buyTx = db.transaction(() => {
    db.prepare('UPDATE users SET balance = balance - ?, total_spent = total_spent + ? WHERE telegram_id = ?').run(prod.price, prod.price, userId);
    db.prepare('UPDATE stock_items SET is_sold = 1, sold_to = ?, sold_at = CURRENT_TIMESTAMP WHERE id = ?').run(userId, stock.id);
    db.prepare('INSERT INTO orders (user_id, product_id, amount, delivered_data) VALUES (?, ?, ?, ?)').run(userId, prod.id, prod.price, stock.content);

    // ប្រាក់ Commission 5% ទៅអ្នកណែនាំ (Referral) បើមាន
    if (user.referred_by) {
      const comm = Number((prod.price * 0.05).toFixed(2));
      if (comm > 0) {
        db.prepare('UPDATE users SET balance = balance + ? WHERE telegram_id = ?').run(comm, user.referred_by);
        bot.api.sendMessage(user.referred_by, `🎉 អ្នកទទួលបានកម្រៃជើងសារ <b>+$${comm.toFixed(2)}</b> ពីការទិញរបស់សមាជិកដែលអ្នកបានណែនាំ!`, { parse_mode: 'HTML' }).catch(() => {});
      }
    }
  });

  buyTx();

  await ctx.editMessageText(
    `✅ <b>ការទិញបានជោគជ័យ!</b>\n\n` +
    `📦 ទំនិញ: <b>${prod.name}</b>\n` +
    `💵 តម្លៃ: $${prod.price.toFixed(2)}\n\n` +
    `🔐 <b>ព័ត៌មានគណនី/ទិន្នន័យរបស់អ្នក:</b>\n` +
    `<code>${stock.content}</code>\n\n` +
    `⚠️ <i>សូមរក្សាទុកទិន្នន័យនេះដោយសុវត្ថិភាព!</i>`,
    {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('🛒 បន្តទិញទៀត', 'menu_shop')
    }
  );

  // ផ្ញើសារ Alert ទៅ Admin ឬ Channel
  const alertMsg = `🚨 <b>ការបញ្ជាទិញថ្មី!</b>\n👤 អតិថិជន: @${ctx.from.username || ctx.from.first_name} (ID: <code>${userId}</code>)\n📦 ទំនិញ: ${prod.name}\n💰 តម្លៃ: $${prod.price.toFixed(2)}`;
  if (ALERT_CHANNEL) bot.api.sendMessage(ALERT_CHANNEL, alertMsg, { parse_mode: 'HTML' }).catch(() => {});
  if (ADMIN_ID) bot.api.sendMessage(ADMIN_ID, alertMsg, { parse_mode: 'HTML' }).catch(() => {});
});

// ៥. កាបូបប្រាក់ & បញ្ចូលលុយ (Wallet & Top-up via KHQR)
bot.callbackQuery('menu_wallet', async (ctx) => {
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(ctx.from.id);
  const keyboard = new InlineKeyboard()
    .text('💵 ដាក់ប្រាក់ $1.00', 'topup_1')
    .text('💵 ដាក់ប្រាក់ $3.00', 'topup_3').row()
    .text('💵 ដាក់ប្រាក់ $5.00', 'topup_5')
    .text('💵 ដាក់ប្រាក់ $10.00', 'topup_10').row()
    .text('⬅️ ត្រឡប់ក្រោយ', 'menu_home');

  await ctx.editMessageText(
    `💳 <b>កាបូបប្រាក់របស់អ្នក</b>\n\n` +
    `💰 សមតុល្យបច្ចុប្បន្ន: <b>$${user.balance.toFixed(2)}</b>\n` +
    `📊 ចំណាយសរុប: $${user.total_spent.toFixed(2)}\n\n` +
    `សូមជ្រើសរើសចំនួនប្រាក់ដែលចង់បញ្ចូលតាមរយៈ <b>Bakong KHQR</b> ស្វ័យប្រវត្តិ៖`,
    {
      parse_mode: 'HTML',
      reply_markup: keyboard
    }
  );
});

// បង្កើត QR Code ពេល User ចុច Top-up
bot.callbackQuery(/^topup_(\d+)$/, async (ctx) => {
  const amount = Number(ctx.match[1]);
  const billNum = `BILL-${Date.now()}-${ctx.from.id}`;

  db.prepare('INSERT INTO payments (bill_number, user_id, amount) VALUES (?, ?, ?)').run(billNum, ctx.from.id, amount);

  const { qrBuffer } = await createPaymentQR(billNum, amount);

  const keyboard = new InlineKeyboard()
    .text('🔄 ឆែកការទូទាត់ (Check Payment)', `verify_pay_${billNum}`).row()
    .text('⬅️ ថយក្រោយ', 'menu_wallet');

  await ctx.replyWithPhoto(new InputFile(qrBuffer, 'khqr.png'), {
    caption:
      `🇰🇭 <b>Bakong KHQR ស្វ័យប្រវត្តិ</b>\n\n` +
      `💵 ចំនួនទឹកប្រាក់: <b>$${amount.toFixed(2)}</b>\n` +
      `🧾 លេខវិក្កយបត្រ: <code>${billNum}</code>\n\n` +
      `<i>ស្កេនជាមួយគ្រប់ App ធនាគារនៅកម្ពុជា (ABA, ACLEDA, Bakong...)។ បន្ទាប់ពីស្កេនរួច ចុចប៊ូតុង "ឆែកការទូទាត់" ខាងក្រោម!</i>`,
    parse_mode: 'HTML',
    reply_markup: keyboard
  });
});

// ប៊ូតុងផ្ទៀងផ្ទាត់ការទូទាត់ (ក្នុង Production នឹងពិនិត្យតាម Webhook/Bakong API)
bot.callbackQuery(/^verify_pay_(.+)$/, async (ctx) => {
  const billNum = ctx.match[1];
  const payment = db.prepare('SELECT * FROM payments WHERE bill_number = ?').get(billNum);

  if (!payment) {
    return ctx.answerCallbackQuery({ text: 'រកមិនឃើញវិក្កយបត្រនេះទេ!', show_alert: true });
  }

  if (payment.status === 'COMPLETED') {
    return ctx.answerCallbackQuery({ text: 'វិក្កយបត្រនេះបានបញ្ចូលរួចរាល់ហើយ!', show_alert: true });
  }

  // Demo: កំណត់ថា Completed ភ្លាមៗដើម្បីតេស្ត (Production: ភ្ជាប់ Bakong API check)
  db.prepare('UPDATE payments SET status = ? WHERE bill_number = ?').run('COMPLETED', billNum);
  db.prepare('UPDATE users SET balance = balance + ? WHERE telegram_id = ?').run(payment.amount, payment.user_id);

  await ctx.reply(`🎉 <b>ការទូទាត់ជោគជ័យ!</b>\nទឹកប្រាក់ <b>+$${payment.amount.toFixed(2)}</b> ត្រូវបានបញ្ចូលទៅក្នុងកាបូបរបស់អ្នករួចរាល់!`, { parse_mode: 'HTML' });
});

// ៦. Referral Program
bot.callbackQuery('menu_referral', async (ctx) => {
  const botInfo = await bot.api.getMe();
  const refLink = `https://t.me/${botInfo.username}?start=ref_${ctx.from.id}`;
  const refCount = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE referred_by = ?').get(ctx.from.id).cnt;

  await ctx.editMessageText(
    `🎁 <b>កម្មវិធីណែនាំមិត្តភក្តិ (Referral Program)</b>\n\n` +
    `🔗 តំណភ្ជាប់របស់អ្នក:\n<code>${refLink}</code>\n\n` +
    `👥 ចំនួនមនុស្សដែលបានណែនាំ: <b>${refCount} នាក់</b>\n` +
    `💸 អ្នកនឹងទទួលបាន <b>5%</b> នៃរាល់ការទិញរបស់សមាជិកដែលអ្នកបានណែនាំ!\n` +
    `ចម្លង Link ខាងលើផ្ញើទៅកាន់មិត្តភក្តិរបស់អ្នកដើម្បីចាប់ផ្ដើមរកចំណូលបន្ថែម។`,
    {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('⬅️ ត្រឡប់ក្រោយ', 'menu_home')
    }
  );
});

// ៧. ប្រវត្តិទិញទំនិញ
bot.callbackQuery('menu_orders', async (ctx) => {
  const orders = db.prepare(`
    SELECT o.id, p.name, o.amount, o.delivered_data, o.created_at
    FROM orders o
    JOIN products p ON o.product_id = p.id
    WHERE o.user_id = ?
    ORDER BY o.created_at DESC
    LIMIT 5
  `).all(ctx.from.id);

  if (orders.length === 0) {
    return ctx.editMessageText('📦 អ្នកមិនទាន់មានប្រវត្តិបញ្ជាទិញនៅឡើយទេ។', {
      reply_markup: new InlineKeyboard().text('⬅️ ត្រឡប់ក្រោយ', 'menu_home')
    });
  }

  let text = '📦 <b>ប្រវត្តិទិញ ៥ លើកចុងក្រោយ៖</b>\n\n';
  orders.forEach((o, i) => {
    text += `${i + 1}. <b>${o.name}</b> ($${o.amount.toFixed(2)})\nទិន្នន័យ: <code>${o.delivered_data}</code>\nកាលបរិច្ឆេទ: ${o.created_at}\n\n`;
  });

  await ctx.editMessageText(text, {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text('⬅️ ត្រឡប់ក្រោយ', 'menu_home')
  });
});

// ៨. ជំនួយ & ទំនាក់ទំនង
bot.callbackQuery('menu_support', async (ctx) => {
  await ctx.editMessageText(
    `💬 <b>ជំនួយ & សេវាបម្រើអតិថិជន</b>\n\n` +
    `ប្រសិនបើអ្នកមានចម្ងល់ មានបញ្ហាក្នុងការទូទាត់ ឬចង់ទិញផលិតផលចំនួនច្រើន (Wholesale) សូមទាក់ទង Admin:\n` +
    `👉 Telegram Support: @AdminUsername`,
    {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('⬅️ ត្រឡប់ក្រោយ', 'menu_home')
    }
  );
});

// ត្រឡប់ទៅ Home
bot.callbackQuery('menu_home', async (ctx) => {
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(ctx.from.id);
  await ctx.editMessageText(
    `👋 សួស្តី <b>${ctx.from.first_name}</b>!\n` +
    `💰 សមតុល្យរបស់អ្នក: <b>$${user.balance.toFixed(2)}</b>\n` +
    `សូមជ្រើសរើសជម្រើសខាងក្រោម៖`,
    {
      parse_mode: 'HTML',
      reply_markup: getMainMenu()
    }
  );
});

// ================= ADMIN COMMANDS ================= //

// របាយការណ៍ Stats
bot.command('stats', async (ctx) => {
  if (ctx.from.id !== ADMIN_ID) return;
  const totalUsers = db.prepare('SELECT COUNT(*) as cnt FROM users').get().cnt;
  const totalOrders = db.prepare('SELECT COUNT(*) as cnt, SUM(amount) as revenue FROM orders').get();
  const totalStock = db.prepare('SELECT COUNT(*) as cnt FROM stock_items WHERE is_sold = 0').get().cnt;

  await ctx.reply(
    `📊 <b>របាយការណ៍សង្ខេបសម្រាប់ Admin</b>\n\n` +
    `👥 ចំនួន User សរុប: <b>${totalUsers} នាក់</b>\n` +
    `📦 ការបញ្ជាទិញសរុប: <b>${totalOrders.cnt} លើក</b>\n` +
    `💰 ចំណូលសរុប: <b>$${(totalOrders.revenue || 0).toFixed(2)}</b>\n` +
    `🏷️ ស្តុកនៅសល់ក្នុងហាង: <b>${totalStock} ឯកតា</b>`,
    { parse_mode: 'HTML' }
  );
});

// បញ្ចូលស្តុកទំនិញ (/addstock <product_id> <content>)
bot.command('addstock', async (ctx) => {
  if (ctx.from.id !== ADMIN_ID) return;
  const parts = ctx.message.text.split(' ');
  if (parts.length < 3) {
    return ctx.reply('⚠️ ទម្រង់ប្រើប្រាស់: <code>/addstock &lt;product_id&gt; &lt;account_content&gt;</code>', { parse_mode: 'HTML' });
  }

  const prodId = Number(parts[1]);
  const content = parts.slice(2).join(' ');

  db.prepare('INSERT INTO stock_items (product_id, content) VALUES (?, ?)').run(prodId, content);
  await ctx.reply(`✅ បានបញ្ចូលស្តុកថ្មីទៅកាន់ទំនិញ ID <b>#${prodId}</b> រួចរាល់!`, { parse_mode: 'HTML' });
});

// ផ្ញើសារផ្សាយពាណិជ្ជកម្មទៅសមាជិកទាំងអស់ (/broadcast <message>)
bot.command('broadcast', async (ctx) => {
  if (ctx.from.id !== ADMIN_ID) return;
  const text = ctx.message.text.replace('/broadcast', '').trim();
  if (!text) {
    return ctx.reply('⚠️ សូមបញ្ចូលសារដែលចង់ផ្ញើ: <code>/broadcast ជំរាបសួរ...</code>', { parse_mode: 'HTML' });
  }

  const users = db.prepare('SELECT telegram_id FROM users').all();
  let success = 0;
  for (const u of users) {
    try {
      await bot.api.sendMessage(u.telegram_id, `📢 <b>ដំណឹងពិសេស៖</b>\n\n${text}`, { parse_mode: 'HTML' });
      success++;
      await new Promise(r => setTimeout(r, 40)); // Rate limiting
    } catch (e) {
      // User blocked bot
    }
  }

  await ctx.reply(`✅ ផ្ញើសារដំណឹងបានជោគជ័យទៅកាន់សមាជិក <b>${success}/${users.length}</b> នាក់!`, { parse_mode: 'HTML' });
});

// ចាប់ផ្ដើមដំណើរការ Bot
bot.start({
  onStart: (info) => {
    console.log(`🚀 Telegram Shop Bot កំពុងដំណើរការ: @${info.username}`);
  }
});
