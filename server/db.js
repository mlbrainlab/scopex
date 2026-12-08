import mongoose from 'mongoose';
import { config } from './config.js';

// One connection per process. On serverless platforms the module stays warm
// between requests, so the cached promise is reused.
let connecting = null;

export function connectDb(uri = config.mongoUri) {
    if (!connecting) {
        connecting = mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 }).catch((err) => {
            connecting = null;
            throw err;
        });
    }
    return connecting.then(() => mongoose.connection);
}

export async function disconnectDb() {
    connecting = null;
    await mongoose.disconnect();
}
