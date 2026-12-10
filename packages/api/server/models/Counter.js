import mongoose from 'mongoose';

// Named sequences (accession numbers per day, patient numbers).
const CounterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
// Defined once: tests and the dev server may import this module more than once.
const defineCounter = () => mongoose.model('Counter', CounterSchema);
const Counter = /** @type {ReturnType<typeof defineCounter>} */ (mongoose.models.Counter) ?? defineCounter();

// Atomically takes the next number. Runs outside any transaction on purpose:
// a failed order leaves a gap, which is normal, instead of serialising every
// order on one document. Two requests creating the same counter at once can
// collide on the insert; the loser retries and increments the winner's.
export async function nextSeq(name) {
    for (let attempt = 0; ; attempt++) {
        try {
            const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
            return doc.seq;
        } catch (err) {
            if (err.code !== 11000 || attempt >= 3) throw err;
        }
    }
}

export default Counter;
