const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get('/', (req, res) => {
  res.send('Bot Telegram đang chạy 24/7!');
});

let depositBonusPercent = 0;
let referralCommissionPercent = 10;

function removeAccentsAndUpperCase(str) {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .trim();
}

app.post('/webhook/sepay', async (req, res) => {
  try {
    const data = req.body;
    console.log('👉 Nhận Webhook SePay:', data);

    const sepayContent = (data.content || data.description || '').toLowerCase();
    const transferAmount = parseInt(data.transferAmount || data.amount || 0, 10);

    if (!transferAmount || !sepayContent) {
      return res.status(200).json({ success: false, message: 'Dữ liệu không hợp lệ' });
    }

    const pendingDeposits = await Deposit.find({
      amount: transferAmount,
      status: 'pending'
    });

    let pendingDeposit = null;

    for (const dep of pendingDeposits) {
      const dbContent = dep.content.toLowerCase();
      if (sepayContent.includes(dbContent)) {
        pendingDeposit = dep;
        break;
      }
    }

    if (!pendingDeposit) {
      const allUsers = await User.find({ fullName: { $ne: null } });
      for (const u of allUsers) {
        const nameClean = u.fullName.toLowerCase();
        if (sepayContent.includes(nameClean)) {
          pendingDeposit = {
            userId: u.userId,
            amount: transferAmount,
            status: 'pending',
            content: u.fullName
          };
          break;
        }
      }
    }

    if (pendingDeposit) {
      if (pendingDeposit.save) {
        pendingDeposit.status = 'success';
        await pendingDeposit.save();
      }

      let finalReceiveAmount = transferAmount;
      let bonusAmount = 0;

      if (depositBonusPercent > 0) {
        bonusAmount = Math.floor((transferAmount * depositBonusPercent) / 100);
        finalReceiveAmount = transferAmount + bonusAmount;
      }

      const user = await User.findOneAndUpdate(
        { userId: pendingDeposit.userId },
        { $inc: { balance: finalReceiveAmount, total_deposited: transferAmount } },
        { new: true, upsert: true }
      );

      let msgText = `🎉 NẠP TIỀN TỰ ĐỘNG THÀNH CÔNG!\n\n` +
                    `💵 Số tiền chuyển: ${transferAmount.toLocaleString()}đ\n`;
      
      if (bonusAmount > 0) {
        msgText += `🎁 Khuyến mãi (${depositBonusPercent}%): +${bonusAmount.toLocaleString()}đ\n` +
                   `💰 Tổng nhận vào ví: +${finalReceiveAmount.toLocaleString()}đ\n`;
      } else {
        msgText += `💰 Số tiền nhận: +${transferAmount.toLocaleString()}đ\n`;
      }

      msgText += `💳 Số dư ví hiện tại: ${user.balance.toLocaleString()}đ`;

      bot.sendMessage(pendingDeposit.userId, msgText).catch(() => {});

      const adminMsg = `🚨 THÔNG BÁO NẠP TIỀN THÀNH CÔNG (QR)\n\n` +
                       `👤 Khách hàng: ${user.fullName || 'Chưa cập nhật'} (ID: ${pendingDeposit.userId})\n` +
                       `💵 Số tiền nạp: ${transferAmount.toLocaleString()}đ\n` +
                       (bonusAmount > 0 ? `🎁 Khuyến mãi (+${depositBonusPercent}%): +${bonusAmount.toLocaleString()}đ\n` : '') +
                       `💰 Tổng thực nhận: ${finalReceiveAmount.toLocaleString()}đ\n` +
                       `💳 Số dư mới của khách: ${user.balance.toLocaleString()}đ\n` +
                       `📝 Nội dung CK: ${data.content || data.description || 'N/A'}`;

      bot.sendMessage(ADMIN_ID, adminMsg).catch(() => {});

      if (referralCommissionPercent > 0 && user.referredBy) {
        const commission = Math.floor((transferAmount * referralCommissionPercent) / 100);
        if (commission > 0) {
          const referrer = await User.findOneAndUpdate(
            { userId: user.referredBy },
            { $inc: { balance: commission, total_commission: commission } },
            { new: true }
          );

          if (referrer) {
            bot.sendMessage(
              user.referredBy,
              `🎁 NHẬN HOA HỒNG GIỚI THIỆU!\n\n` +
              `👤 Bạn bè (ID: ${pendingDeposit.userId}) vừa nạp thành công ${transferAmount.toLocaleString()}đ.\n` +
              `💰 Hoa hồng nhận được (${referralCommissionPercent}%): +${commission.toLocaleString()}đ\n` +
              `💳 Số dư ví hiện tại: ${referrer.balance.toLocaleString()}đ`
            ).catch(() => {});
          }
        }
      }
    }

    res.status(200).json({ success: true });
  } catch (err) {
    console.error('Lỗi Webhook nạp tiền:', err.message);
    res.status(500).json({ success: false });
  }
});

app.listen(PORT, () => {
  console.log(`Server HTTP đang chạy trên cổng ${PORT}`);
});

const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const mongoose = require('mongoose');
const { authenticator } = require('otplib');

const MONGO_URI = process.env.MONGODB_URI || 'mongodb+srv://hoantienlach_db_user:hoantienlach@cluster0.lruwdot.mongodb.net/?appName=Cluster0';

// 📌 DATABASE MODELS
const userSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  balance: { type: Number, default: 0 },
  total_deposited: { type: Number, default: 0 },
  referredBy: { type: String, default: null },
  referralCount: { type: Number, default: 0 },
  total_commission: { type: Number, default: 0 },
  fullName: { type: String, default: null }
});
const User = mongoose.model('User', userSchema);

const depositSchema = new mongoose.Schema({
  orderId: { type: String, required: true, unique: true },
  userId: { type: String, required: true },
  amount: { type: Number, required: true },
  content: { type: String, required: true },
  status: { type: String, default: 'pending' },
  createdAt: { type: Date, default: Date.now, expires: 600 }
});
const Deposit = mongoose.model('Deposit', depositSchema);

const orderSchema = new mongoose.Schema({
  reqId: { type: String, required: true, unique: true },
  userId: { type: String, required: true },
  price: { type: Number, required: true },
  serviceName: { type: String },
  status: { type: String, default: 'pending' },
  refundAutoCredited: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now, expires: 86400 }
});
const Order = mongoose.model('Order', orderSchema);

const configSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  isMaintenanceMode: { type: Boolean, default: false },
  allowedUsers: { type: [String], default: [] }
});
const Config = mongoose.model('Config', configSchema);

let isMaintenanceMode = false;
let allowedMaintenanceUsers = [];

async function loadSystemConfig() {
  try {
    let conf = await Config.findOne({ key: 'system_settings' });
    if (!conf) {
      conf = await Config.create({ key: 'system_settings', isMaintenanceMode: false, allowedUsers: [] });
    }
    isMaintenanceMode = conf.isMaintenanceMode;
    allowedMaintenanceUsers = conf.allowedUsers || [];
    console.log(`⚙️ Trạng thái bảo trì từ DB: ${isMaintenanceMode ? 'ĐANG BẬT 🔴' : 'ĐANG TẮT 🟢'}`);
  } catch (err) {
    console.error('Lỗi load cấu hình hệ thống:', err.message);
  }
}

mongoose.connect(MONGO_URI)
  .then(() => {
    console.log('✅ Đã kết nối thành công tới MongoDB Atlas!');
    loadSystemConfig();
  })
  .catch(err => console.error('❌ Lỗi kết nối MongoDB:', err.message));

async function getUser(userId) {
  let user = await User.findOne({ userId: userId });
  if (!user) {
    user = await User.create({ userId: userId, balance: 0, total_deposited: 0 });
  }
  return user;
}

const token = process.env.BOT_TOKEN || '8151870148:AAHdqXysbRCDq0JHaBCqhpWzAXBFCnEi5cg';
const bot = new TelegramBot(token, { polling: true });

let isPollingRestarting = false;

async function restartBotPolling(reason = '') {
  if (isPollingRestarting) return;
  isPollingRestarting = true;
  console.warn(`♻️ Đang khởi động lại Telegram polling sau 5s${reason ? ` (${reason})` : ''}...`);
  try {
    if (bot.isPolling()) {
      await bot.stopPolling();
    }
  } catch (e) {}

  setTimeout(async () => {
    try {
      await bot.startPolling();
      console.log('✅ Đã khởi động lại Telegram polling thành công!');
    } catch (err) {
      console.error('❌ Lỗi khi startPolling lại:', err.message);
    } finally {
      isPollingRestarting = false;
    }
  }, 5000);
}

bot.on('polling_error', (err) => {
  const errCode = err.code || err.message || 'UNKNOWN';
  console.error('❌ Lỗi polling Telegram:', errCode);
  if (String(errCode).includes('EFATAL') || String(err.message || '').includes('EFATAL')) {
    restartBotPolling('EFATAL');
  }
});

let botUsername = 'htlach_bot';
bot.getMe().then(me => {
  if (me && me.username) botUsername = me.username;
}).catch(() => {});

const API_KEY_GMAILOTP = '6565dd2cdb5945cea58563c10af9ca6e';
const API_KEY_NPA = 'cmsnpa_2PW1uwK_Pw8wGjIcztt7lMPP336E0l4veVsM7rVvMRU';
const API_KEY_MEOOTP = process.env.MEOOTP_API_KEY || '';
const ADMIN_ID = '5426720868'; 

const REQUIRED_CHANNEL = '@htlach'; 
const INVITE_LINK = 'https://t.me/+TDKbQXkqoV5hZmQ1'; 

const cooldowns = new Map();
const COOLDOWN_TIME = 3000;
const userState = new Map();
const tempDepositData = new Map();

function checkSpam(userId) {
  if (userId.toString() === ADMIN_ID) return false;
  const now = Date.now();
  const lastTime = cooldowns.get(userId) || 0;
  if (now - lastTime < COOLDOWN_TIME) {
    return true;
  }
  cooldowns.set(userId, now);
  return false;
}

async function checkUserMembership(userId) {
  if (userId.toString() === ADMIN_ID) return true;
  try {
    const chatMember = await bot.getChatMember(REQUIRED_CHANNEL, userId);
    const status = chatMember.status;
    return (status === 'creator' || status === 'administrator' || status === 'member');
  } catch (err) {
    console.error('Lỗi check membership:', err.message);
    return false;
  }
}

let npaServiceIds = {
  shopee_indo: 'dyn_sopi_indo',
  shopee_tl: 'dyn_86a0db7d3c',
  shopee_call: 'dyn_d8f753cd7c',
  shopee_bo: 'dyn_a3a3ad627f',
  shopee_trau: 'dyn_ab1eb87836'
};

async function updateNpaServiceIds() {
  try {
    const res = await axios.get('https://otpapi.cmsnpa.com/api/v1/services');
    if (res.data && res.data.services && Array.isArray(res.data.services)) {
      res.data.services.forEach(srv => {
        const label = (srv.label || '').toLowerCase();

        if (label.includes('http') || label.includes('cmsnpa.com') || label.includes('grab') || label.includes('grap')) {
          return;
        }

        if (label.includes('sopi indonesia') || label.includes('shopee indonesia') || label.includes('sopi indo')) {
          npaServiceIds.shopee_indo = srv.id;
        }
        else if (label.includes('shopee đá') || label.includes('call') || label.includes('cấm lộc')) {
          npaServiceIds.shopee_call = srv.id;
        } 
        else if (label.includes('shopee bò') || label.includes('shopee bo') || label.includes('mượt')) {
          npaServiceIds.shopee_bo = srv.id;
        } 
        else if (label.includes('shopee trâu') || label.includes('shopee trau')) {
          npaServiceIds.shopee_trau = srv.id;
        } 
        else if (label.includes('sóp bi new') || label.includes('shopee new') || label.includes('sóp bi') || label.includes('shopee')) {
          npaServiceIds.shopee_tl = srv.id;
        }
      });
      console.log('✅ Đã cập nhật danh sách ID dịch vụ cổng phụ:', npaServiceIds);
    }
  } catch (err) {
    console.error('❌ Lỗi cập nhật service IDs:', err.message);
  }
}
updateNpaServiceIds();

async function setupBotCommands() {
  try {
    await bot.setMyCommands([
      { command: 'start', description: 'Mở menu thuê số & ví' }
    ], {
      scope: { type: 'all_private_chats' }
    });

    await bot.setMyCommands([
      { command: 'start', description: 'Mở menu thuê số & ví' },
      { command: 'checkuser', description: 'Admin: Kiểm tra số dư & đơn gần nhất theo ID' },
      { command: 'nap', description: 'Admin: Nạp tiền qua tên hoặc ID' },
      { command: 'tru', description: 'Admin: Trừ tiền qua tên' },
      { command: 'hoan', description: 'Admin: Hoàn tiền qua 1 hoặc nhiều mã đơn' },
      { command: 'setnap', description: 'Admin: Điều chỉnh tổng nạp qua tên' },
      { command: 'km', description: 'Admin: Cài đặt % khuyến mãi nạp' },
      { command: 'hoahong', description: 'Admin: Cài đặt % hoa hồng giới thiệu' },
      { command: 'baotri', description: 'Admin: Bật/Tắt chế độ bảo trì' },
      { command: 'baotri_cho', description: 'Admin: Thêm ID user được dùng khi bảo trì' },
      { command: 'baotri_xoa', description: 'Admin: Xóa ID user khỏi danh sách bảo trì' },
      { command: 'updatenpa', description: 'Admin: Quét & cập nhật lại ID dịch vụ' },
      { command: 'sendall', description: 'Admin: Gửi thông báo toàn bộ user' }
    ], {
      scope: { type: 'chat', chat_id: ADMIN_ID }
    });
  } catch (e) {
    console.error('Lỗi cài đặt setMyCommands:', e.message);
  }
}
setupBotCommands();

function getServiceInfo(action) {
  const map = {
    'rent_tt_us10': { name: 'TikTok US +1', price: 1200, service_id: '19272', provider: 'gmailotp' },
    'rent_tt_us9': { name: 'TikTok US +1', price: 1200, service_id: '19194', provider: 'gmailotp' },
    'rent_tt_indo19': { name: 'TikTok Indonesia +62', price: 1200, service_id: '19173', provider: 'gmailotp' },
    'rent_tt_indo21': { name: 'TikTok Indonesia +62', price: 1200, service_id: '19244', provider: 'gmailotp' },
    'rent_tt_chile12': { name: 'TikTok Chile +56', price: 1200, service_id: '26145', provider: 'gmailotp' },
    'rent_tt_chile7': { name: 'TikTok Chile +56', price: 1200, service_id: '3421', provider: 'gmailotp' },
    'rent_tt_colombia7': { name: 'TikTok Colombia +57', price: 1200, service_id: '3429', provider: 'gmailotp' },
    'rent_tt_colombia8': { name: 'TikTok Colombia +57', price: 1200, service_id: '3430', provider: 'gmailotp' },

    'rent_sp_indo_apex': {
      name: 'Shopee (+62) - OTP Thường',
      price: 1000,
      service_code: 'ka',
      country_id: 6,
      server_tier: 'vip_apex',
      offer_token: '',
      provider: 'meootp'
    },
    'rent_tt_indo_apex': {
      name: 'TikTok (+62) - OTP Thường',
      price: 1000,
      service_code: 'lf',
      country_id: 6,
      server_tier: 'vip_apex',
      offer_token: '',
      provider: 'meootp'
    },
    'rent_sp_indo_vip': {
      name: 'Shopee (+62) - OTP VIP',
      price: 1200,
      service_code: 'ka',
      country_id: 6,
      server_tier: 'vip_sms',
      offer_token: '',
      provider: 'meootp'
    },
    'rent_tt_indo_vip': {
      name: 'TikTok (+62) - OTP VIP',
      price: 1200,
      service_code: 'lf',
      country_id: 6,
      server_tier: 'vip_sms',
      offer_token: '',
      provider: 'meootp'
    },

    'rent_vn_shopee_indo': { name: 'Shopee 1', price: 1200, service_id: npaServiceIds.shopee_indo, provider: 'npa' },
    'rent_vn_shopee_tl': { name: 'Shopee 2', price: 4500, service_id: npaServiceIds.shopee_tl, provider: 'npa' },
    'rent_vn_shopee_bo': { name: 'Shopee 3', price: 4000, service_id: npaServiceIds.shopee_bo, provider: 'npa' },
    'rent_vn_shopee_trau': { name: 'Shopee 4', price: 4000, service_id: npaServiceIds.shopee_trau, provider: 'npa' },
    'rent_vn_shopee_call': { name: 'Shopee 5', price: 3000, service_id: npaServiceIds.shopee_call, provider: 'npa' }
  };
  return map[action];
}

async function sendMainMenu(chatId, userId) {
  userState.delete(userId);
  tempDepositData.delete(userId);
  const user = await getUser(userId);
  const userBalance = (user.balance || 0).toLocaleString();
  const userDeposited = (user.total_deposited || 0).toLocaleString();

  let menuText = `🤖 HỆ THỐNG THUÊ SỐ TỰ ĐỘNG & 2FA\n` +
                 `👤 ID của bạn: ${userId}\n` +
                 `💰 Số dư ví: ${userBalance}đ\n` +
                 `💳 Tổng đã nạp: ${userDeposited}đ\n`;

  if (depositBonusPercent > 0) {
    menuText += `🎁 Khuyến mãi nạp hiện tại: Tặng thêm +${depositBonusPercent}% vào ví!\n`;
  }

  menuText += `\n👉 Mẹo: Dán trực tiếp chuỗi 2FA hoặc Secret Key vào đây bất kỳ lúc nào để lấy mã OTP 6 số!`;

  if (userId === ADMIN_ID) {
    const users = await User.find({});
    const totalUsers = users.length;
    let totalDepositedAll = 0;
    let totalBalanceAll = 0;

    users.forEach(u => { 
      totalDepositedAll += (u.total_deposited || 0); 
      totalBalanceAll += (u.balance || 0);
    });

    menuText += `\n\n📊 THỐNG KÊ HỆ THỐNG:\n` +
                `👥 Tổng thành viên: ${totalUsers} người\n` +
                `💵 Tổng tiền nạp toàn bộ (gồm Admin): ${totalDepositedAll.toLocaleString()}đ\n` +
                `💰 Tổng số dư hiện tại trong ví: ${totalBalanceAll.toLocaleString()}đ\n` +
                `🎁 Mức khuyến mãi nạp: ${depositBonusPercent}%\n` +
                `🤝 Hoa hồng giới thiệu: ${referralCommissionPercent}%\n` +
                `🛠️ Trạng thái bảo trì: ${isMaintenanceMode ? 'ĐANG BẬT 🔴' : 'ĐANG TẮT 🟢'}\n` +
                `👥 Danh sách ngoại lệ bảo trì: ${allowedMaintenanceUsers.length > 0 ? allowedMaintenanceUsers.join(', ') : 'Trống'}`;
  }

  bot.sendMessage(chatId, menuText, {
    reply_markup: {
      inline_keyboard: [
        [{ text: '🎵 Thuê TikTok', callback_data: 'menu_tiktok' }],
        [{ text: '🛍️ Thuê số Shopee', callback_data: 'menu_indo' }],
        [{ text: '🇻🇳 Thuê Số VN', callback_data: 'menu_vn' }],
        [{ text: '💳 Nạp tiền tự động', callback_data: 'menu_nap' }],
        [{ text: '🔗 Giới thiệu bạn bè', callback_data: 'menu_ref' }],
        [
          { text: '💰 Kiểm tra số dư', callback_data: 'check_balance' },
          { text: '📞 Hỗ trợ Admin', url: 'https://t.me/phanhe' }
        ]
      ]
    }
  });
}

async function sendReferralMenu(chatId, userId, messageId) {
  userState.delete(userId);
  const user = await getUser(userId);
  const refCount = user.referralCount || 0;
  const totalComm = (user.total_commission || 0).toLocaleString();
  const refLink = `https://t.me/${botUsername}?start=ref_${userId}`;

  const text = `🔗 GIỚI THIỆU BẠN BÈ\n` +
               `-----------------------------------\n\n` +
               `Chia sẻ link dưới đây cho bạn bè. Khi họ nạp tiền, bạn tự động nhận ${referralCommissionPercent}% hoa hồng mỗi lần họ nạp tiền.\n\n` +
               `👥 Đã giới thiệu: ${refCount} người\n` +
               `💰 Tổng hoa hồng đã nhận: ${totalComm}đ\n\n` +
               `🔗 Link giới thiệu của bạn:\n` +
               `${refLink}`;

  const shareText = encodeURIComponent(`🤖 Thuê số OTP tự động giá siêu rẻ & lấy mã 2FA cực nhanh tại đây: ${refLink}`);
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${shareText}`;

  const replyMarkup = {
    inline_keyboard: [
      [{ text: '📬 Chia sẻ ngay', url: shareUrl }],
      [{ text: '🏠 Trang chủ', callback_data: 'back_main' }]
    ]
  };

  bot.deleteMessage(chatId, messageId).catch(() => {});
  bot.sendMessage(chatId, text, {
    reply_markup: replyMarkup,
    disable_web_page_preview: true
  });
}

async function sendDepositMenu(chatId, messageId = null) {
  let text = `💰 NẠP TIỀN TỰ ĐỘNG\n`;
  if (depositBonusPercent > 0) {
    text += `🎁 Đang có chương trình khuyến mãi: Tặng ngay +${depositBonusPercent}% giá trị nạp!\n\n`;
  }
  text += `Chọn nhanh số tiền hoặc bấm nhập số tiền khác (Tối thiểu 10.000đ):`;

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '10.000đ', callback_data: 'dep_10000' },
        { text: '20.000đ', callback_data: 'dep_20000' }
      ],
      [
        { text: '50.000đ', callback_data: 'dep_50000' },
        { text: '100.000đ', callback_data: 'dep_100000' }
      ],
      [{ text: '✏️ Nhập số tiền khác', callback_data: 'dep_custom' }],
      [{ text: '🏠 Trang chủ', callback_data: 'back_main' }]
    ]
  };

  if (messageId) {
    bot.editMessageText(text, { chat_id: chatId, message_id: messageId, reply_markup: replyMarkup }).catch(() => {});
  } else {
    bot.sendMessage(chatId, text, { reply_markup: replyMarkup });
  }
}

async function createAndSendQR(chatId, userId, amount, fullName) {
  const content = `${fullName} chuyen tien`;
  const orderId = 'ORD' + Date.now();

  await Deposit.create({ orderId, userId, amount, content, status: 'pending' });

  const bankId = 'MBBank'; 
  const accountNo = '0382936287'; 
  const accountName = 'DINH VAN LINH';
  
  const qrUrl = `https://vietqr.app/img?bank=${bankId}&acc=${accountNo}&amount=${amount}&memo=${encodeURIComponent(content)}&holder=${encodeURIComponent(accountName)}&template=compact&showinfo=true`;

  let caption = `💰 THÔNG TIN CHUYỂN KHOẢN (MB BANK)\n\n` +
                `🏛️ Ngân hàng: MB Bank (MB)\n` +
                `💳 Số tài khoản: \`${accountNo}\`\n` +
                `👤 Chủ tài khoản: *${accountName}*\n` +
                `💵 Số tiền: *${amount.toLocaleString()}đ*\n` +
                `📝 Nội dung chuyển khoản: \`${content}\`\n\n`;

  if (depositBonusPercent > 0) {
    const bonusVal = Math.floor((amount * depositBonusPercent) / 100);
    const totalVal = amount + bonusVal;
    caption += `🎁 Khuyến mãi (+${depositBonusPercent}%): +${bonusVal.toLocaleString()}đ\n` +
               `💰 Nhận thực tế vào ví: *${totalVal.toLocaleString()}đ*\n\n`;
  }

  caption += `⚠️ *LƯU Ý:* Vui lòng chuyển **ĐÚNG NỘI DUNG** bên trên để tiền vào ví tự động sau vài giây!\n` +
             `⏰ Mã QR có hiệu lực trong vòng **10 PHÚT**.`;

  bot.sendPhoto(chatId, qrUrl, {
    parse_mode: 'Markdown',
    caption: caption,
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔄 Kiểm tra số dư', callback_data: 'check_balance' }],
        [{ text: '💰 Tạo QR khác', callback_data: 'menu_nap' }],
        [{ text: '🏠 Trang chủ', callback_data: 'back_main' }]
      ]
    }
  }).catch((err) => {
    console.error('Lỗi sendPhoto QR:', err.message);
    bot.sendMessage(chatId, caption, {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔄 Kiểm tra số dư', callback_data: 'check_balance' }],
          [{ text: '💰 Tạo QR khác', callback_data: 'menu_nap' }],
          [{ text: '🏠 Trang chủ', callback_data: 'back_main' }]
        ]
      }
    });
  });
}

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id.toString();
  const text = msg.text;

  if (!text) return;

  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    if (text.startsWith('/start')) {
      return bot.sendMessage(
        chatId,
        `👋 Xin chào @${msg.from.username || msg.from.first_name || 'bạn'}!\n` +
        `👉 Vui lòng **nhắn riêng cho bot** để sử dụng dịch vụ thuê số và nạp tiền nhé!`,
        {
          reply_to_message_id: msg.message_id,
          reply_markup: {
            inline_keyboard: [
              [{ text: '💬 Nhắn riêng cho Bot ngay', url: `https://t.me/${botUsername}?start=from_group` }]
            ]
          }
        }
      ).catch(() => {});
    }
    return;
  }

  const isJoined = await checkUserMembership(userId);
  if (!isJoined && userId !== ADMIN_ID) {
    return bot.sendMessage(
      chatId, 
      `⚠️ BẠN CHƯA THAM GIA NHÓM!\n\n` +
      `👉 Vui lòng tham gia nhóm chính thức của hệ thống để sử dụng đầy đủ các tính năng thuê số và nạp tiền tự động.`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔗 Tham gia nhóm ngay', url: INVITE_LINK }],
            [{ text: '🔄 Đã tham gia, bấm để tiếp tục /start', callback_data: 'back_main' }]
          ]
        }
      }
    );
  }

  if (isMaintenanceMode && userId !== ADMIN_ID && !allowedMaintenanceUsers.includes(userId)) {
    return bot.sendMessage(chatId, `🛠️ HỆ THỐNG ĐANG BẢO TRÌ\n\nBot hiện đang tạm dừng hoạt động để nâng cấp và sửa lỗi. Vui lòng quay lại sau!`);
  }

  if (checkSpam(userId)) {
    return bot.sendMessage(chatId, `⚠️ Bạn thao tác quá nhanh! Vui lòng đợi vài giây trước khi tiếp tục.`).catch(() => {});
  }

  if (userState.get(userId) === 'awaiting_fullname') {
    const rawFullName = removeAccentsAndUpperCase(text);
    const isValidName = /^[A-Z\s]+$/.test(rawFullName);

    if (!isValidName || rawFullName.length < 3 || !rawFullName.includes(' ')) {
      return bot.sendMessage(chatId, `⚠️ Họ và tên không hợp lệ!\nVui lòng chỉ nhập đầy đủ Họ và Tên bằng chữ cái không dấu (Ví dụ: Hoang Van Khanh):`);
    }

    const proposedContent = `${rawFullName} chuyen tien`;

    const existingContent = await Deposit.findOne({ content: proposedContent, status: 'pending' });
    if (existingContent) {
      return bot.sendMessage(chatId, `❌ Họ và tên này đang được sử dụng trong một giao dịch khác hoặc đã tồn tại!\n\nVui lòng nhập Họ và Tên khác (hoặc thêm tên đệm):`);
    }

    await User.updateOne({ userId: userId }, { fullName: rawFullName });

    const amount = tempDepositData.get(userId) || 10000;
    userState.delete(userId);
    tempDepositData.delete(userId);

    return createAndSendQR(chatId, userId, amount, rawFullName);
  }

  if (userState.get(userId) === 'awaiting_deposit_amount') {
    const cleanNumberText =
