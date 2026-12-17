const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const https = require('https');

const TOKEN = process.env.BOT_TOKEN;
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://coldbetblock-boop.github.io/checkers-stars/?v=12';
const PORT = process.env.PORT || 3000;
const ADMIN_ID = 787565751;

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// КАТАЛОГ ТОВАРОВ (Оставлен для совместимости со старыми админ-командами)
const SHOP_CATALOG = {
    piece_wooden: { category: 'pieces', price: 25 },
    piece_silver: { category: 'pieces', price: 75 },
    piece_golden: { category: 'pieces', price: 200 },
    piece_ice: { category: 'pieces', price: 350 },
    piece_inferno: { category: 'pieces', price: 500 },
    piece_cosmic: { category: 'pieces', price: 1000 },
    king_royal: { category: 'kings', price: 100 },
    king_ice: { category: 'kings', price: 200 },
    king_fire: { category: 'kings', price: 300 },
    king_dark: { category: 'kings', price: 500 },
    board_wood: { category: 'boards', price: 50 },
    board_marble: { category: 'boards', price: 150 },
    board_frozen: { category: 'boards', price: 300 },
    board_royal: { category: 'boards', price: 500 },
    eff_fire_move: { category: 'eff_move', price: 100 },
    eff_ice_move: { category: 'eff_move', price: 150 },
    eff_lightning_cap: { category: 'eff_capture', price: 200 },
    eff_king_trans: { category: 'eff_king', price: 250 },
    eff_golden_win: { category: 'eff_victory', price: 300 },
    eff_defeat: { category: 'eff_defeat', price: 100 },
    eff_win_streak: { category: 'eff_streak', price: 350 },
    prof_frame_gold: { category: 'frame', price: 100 },
    prof_frame_dia: { category: 'frame', price: 200 },
    prof_frame_anim: { category: 'frame', price: 350 },
    prof_nick_color: { category: 'nick', price: 150 },
    prof_badge_champ: { category: 'badge', price: 250 },
    prof_badge_legend: { category: 'badge', price: 400 },
    prof_bg_prem: { category: 'bg', price: 200 }
};

const VIP_PLANS = {
    vip_7: { days: 7, stars: 99, label: 'VIP 7 дней' },
    vip_30: { days: 30, stars: 299, label: 'VIP 30 дней' },
    vip_90: { days: 90, stars: 799, label: 'VIP 90 дней' },
    vip_forever: { days: -1, stars: 1499, label: 'VIP Навсегда' }
};

const ELITE_PLANS = {
    elite_7: { days: 7, stars: 299, label: 'ELITE 7 дней' },
    elite_30: { days: 30, stars: 999, label: 'ELITE 30 дней' },
    elite_90: { days: 90, stars: 2499, label: 'ELITE 90 дней' },
    elite_forever: { days: -1, stars: 4999, label: 'ELITE Навсегда' }
};

const DB_FILE = './db.json';
let db = { users: {} };
if (fs.existsSync(DB_FILE)) {
    try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {}
}
function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getUser(id, defaultName) {
    const uid = String(id);
    if (!db.users[uid]) {
        db.users[uid] = {
            id: uid,
            name: defaultName || 'Игрок',
            ava: '♟️',
            bio: 'Готов к партии в русские шашки!',
            pts: 1000,
            diamonds: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            streak: 0,
            vipUntil: 0,
            eliteUntil: 0,
            inventory: ['piece_default', 'king_default', 'board_default'],
            equipped: {
                pieces: 'piece_default',
                kings: 'king_default',
                boards: 'board_default',
                eff_move: null,
                eff_capture: null,
                eff_king: null,
                eff_victory: null,
                eff_defeat: null,
                eff_streak: null,
                frame: null,
                nick: null,
                badge: null,
                bg: null
            }
        };
        saveDB();
    }
    if (db.users[uid].vipUntil === undefined) db.users[uid].vipUntil = 0;
    if (db.users[uid].draws === undefined) db.users[uid].draws = 0;
    if (!db.users[uid].inventory) db.users[uid].inventory = ['piece_default', 'king_default', 'board_default'];
    if (!db.users[uid].equipped) db.users[uid].equipped = { pieces: 'piece_default', kings: 'king_default', boards: 'board_default' };
    return db.users[uid];
}

function formatUser(u) {
    const isElite = u.eliteUntil === -1 || (u.eliteUntil && u.eliteUntil > Date.now());
    const isVip = isElite || u.vipUntil === -1 || (u.vipUntil && u.vipUntil > Date.now());
    return { ...u, isVip, isElite };
}

function getLeaderboard() {
    return Object.values(db.users)
        .map(u => ({
            id: u.id,
            name: u.name || 'Игрок',
            ava: u.ava || '♟️',
            pts: u.pts || 1000
        }))
        .sort((a, b) => b.pts - a.pts)
        .slice(0, 50);
}

const onlineClients = new Map();
function syncAdminUI(userId, user) {
    const clientWs = onlineClients.get(String(userId));
    if (clientWs && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
    }
}

let bot = null;
if (TOKEN) {
    bot = new TelegramBot(TOKEN, { polling: true });

    // --- АДМИН-ПАНЕЛЬ (ТОЛЬКО ДЛЯ ID 787565751) ---
    bot.onText(/\/admin/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        const helpText = [
            '🛠 *Админ-панель Checkers Stars*',
            '',
            '`/add 50000` — начислить себе бриллианты 💎',
            '`/pts 2500` — установить себе рейтинг PTS',
            '`/vip` — включить VIP Навсегда 💠',
            '`/elite` — включить ELITE Навсегда 👑',
            '`/unlockall` — открыть все скины в инвентаре 🎁',
            '`/give ID 500` — выдать бриллианты игроку по ID',
            '`/stats` — статистика сервера и онлайн 📊',
            '`/broadcast Текст` — рассылка всем игрокам 📢',
            '`/backup` — скачать резервную копию базы 💾',
            '',
            '_Чтобы восстановить базу после перезапуска сервера, просто отправьте боту файл db.json_'
        ].join('\n');
        bot.sendMessage(msg.chat.id, helpText, { parse_mode: 'Markdown' });
    });

    bot.onText(/\/add (\d+)/, (msg, match) => {
        if (msg.from.id !== ADMIN_ID) return;
        const amount = Number(match[1]);
        const user = getUser(msg.from.id, msg.from.first_name);
        user.diamonds += amount;
        saveDB();
        syncAdminUI(msg.from.id, user);
        bot.sendMessage(msg.chat.id, `✅ Начислено +${amount} 💎! Ваш баланс: ${user.diamonds} 💎`);
    });

    bot.onText(/\/pts (\d+)/, (msg, match) => {
        if (msg.from.id !== ADMIN_ID) return;
        const pts = Number(match[1]);
        const user = getUser(msg.from.id, msg.from.first_name);
        user.pts = pts;
        saveDB();
        syncAdminUI(msg.from.id, user);
        bot.sendMessage(msg.chat.id, `🏆 Ваш рейтинг обновлён: ${user.pts} PTS`);
    });

    bot.onText(/\/vip/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        const user = getUser(msg.from.id, msg.from.first_name);
        user.vipUntil = -1;
        saveDB();
        syncAdminUI(msg.from.id, user);
        bot.sendMessage(msg.chat.id, `💠 Статус VIP Навсегда активирован!`);
    });

    bot.onText(/\/elite/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        const user = getUser(msg.from.id, msg.from.first_name);
        user.eliteUntil = -1;
        saveDB();
        syncAdminUI(msg.from.id, user);
        bot.sendMessage(msg.chat.id, `👑 Статус ELITE Навсегда активирован!`);
    });

    bot.onText(/\/unlockall/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        const user = getUser(msg.from.id, msg.from.first_name);
        const allIds = Object.keys(SHOP_CATALOG);
        user.inventory = Array.from(new Set([...user.inventory, ...allIds]));
        saveDB();
        syncAdminUI(msg.from.id, user);
        bot.sendMessage(msg.chat.id, `🎁 Все предметы магазина (${allIds.length} шт.) добавлены в ваш инвентарь!`);
    });

    bot.onText(/\/give (\d+) (\d+)/, (msg, match) => {
        if (msg.from.id !== ADMIN_ID) return;
        const targetId = String(match[1]);
        const amount = Number(match[2]);
        const target = getUser(targetId, 'Игрок');
        target.diamonds += amount;
        saveDB();
        syncAdminUI(targetId, target);
        bot.sendMessage(msg.chat.id, `✅ Игроку ${targetId} начислено +${amount} 💎 (Баланс: ${target.diamonds} 💎)`);
    });

    bot.onText(/\/stats/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        const totalUsers = Object.keys(db.users).length;
        const onlineCount = onlineClients.size;
        const activeRooms = rooms.size;
        bot.sendMessage(msg.chat.id, `📊 *Статистика Checkers Stars*\n\n👥 Всего игроков в базе: *${totalUsers}*\n🟢 Сейчас в игре (онлайн): *${onlineCount}*\n⚔️ Идёт матчей: *${activeRooms}*`, { parse_mode: 'Markdown' });
    });

    bot.onText(/\/broadcast (.+)/, async (msg, match) => {
        if (msg.from.id !== ADMIN_ID) return;
        const text = match[1];
        const ids = Object.keys(db.users).filter(id => !id.startsWith('g_'));
        let sent = 0;
        for (const id of ids) {
            try {
                await bot.sendMessage(id, `📢 *Новости Checkers Stars*\n\n${text}`, { parse_mode: 'Markdown' });
                sent++;
            } catch (e) {}
        }
        bot.sendMessage(msg.chat.id, `✅ Рассылка завершена! Доставлено: ${sent} из ${ids.length}`);
    });

    bot.onText(/\/backup/, (msg) => {
        if (msg.from.id !== ADMIN_ID) return;
        saveDB();
        bot.sendDocument(ADMIN_ID, DB_FILE, { caption: `💾 Резервная копия базы (${Object.keys(db.users).length} игроков)` }).catch(console.error);
    });

    // Авто-бэкап базы админу каждые 3 часа
    setInterval(() => {
        if (Object.keys(db.users).length > 0) {
            saveDB();
            bot.sendDocument(ADMIN_ID, DB_FILE, { caption: `🔄 Авто-бэкап базы (${Object.keys(db.users).length} игроков)` }).catch(() => {});
        }
    }, 3 * 60 * 60 * 1000);

    // --- ОБЫЧНЫЕ КОМАНДЫ И ПЛАТЕЖИ ---
    bot.onText(/\/start/, (msg) => {
        bot.sendMessage(msg.chat.id, '♟️ Добро пожаловать в *Checkers Stars*!\n\nРусские шашки с рейтингом (1000 PTS), турнирами 1х1 на Бриллианты и статусами VIP / ELITE.', {
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [[
                    { text: '🎮 Играть в Русские Шашки', web_app: { url: WEBAPP_URL } }
                ]]
            }
        });
    });

    bot.on('pre_checkout_query', (query) => {
        bot.answerPreCheckoutQuery(query.id, true).catch(console.error);
    });

    bot.on('message', async (msg) => {
        if (msg.from && msg.from.id === ADMIN_ID && msg.document && msg.document.file_name === 'db.json') {
            try {
                const fileLink = await bot.getFileLink(msg.document.file_id);
                https.get(fileLink, (res) => {
                    let rawData = '';
                    res.on('data', chunk => rawData += chunk);
                    res.on('end', () => {
                        const parsed = JSON.parse(rawData);
                        if (parsed && parsed.users) {
                            db = parsed;
                            saveDB();
                            bot.sendMessage(ADMIN_ID, `✅ База успешно восстановлена! Загружено игроков: ${Object.keys(db.users).length}`);
                        }
                    });
                });
            } catch (e) {
                bot.sendMessage(ADMIN_ID, `❌ Ошибка восстановления базы: ${e.message}`);
            }
            return;
        }

        if (msg.successful_payment) {
            const payload = JSON.parse(msg.successful_payment.invoice_payload);
            const user = getUser(payload.userId, 'Игрок');

            if (payload.kind === 'diamonds') {
                user.diamonds += Number(payload.amount);
            } else if (payload.kind === 'vip') {
                const plan = VIP_PLANS[payload.planId];
                if (plan) {
                    if (plan.days === -1) {
                        user.vipUntil = -1;
                    } else {
                        const base = (user.vipUntil && user.vipUntil > Date.now()) ? user.vipUntil : Date.now();
                        user.vipUntil = base + plan.days * 24 * 60 * 60 * 1000;
                    }
                }
            } else if (payload.kind === 'elite') {
                const plan = ELITE_PLANS[payload.planId];
                if (plan) {
                    if (plan.days === -1) {
                        user.eliteUntil = -1;
                    } else {
                        const base = (user.eliteUntil && user.eliteUntil > Date.now()) ? user.eliteUntil : Date.now();
                        user.eliteUntil = base + plan.days * 24 * 60 * 60 * 1000;
                    }
                }
            }
            saveDB();
            syncAdminUI(payload.userId, user);
            bot.sendDocument(ADMIN_ID, DB_FILE, { caption: `💰 Новая оплата Stars от ${payload.userId}! Авто-бэкап базы.` }).catch(() => {});
        }
    });
}

app.get('/', (req, res) => {
    res.send('Checkers Stars Server v3 (Draw + VIP + Leaderboard) is running!');
});

// Создание счёта Telegram Stars (1 💎 = 1 ⭐, VIP или ELITE)
app.post('/create-invoice', async (req, res) => {
    try {
        const { userId, kind, amount, planId } = req.body;
        if (!bot) return res.status(500).json({ error: 'Bot token not configured' });

        let title, description, payload, stars;
        if (kind === 'vip') {
            const plan = VIP_PLANS[planId];
            if (!plan) return res.status(400).json({ error: 'Неверный тариф VIP' });
            title = plan.label;
            description = 'Статус VIP в Checkers Stars: доступ к VIP-столам, голубая рамка и значок VIP';
            stars = plan.stars;
            payload = JSON.stringify({ userId: String(userId), kind: 'vip', planId });
        } else if (kind === 'elite') {
            const plan = ELITE_PLANS[planId];
            if (!plan) return res.status(400).json({ error: 'Неверный тариф ELITE' });
            title = plan.label;
            description = 'Статус ELITE в Checkers Stars: закрытые комнаты, золотая рамка и значок ELITE';
            stars = plan.stars;
            payload = JSON.stringify({ userId: String(userId), kind: 'elite', planId });
        } else {
            const count = Math.max(1, Math.floor(Number(amount)));
            title = `${count} Бриллиантов 💎`;
            description = `Пополнение баланса в Checkers Stars (1 💎 = 1 ⭐)`;
            stars = count;
            payload = JSON.stringify({ userId: String(userId), kind: 'diamonds', amount: count });
        }

        const invoiceLink = await bot.createInvoiceLink(title, description, payload, '', 'XTR', [{ label: title, amount: stars }]);
        res.json({ invoiceLink });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// --- ОНЛАЙН МАТЧМЕЙКИНГ ---
const queues = { online: [], vip: [], tourney_10: [], tourney_50: [], tourney_100: [] };
const rooms = new Map();

function removeFromQueues(userId) {
    for (const key in queues) {
        queues[key] = queues[key].filter(item => item.userId !== userId);
    }
}

wss.on('connection', (ws) => {
    let currentUserId = null;

    ws.on('message', (raw) => {
        let data;
        try { data = JSON.parse(raw); } catch (e) { return; }

        if (data.type === 'auth') {
            currentUserId = String(data.userId);
            onlineClients.set(currentUserId, ws);
            const user = getUser(currentUserId, data.name);
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        if (!currentUserId) return;
        const user = getUser(currentUserId);
        const isElite = user.eliteUntil === -1 || (user.eliteUntil && user.eliteUntil > Date.now());
        const isVip = isElite || user.vipUntil === -1 || (user.vipUntil && user.vipUntil > Date.now());

        if (data.type === 'get_leaderboard') {
            ws.send(JSON.stringify({ type: 'leaderboard', players: getLeaderboard() }));
        }

        if (data.type === 'update_profile') {
            if (data.name) user.name = data.name.slice(0, 20);
            if (data.bio !== undefined) user.bio = data.bio.slice(0, 80);
            if (data.ava) user.ava = data.ava;
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        if (data.type === 'buy_shop_item') {
            const item = SHOP_CATALOG[data.itemId];
            if (!item || user.inventory.includes(data.itemId)) return;
            if (user.diamonds < item.price) {
                ws.send(JSON.stringify({ type: 'error', message: 'Недостаточно бриллиантов 💎!' }));
                return;
            }
            user.diamonds -= item.price;
            user.inventory.push(data.itemId);
            user.equipped[item.category] = data.itemId;
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        if (data.type === 'equip_item') {
            const itemId = data.itemId;
            const defaults = ['piece_default', 'king_default', 'board_default'];
            if (defaults.includes(itemId)) {
                const cat = itemId.startsWith('piece') ? 'pieces' : itemId.startsWith('king') ? 'kings' : 'boards';
                user.equipped[cat] = itemId;
                saveDB();
                ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
                return;
            }
            const item = SHOP_CATALOG[itemId];
            if (!item || !user.inventory.includes(itemId)) return;
            if (user.equipped[item.category] === itemId && !['pieces', 'kings', 'boards'].includes(item.category)) {
                user.equipped[item.category] = null;
            } else {
                user.equipped[item.category] = itemId;
            }
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        if (data.type === 'find_match') {
            removeFromQueues(currentUserId);
            const mode = data.mode;
            if (mode === 'vip' && !isVip) {
                ws.send(JSON.stringify({ type: 'error', message: 'VIP-комнаты доступны только владельцам статуса VIP или ELITE!' }));
                return;
            }
            const bet = mode.startsWith('tourney_') ? Number(mode.split('_')[1]) : 0;
            if (bet > 0 && user.diamonds < bet) {
                ws.send(JSON.stringify({ type: 'error', message: 'Недостаточно бриллиантов для ставки!' }));
                return;
            }

            const queue = queues[mode];
            if (!queue) return;

            if (queue.length > 0) {
                const opp = queue.shift();
                const oppUser = getUser(opp.userId);
                const oppWs = onlineClients.get(opp.userId);

                if (!oppWs || oppWs.readyState !== WebSocket.OPEN) {
                    queue.push({ userId: currentUserId });
                    return;
                }

                if (bet > 0) {
                    if (oppUser.diamonds < bet) {
                        queue.push({ userId: currentUserId });
                        return;
                    }
                    user.diamonds -= bet;
                    oppUser.diamonds -= bet;
                    saveDB();
                    ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
                    oppWs.send(JSON.stringify({ type: 'profile_update', user: formatUser(oppUser) }));
                }

                const roomId = `room_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                rooms.set(roomId, { id: roomId, mode, bet, white: opp.userId, black: currentUserId });

                oppWs.send(JSON.stringify({ type: 'match_found', roomId, color: 'w', opponent: formatUser(user), bet }));
                ws.send(JSON.stringify({ type: 'match_found', roomId, color: 'b', opponent: formatUser(oppUser), bet }));
            } else {
                queue.push({ userId: currentUserId });
                ws.send(JSON.stringify({ type: 'searching' }));
            }
        }

        if (data.type === 'cancel_search') removeFromQueues(currentUserId);

        if (data.type === 'move') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            const targetId = room.white === currentUserId ? room.black : room.white;
            const targetWs = onlineClients.get(targetId);
            if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify({ type: 'opp_move', from: data.from, move: data.move }));
            }
        }

        // --- ПРЕДЛОЖЕНИЕ, ОТКЛОНЕНИЕ И ПРИНЯТИЕ НИЧЬЕЙ ---
        if (data.type === 'draw_offer') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            const targetId = room.white === currentUserId ? room.black : room.white;
            const targetWs = onlineClients.get(targetId);
            if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify({ type: 'draw_offer' }));
            }
        }

        if (data.type === 'draw_decline') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            const targetId = room.white === currentUserId ? room.black : room.white;
            const targetWs = onlineClients.get(targetId);
            if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify({ type: 'draw_decline' }));
            }
        }

        if (data.type === 'draw_accept') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            rooms.delete(data.roomId);

            const p1 = getUser(room.white);
            const p2 = getUser(room.black);

            p1.draws = (p1.draws || 0) + 1;
            p2.draws = (p2.draws || 0) + 1;
            p1.streak = 0;
            p2.streak = 0;

            // Возвращаем ставки при ничьей
            if (room.bet > 0) {
                p1.diamonds += room.bet;
                p2.diamonds += room.bet;
            }

            saveDB();

            const ws1 = onlineClients.get(room.white);
            const ws2 = onlineClients.get(room.black);
            const prizeText = room.bet > 0 ? room.bet : 0;

            if (ws1 && ws1.readyState === WebSocket.OPEN) {
                ws1.send(JSON.stringify({ type: 'match_result', draw: true, win: false, ptsDelta: 0, prize: prizeText, user: formatUser(p1) }));
            }
            if (ws2 && ws2.readyState === WebSocket.OPEN) {
                ws2.send(JSON.stringify({ type: 'match_result', draw: true, win: false, ptsDelta: 0, prize: prizeText, user: formatUser(p2) }));
            }
        }

        if (data.type === 'game_over') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            rooms.delete(data.roomId);

            const winnerId = data.winnerId === 'opponent'
                ? (room.white === currentUserId ? room.black : room.white)
                : data.winnerId;
            const loserId = room.white === winnerId ? room.black : room.white;

            const winner = getUser(winnerId);
            const loser = getUser(loserId);

            winner.wins++;
            winner.streak = (winner.streak || 0) + 1;
            const gain = 25;
            winner.pts += gain;

            let prize = 0;
            if (room.bet > 0) {
                prize = Math.floor(room.bet * 2 * 0.9);
                winner.diamonds += prize;
            }

            loser.losses++;
            loser.streak = 0;
            loser.pts = Math.max(0, loser.pts - 25);

            saveDB();

            const wWs = onlineClients.get(winnerId);
            const lWs = onlineClients.get(loserId);
            if (wWs && wWs.readyState === WebSocket.OPEN) {
                wWs.send(JSON.stringify({ type: 'match_result', win: true, ptsDelta: gain, prize, user: formatUser(winner) }));
            }
            if (lWs && lWs.readyState === WebSocket.OPEN) {
                lWs.send(JSON.stringify({ type: 'match_result', win: false, ptsDelta: -25, user: formatUser(loser) }));
            }
        }
    });

    ws.on('close', () => {
        if (currentUserId) {
            removeFromQueues(currentUserId);
            onlineClients.delete(currentUserId);
        }
    });
});

server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
