import mongoose from 'mongoose';

// Append-only record of who did what. The application only ever inserts into
// this collection; there are no update or delete paths. Rows are hash-chained
// (seq, prevHash, hash) so changes to stored rows can be detected: see
// server/audit.js and docs/audit-log.md.
const AuditLogSchema = new mongoose.Schema(
    {
        // Absent on rows written before the chain started.
        seq: Number,
        prevHash: String,
        hash: String,
        at: { type: Date, default: Date.now, index: true },
        actor: {
            id: String,
            email: String,
            role: String,
        },
        action: { type: String, required: true, index: true },
        entity: String,
        entityId: String,
        ip: String,
        // Ids, counts and outcomes only: never result values or patient names.
        details: Object,
    },
    { versionKey: false, collection: 'auditLog' },
);

// One row per number. Partial, so the older rows without one don't collide.
AuditLogSchema.index({ seq: 1 }, { unique: true, partialFilterExpression: { seq: { $exists: true } } });

AuditLogSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete', 'replaceOne'], function () {
    throw new Error('The audit log is append-only');
});

// Defined once: tests and the dev server may import this module more than once.
const defineAuditLog = () => mongoose.model('AuditLog', AuditLogSchema);
export default /** @type {ReturnType<typeof defineAuditLog>} */ (mongoose.models.AuditLog) ?? defineAuditLog();
