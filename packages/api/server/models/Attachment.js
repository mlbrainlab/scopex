import mongoose from 'mongoose';

// A stored file. `key` is the storage driver's own reference; the file is
// only ever served through the API so every download is checked and audited.
const AttachmentSchema = new mongoose.Schema(
    {
        driver: { type: String, required: true },
        key: { type: String, required: true },
        filename: { type: String, required: true },
        contentType: { type: String, default: 'application/octet-stream' },
        size: Number,
        sha256: String,
        // The uploader's user id (older files have only this) and, since
        // Phase 3, id and name together.
        uploadedBy: String,
        uploader: { _id: false, id: String, name: String },
        uploadedAt: { type: Date, default: Date.now },
        // A document attached to an order (a referral, an outside report),
        // optionally for one of its tests.
        order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', index: true },
        panelCode: String,
        // The source file of a historical import: many patients' records,
        // so only admins may download it.
        importBatch: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportBatch', index: true },
        // Removed by an admin: hidden from the order and the report, kept in
        // storage, and only admins may still download it.
        removed: { _id: false, at: Date, by: { _id: false, id: String, name: String }, reason: String },
    },
    { versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const defineAttachment = () => mongoose.model('Attachment', AttachmentSchema);
export default /** @type {ReturnType<typeof defineAttachment>} */ (mongoose.models.Attachment) ?? defineAttachment();
