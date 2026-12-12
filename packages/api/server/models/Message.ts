import mongoose from 'mongoose';
import { MESSAGE_OUTCOMES } from '@scopex/shared/bridge/contract';

// An HL7 or ASTM message Scopex took in: from a result file, or from an analyzer
// through the lab bridge, or orders from an EMR over MLLP (channel mllp). The raw
// text is patient data: it is never logged, and only admins can open it.
//
// The content key identifies a message for spotting repeats: the sender
// (MSH-3 and MSH-4), the control ID (MSH-10) and the send time (MSH-7) as
// written. Analyzers start their control IDs again after a restart, so the
// time is part of the key. Only the message accepted under a key carries it:
// a repeat or a different message under the same key is stored without it.
//
// From a file, a message is recorded only once it was imported, so one that
// failed can be imported again after the cause is fixed. From an analyzer,
// every message is recorded when it arrives: the analyzer was already
// answered, so whatever couldn't be matched waits as an unmatched result.
//
// Outgoing (direction out): results Scopex sent an EMR (ORU^R01), with what
// became of them: queued, acknowledged (AA, or the file written), rejected
// (AE, AR), failed (never answered), superseded (a newer version went instead).
export const MESSAGE_STATUSES = ['imported', 'received', ...MESSAGE_OUTCOMES, 'resolved', 'queued', 'acknowledged', 'rejected', 'failed', 'superseded'] as const;

const MessageSchema = new mongoose.Schema(
    {
        direction: { type: String, enum: ['in', 'out'], required: true },
        channel: { type: String, enum: ['file', 'mllp', 'instrument', 'sftp'], required: true },
        protocol: { type: String, enum: ['hl7', 'astm'], default: 'hl7' },
        sender: { type: String, default: '' },
        controlId: { type: String, default: '' },
        sentAt: { type: String, default: '' },
        contentKey: String,
        type: String,
        sha256: { type: String, required: true },
        raw: { type: String, required: true },
        status: { type: String, enum: MESSAGE_STATUSES, default: 'imported' },
        // Why the message, or some of its results, couldn't be used.
        code: String,
        reason: String,
        batch: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportBatch' },
        accessions: [String],
        specimenIds: [String],
        // From an analyzer: which one, through which bridge, the bridge's own
        // id for it (a re-sent delivery returns the same outcome) and when
        // the bridge received it.
        instrument: { type: mongoose.Schema.Types.ObjectId, ref: 'Instrument' },
        // From an EMR interface (channel mllp).
        endpoint: { type: mongoose.Schema.Types.ObjectId, ref: 'Endpoint' },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge' },
        queueId: String,
        receivedAt: Date,
        duplicateOf: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' },
        // ASTM: a hash of the records but the header and terminator, to spot
        // an analyzer's resend (see bridge/ingest.ts).
        recordsHash: String,
        // An EMR's order message set aside by an admin, with why.
        resolvedBy: { _id: false, id: String, name: String },
        resolvedAt: Date,
        note: String,
        // Counts of the message's results: sent, matched, unmatched, QC.
        // For EMR orders: tests asked for, done, not done.
        counts: { _id: false, results: Number, matched: Number, unmatched: Number, qc: Number },
    },
    { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
MessageSchema.index({ contentKey: 1 }, { unique: true, partialFilterExpression: { contentKey: { $type: 'string' } } });
MessageSchema.index({ bridge: 1, queueId: 1 }, { unique: true, partialFilterExpression: { queueId: { $type: 'string' } } });
MessageSchema.index({ createdAt: -1 });
MessageSchema.index({ instrument: 1, createdAt: -1 });
MessageSchema.index({ endpoint: 1, createdAt: -1 }, { partialFilterExpression: { endpoint: { $type: 'objectId' } } });
MessageSchema.index({ status: 1, createdAt: -1 });
MessageSchema.index({ instrument: 1, recordsHash: 1, receivedAt: -1 }, { partialFilterExpression: { recordsHash: { $type: 'string' } } });

export const contentKey = (direction: 'in' | 'out', key: { sender: string; controlId: string; sentAt: string }) =>
    [direction, key.sender, key.controlId, key.sentAt].join('\u001f');

// Defined once: tests and the dev server may import this module more than once.
const defineMessage = () => mongoose.model('Message', MessageSchema);
const Message = (mongoose.models.Message as ReturnType<typeof defineMessage>) ?? defineMessage();
export default Message;

// Phase 3c kept one message per key with a unique index on the key's
// fields. That index would refuse a stored repeat, so it is replaced by the
// content key; messages from then get their key filled in.
export async function migrateMessages() {
    const indexes = await Message.collection.indexes().catch(() => []);
    if (indexes.some((i) => i.name === 'direction_1_sender_1_controlId_1_sentAt_1')) {
        // Another instance starting at the same time may have dropped it.
        await Message.collection.dropIndex('direction_1_sender_1_controlId_1_sentAt_1').catch((err) => {
            if ((err as { codeName?: string }).codeName !== 'IndexNotFound') throw err;
        });
    }
    await Message.collection.updateMany({ contentKey: { $exists: false }, status: 'imported' }, [
        { $set: { contentKey: { $concat: ['$direction', '\u001f', '$sender', '\u001f', '$controlId', '\u001f', '$sentAt'] } } },
    ]);
}
