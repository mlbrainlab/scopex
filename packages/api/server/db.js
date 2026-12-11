import mongoose from 'mongoose';
import { config } from './config.js';
import { migrateMessages } from './models/Message.ts';
import Order from './models/Order.js';
import { logger } from './logger.js';

// One connection per process. On serverless platforms the module stays warm
// between requests, so the cached promise is reused.
let connecting = null;

// Command-line scripts call settleBeforeExit() first. better-auth builds its
// indexes in the background, and closing the connection while it does makes
// it log errors; so for scripts, commands still waiting for an answer are
// counted and disconnectDb() waits for them. The server doesn't need this.
let settle = false;
let inFlight = 0;
export function settleBeforeExit() {
    settle = true;
}
const watchCommands = (client) => {
    client.on('commandStarted', () => (inFlight += 1));
    for (const done of ['commandSucceeded', 'commandFailed']) client.on(done, () => (inFlight = Math.max(0, inFlight - 1)));
};

// Changes to stored data that later versions need, run once per process
// before any request. Each one is safe to run again, so a failure is logged
// and tried again at the next start rather than keeping Scopex down.
async function migrate() {
    try {
        await migrateMessages();
    } catch (err) {
        logger.error({ err }, 'message migration failed; it runs again at the next start');
    }
    // The unique placer index (EMR orders) must exist before an EMR's
    // message can be placed, or two deliveries at once could order a test
    // twice: built here rather than left to Mongoose's background build.
    try {
        await Order.createIndexes();
    } catch (err) {
        logger.error({ err }, 'order indexes could not be built; they are tried again at the next start');
    }
}

export function connectDb(uri = config.mongoUri) {
    if (!connecting) {
        connecting = mongoose
            .connect(uri, { serverSelectionTimeoutMS: 10_000, ...(settle ? { monitorCommands: true } : {}) })
            .then(async (m) => {
                inFlight = 0;
                if (settle) watchCommands(m.connection.getClient());
                await migrate();
                return m;
            })
            .catch((err) => {
                connecting = null;
                throw err;
            });
    }
    return connecting.then(() => mongoose.connection);
}

export async function disconnectDb({ settleMs = 5000 } = {}) {
    connecting = null;
    const until = Date.now() + (settle ? settleMs : 0);
    while (inFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    await mongoose.disconnect();
}
