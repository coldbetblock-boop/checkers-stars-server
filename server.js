const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');

const TOKEN = process.env.BOT_TOKEN;
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://coldbetblock-boop.github.io/checkers-stars/';
const PORT = process.env.PORT || 3000;

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// КАТАЛОГ ТОВАРОВ (Цены строго проверяются на сервере)
const SHOP_CATALOG = {
    // Pieces
    piece_wooden: { category: 'pieces', price: 25 },
    piece_silver: { category: 'pieces', price: 75 },
    piece_golden: { category: 'pieces', price: 200 },
    piece_ice: { category: 'pieces', price: 350 },
    piece_inferno: { category: 'pieces', price: 500 },
    piece_cosmic: { category: 'pieces', price: 1000 },
    // Kings
    king_royal: { category: 'kings', price: 100 },
    king_ice: { category: 'kings', price: 200 },
    king_fire: { category: 'kings', price: 300 },
    king_dark: { category: 'kings', price: 500 },
    // Boards
    board_wood: { category: 'boards', price: 50 },
    board_marble: { category: 'boards', price: 150 },
    board_frozen: { category: 'boards', price: 300 },
    board_royal: { category: 'boards', price: 500 },
    // Effects (слоты: move, capture, king, victory, defeat, streak)
    eff_fire_move: { category: 'eff_move', price: 100 },
    eff_ice_move: { category: 'eff_move', price: 150 },
    eff_lightning_cap: { category: 'eff_capture', price: 200 },
    eff_king_trans: { category: 'eff_king', price: 250 },
    eff_golden_win: { category: 'eff_victory', price: 300 },
    eff_defeat: { category: 'eff_defeat', price: 100 },
    eff_win_streak: { category: 'eff_streak', price: 350 },
    // Profile Customization
    prof_frame_gold: { category: 'frame', price: 100 },
    prof_frame_dia: { category: 'frame', price: 200 },
    prof_frame_anim: { category: 'frame', price: 350 },
    prof_nick_color: { category: 'nick', price: 150 },
    prof_badge_champ: { category: 'badge', price: 250 },
    prof_badge_legend: { category: 'badge', price: 400 },
    prof_bg_prem: { category: 'bg', price: 200 }
};

const ELITE_PLANS = {
    elite_7: { days: 7, stars: 299, label: 'ELITE 7 дней' },
    elite_30: { days: 30, stars: 999, label: 'ELITE 30 дней' },
    elite_90: { days: 90, stars: 2499, label: 'ELITE 90 дней' },
    elite_forever: { days: -1, stars: 4999, label: 'ELITE Навсегда' }
};

let bot = null;
if (TOKEN) {
    bot = new TelegramBot(TOKEN, { polling: true });

    bot.onText(/\/start/, (msg) => {
        bot.sendMessage(msg.chat.id, '♟️ Добро пожаловать в *Checkers Stars*!\n\nРусские шашки с рейтингом как в Dota 1 (1000 PTS), турнирами 1х1 на Бриллианты и коллекцией скинов.', {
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

    bot.on('message', (msg) => {
        if (msg.successful_payment) {
            const payload = JSON.parse(msg.successful_payment.invoice_payload);
            const user = getUser(payload.userId, 'Игрок');

            if (payload.kind === 'diamonds') {
                user.diamonds += Number(payload.amount);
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

            const clientWs = onlineClients.get(String(payload.userId));
            if (clientWs && clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
            }
        }
    });
}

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
    if (!db.users[uid].inventory) db.users[uid].inventory = ['piece_default', 'king_default', 'board_default'];
    if (!db.users[uid].equipped) db.users[uid].equipped = { pieces: 'piece_default', kings: 'king_default', boards: 'board_default' };
    return db.users[uid];
}

function formatUser(u) {
    const isElite = u.eliteUntil === -1 || (u.eliteUntil && u.eliteUntil > Date.now());
    return { ...u, isElite };
}

app.get('/', (req, res) => {
    res.send('Checkers Stars Server v2 is running!');
});

// Создание счёта Telegram Stars (1 💎 = 1 ⭐ или подписка ELITE)
app.post('/create-invoice', async (req, res) => {
    try {
        const { userId, kind, amount, planId } = req.body;
        if (!bot) return res.status(500).json({ error: 'Bot token not configured' });

        let title, description, payload, stars;
        if (kind === 'elite') {
            const plan = ELITE_PLANS[planId];
            if (!plan) return res.status(400).json({ error: 'Неверный тариф ELITE' });
            title = plan.label;
            description = 'VIP-статус ELITE в Checkers Stars: золотая рамка, значок и эксклюзивные эффекты';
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
const onlineClients = new Map();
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

        if (data.type === 'update_profile') {
            if (data.name) user.name = data.name.slice(0, 20);
            if (data.bio !== undefined) user.bio = data.bio.slice(0, 80);
            if (data.ava) user.ava = data.ava;
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        // Покупка товара за Бриллианты
        if (data.type === 'buy_shop_item') {
            const item = SHOP_CATALOG[data.itemId];
            if (!item) return;
            if (user.inventory.includes(data.itemId)) return;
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

        // Экипировка купленного предмета (или снятие)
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
            // Повторное нажатие на эффект/профиль снимает его
            if (user.equipped[item.category] === itemId && !['pieces', 'kings', 'boards'].includes(item.category)) {
                user.equipped[item.category] = null;
            } else {
                user.equipped[item.category] = itemId;
            }
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user: formatUser(user) }));
        }

        // Поиск соперника
        if (data.type === 'find_match') {
            removeFromQueues(currentUserId);
            const mode = data.mode;
            if (mode === 'vip' && !isElite) {
                ws.send(JSON.stringify({ type: 'error', message: 'VIP-комнаты доступны только владельцам ELITE статуса!' }));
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
