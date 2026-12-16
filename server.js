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

// Инициализация бота для приема оплаты Telegram Stars и команды /start
let bot = null;
if (TOKEN) {
    bot = new TelegramBot(TOKEN, { polling: true });

    bot.onText(/\/start/, (msg) => {
        bot.sendMessage(msg.chat.id, '♟️ Добро пожаловать в *Checkers Stars*!\n\nРейтинг как в Dota 1 (1000 PTS), турниры 1х1 на бриллианты и легендарные перки.', {
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [[
                    { text: '🎮 Играть в Русские Шашки', web_app: { url: WEBAPP_URL } }
                ]]
            }
        });
    });

    // Автоматическое подтверждение перед оплатой Stars
    bot.on('pre_checkout_query', (query) => {
        bot.answerPreCheckoutQuery(query.id, true).catch(console.error);
    });

    // Начисление бриллиантов после успешной оплаты Stars
    bot.on('message', (msg) => {
        if (msg.successful_payment) {
            const payload = JSON.parse(msg.successful_payment.invoice_payload);
            const user = getUser(payload.userId, 'Игрок');
            user.diamonds += payload.diamonds;
            saveDB();

            // Уведомляем игрока в игре, если он онлайн
            const clientWs = onlineClients.get(String(payload.userId));
            if (clientWs && clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(JSON.stringify({ type: 'profile_update', user }));
            }
        }
    });
}

// Простая база данных в файле (сохраняется на сервере)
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
            elite: false,
            armor: 0,
            bonus: 0,
            goldSkin: false
        };
        saveDB();
    }
    return db.users[uid];
}

// Проверка работы сервера
app.get('/', (req, res) => {
    res.send('Checkers Stars Server is running!');
});

// Создание ссылки на оплату Telegram Stars
app.post('/create-invoice', async (req, res) => {
    try {
        const { userId, diamonds, stars } = req.body;
        if (!bot) return res.status(500).json({ error: 'Bot token not configured' });

        const title = `${diamonds} Бриллиантов 💎`;
        const description = `Пополнение баланса в игре Checkers Stars`;
        const payload = JSON.stringify({ userId: String(userId), diamonds: Number(diamonds) });
        const currency = 'XTR'; // Официальная валюта Telegram Stars
        const prices = [{ label: title, amount: Number(stars) }];

        const invoiceLink = await bot.createInvoiceLink(title, description, payload, '', currency, prices);
        res.json({ invoiceLink });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// --- ОНЛАЙН МАТЧМЕЙКИНГ И ИГРОВЫЕ КОМНАТЫ ---
const onlineClients = new Map(); // userId -> ws
const queues = {
    online: [],
    tourney_10: [],
    tourney_50: [],
    tourney_100: []
};
const rooms = new Map(); // roomId -> { id, mode, bet, white, black, turn }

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
            ws.send(JSON.stringify({ type: 'profile_update', user }));
        }

        if (!currentUserId) return;
        const user = getUser(currentUserId);

        if (data.type === 'update_profile') {
            if (data.name) user.name = data.name.slice(0, 20);
            if (data.bio !== undefined) user.bio = data.bio.slice(0, 80);
            if (data.ava) user.ava = data.ava;
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user }));
        }

        if (data.type === 'buy_item') {
            const prices = { elite: 100, armor: 30, bonus: 40, clear: 25, goldSkin: 80 };
            const cost = prices[data.item];
            if (!cost || user.diamonds < cost) return;

            user.diamonds -= cost;
            if (data.item === 'elite') user.elite = true;
            if (data.item === 'armor') user.armor += 3;
            if (data.item === 'bonus') user.bonus += 3;
            if (data.item === 'clear') { user.wins = 0; user.losses = 0; user.draws = 0; }
            if (data.item === 'goldSkin') user.goldSkin = true;
            saveDB();
            ws.send(JSON.stringify({ type: 'profile_update', user }));
        }

        // Поиск соперника (Обычный онлайн или Турнир 1х1)
        if (data.type === 'find_match') {
            removeFromQueues(currentUserId);
            const mode = data.mode; // 'online' | 'tourney_10' | 'tourney_50' | 'tourney_100'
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

                // Списываем ставки у обоих при турнире
                if (bet > 0) {
                    if (oppUser.diamonds < bet) {
                        queue.push({ userId: currentUserId });
                        return;
                    }
                    user.diamonds -= bet;
                    oppUser.diamonds -= bet;
                    saveDB();
                    ws.send(JSON.stringify({ type: 'profile_update', user }));
                    oppWs.send(JSON.stringify({ type: 'profile_update', user: oppUser }));
                }

                const roomId = `room_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                rooms.set(roomId, { id: roomId, mode, bet, white: opp.userId, black: currentUserId });

                oppWs.send(JSON.stringify({ type: 'match_found', roomId, color: 'w', opponent: oppUser ? user : {}, bet }));
                ws.send(JSON.stringify({ type: 'match_found', roomId, color: 'b', opponent: oppUser, bet }));
            } else {
                queue.push({ userId: currentUserId });
                ws.send(JSON.stringify({ type: 'searching' }));
            }
        }

        if (data.type === 'cancel_search') {
            removeFromQueues(currentUserId);
        }

        // Передача хода сопернику
        if (data.type === 'move') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            const targetId = room.white === currentUserId ? room.black : room.white;
            const targetWs = onlineClients.get(targetId);
            if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify({ type: 'opp_move', from: data.from, move: data.move }));
            }
        }

        // Завершение матча (победа или сдача)
        if (data.type === 'game_over') {
            const room = rooms.get(data.roomId);
            if (!room) return;
            rooms.delete(data.roomId);

            const winnerId = data.winnerId;
            const loserId = room.white === winnerId ? room.black : room.white;
            const winner = getUser(winnerId);
            const loser = getUser(loserId);

            // Начисление победителю
            winner.wins++;
            let gain = 25;
            if (winner.bonus > 0) { gain = 50; winner.bonus--; }
            winner.pts += gain;
            let prize = 0;
            if (room.bet > 0) {
                prize = Math.floor(room.bet * 2 * 0.9);
                winner.diamonds += prize;
            }

            // Расчет проигравшему (с проверкой Ладдер-брони)
            loser.losses++;
            let armorUsed = false;
            if (loser.armor > 0) {
                loser.armor--;
                armorUsed = true;
            } else {
                loser.pts = Math.max(0, loser.pts - 25);
            }

            saveDB();

            const wWs = onlineClients.get(winnerId);
            const lWs = onlineClients.get(loserId);
            if (wWs && wWs.readyState === WebSocket.OPEN) {
                wWs.send(JSON.stringify({ type: 'match_result', win: true, ptsDelta: gain, prize, user: winner }));
            }
            if (lWs && lWs.readyState === WebSocket.OPEN) {
                lWs.send(JSON.stringify({ type: 'match_result', win: false, ptsDelta: armorUsed ? 0 : -25, armorUsed, user: loser }));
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

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
