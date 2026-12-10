import mongoose from 'mongoose';
import { config } from './config.js';

// One connection per process. On serverless platforms the module stays warm
// between requests, so the cached promise is reused.
let connecting = null;

// Commands sent and not yet answered. better-auth builds its indexes in the
// background; closing while it does makes it log errors, so the command-line
// scripts wait for them to finish first.
let inFlight = 0;
const watchCommands = (client) => {
    client.on('commandStarted', () => (inFlight += 1));
    for (const done of ['commandSucceeded', 'commandFailed']) client.on(done, () => (inFlight = Math.max(0, inFlight - 1)));
};

export function connectDb(uri = config.mongoUri) {
    if (!connecting) {
        connecting = mongoose
            .connect(uri, { serverSelectionTimeoutMS: 10_000, monitorCommands: true })
            .then((m) => {
                inFlight = 0;
                watchCommands(m.connection.getClient());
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
    const until = Date.now() + settleMs;
    while (inFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    await mongoose.disconnect();
}
