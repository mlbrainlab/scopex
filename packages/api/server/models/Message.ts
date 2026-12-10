import mongoose from 'mongoose';

// An HL7 message Scopex took in: from a result file now, over MLLP in
// Phase 5. Recorded only once it was imported, so a message that failed can
// be imported again after the cause is fixed. The raw text is patient data:
// it is never logged and never sent to the browser.
//
// The key is the sender (MSH-3 and MSH-4), the control ID (MSH-10) and the
// send time (MSH-7) as written. Analyzers start their control IDs again
// after a restart, so the time is part of the key.
const MessageSchema = new mongoose.Schema(
    {
        direction: { type: String, enum: ['in', 'out'], required: true },
        channel: { type: String, enum: ['file', 'mllp'], required: true },
        sender: { type: String, required: true },
        controlId: { type: String, required: true },
        sentAt: { type: String, default: '' },
        type: String,
        sha256: { type: String, required: true },
        raw: { type: String, required: true },
        status: { type: String, enum: ['imported'], default: 'imported' },
        batch: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportBatch' },
        accessions: [String],
    },
    { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
MessageSchema.index({ direction: 1, sender: 1, controlId: 1, sentAt: 1 }, { unique: true });

// Defined once: tests and the dev server may import this module more than once.
const defineMessage = () => mongoose.model('Message', MessageSchema);
export default (mongoose.models.Message as ReturnType<typeof defineMessage>) ?? defineMessage();
