import mongoose from 'mongoose';

// Append-only record of who did what. The application only ever inserts into
// this collection; there are no update or delete paths. (Phase 2 adds a hash
// chain so tampering with stored rows becomes detectable.)
const AuditLogSchema = new mongoose.Schema(
    {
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

AuditLogSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete', 'replaceOne'], function () {
    throw new Error('The audit log is append-only');
});

export default mongoose.models.AuditLog ?? mongoose.model('AuditLog', AuditLogSchema);
