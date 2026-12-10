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
        uploadedBy: String,
        uploadedAt: { type: Date, default: Date.now },
    },
    { versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const defineAttachment = () => mongoose.model('Attachment', AttachmentSchema);
export default /** @type {ReturnType<typeof defineAttachment>} */ (mongoose.models.Attachment) ?? defineAttachment();
