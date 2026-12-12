import mongoose from 'mongoose';

export const ORDER_STATUSES = ['ordered', 'in_progress', 'completed', 'cancelled'];

const actor = { id: String, name: String };

const OrderSchema = new mongoose.Schema(
    {
        accession: { type: String, required: true, unique: true },
        patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
        // Snapshot of what was ordered, so renaming a panel later doesn't change history.
        panels: [{ _id: false, code: String, name: String, color: Number }],
        clinician: { type: String, default: '' },
        priority: { type: String, enum: ['routine', 'urgent'], default: 'routine' },
        notes: { type: String, default: '' },
        // bulk: a file of new orders; historical: records from an earlier system.
        source: { type: String, enum: ['manual', 'bulk', 'historical', 'hl7', 'fhir', 'import'], default: 'manual' },
        // The order's number in the system or file it came from.
        externalId: String,
        // From an EMR interface: which one, and each test's placer order
        // number there (with the EMR's code), so results can name them.
        // placerKeys ("endpoint:placer") are unique: a test the EMR sends
        // again is not ordered twice.
        endpoint: { type: mongoose.Schema.Types.ObjectId, ref: 'Endpoint' },
        placerTests: [{ _id: false, panel: String, placer: String, code: String }],
        placerKeys: { type: [String], default: undefined },
        // Historical records: the import that brought the order in.
        importBatch: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportBatch' },
        status: { type: String, enum: ORDER_STATUSES, default: 'ordered', index: true },
        cancelReason: String,
        cancelledAt: Date,
        cancelledBy: actor,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);

// An order from another system is imported once.
// Host query: has anything changed since the bridge's last fetch?
OrderSchema.index({ updatedAt: -1 });
// FHIR: ServiceRequests by the day they were placed (authored=ge…).
OrderSchema.index({ createdAt: 1 });
OrderSchema.index({ source: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } });
OrderSchema.index({ placerKeys: 1 }, { unique: true, partialFilterExpression: { placerKeys: { $type: 'string' } } });

// Defined once: tests and the dev server may import this module more than once.
const defineOrder = () => mongoose.model('Order', OrderSchema);
export default /** @type {ReturnType<typeof defineOrder>} */ (mongoose.models.Order) ?? defineOrder();
