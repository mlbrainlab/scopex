import mongoose from 'mongoose';

export const SPECIMEN_STATUSES = ['awaiting_collection', 'collected', 'received', 'rejected'];

const actor = { id: String, name: String };

// One container. The barcode is the accession's digits plus a two-digit
// container index: 261208-0042, container 1 → 261208004201.
const SpecimenSchema = new mongoose.Schema(
    {
        barcode: { type: String, required: true, unique: true },
        order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
        accession: { type: String, required: true },
        index: { type: Number, required: true },
        containerType: { type: String, required: true },
        panelCodes: [String],
        status: { type: String, enum: SPECIMEN_STATUSES, default: 'awaiting_collection' },
        collectedAt: Date,
        collectedBy: actor,
        receivedAt: Date,
        receivedBy: actor,
        rejectedAt: Date,
        rejectedBy: actor,
        rejectReason: String,
        labelsPrinted: { type: Number, default: 0 },
        lastLabelPrintAt: Date,
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
// Host query: has anything changed since the bridge's last fetch?
SpecimenSchema.index({ updatedAt: -1 });

const defineSpecimen = () => mongoose.model('Specimen', SpecimenSchema);
export default /** @type {ReturnType<typeof defineSpecimen>} */ (mongoose.models.Specimen) ?? defineSpecimen();
