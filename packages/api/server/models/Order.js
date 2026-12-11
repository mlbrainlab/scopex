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
OrderSchema.index({ source: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } });

// Defined once: tests and the dev server may import this module more than once.
const defineOrder = () => mongoose.model('Order', OrderSchema);
export default /** @type {ReturnType<typeof defineOrder>} */ (mongoose.models.Order) ?? defineOrder();
