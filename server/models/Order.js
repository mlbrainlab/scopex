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
        source: { type: String, enum: ['manual', 'hl7', 'fhir', 'import'], default: 'manual' },
        status: { type: String, enum: ORDER_STATUSES, default: 'ordered', index: true },
        cancelReason: String,
        cancelledAt: Date,
        cancelledBy: actor,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);

export default mongoose.models.Order ?? mongoose.model('Order', OrderSchema);
