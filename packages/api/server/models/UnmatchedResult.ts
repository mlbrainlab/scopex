import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// Results an analyzer sent that couldn't go to an order: no order for the
// sample, a specimen not yet received, a code Scopex doesn't know... The
// analyzer was already answered, so they wait here until someone reprocesses
// them (after fixing the cause), assigns them to an order, or discards them.
const UnmatchedResultSchema = new mongoose.Schema(
    {
        message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', required: true, index: true },
        instrument: { type: mongoose.Schema.Types.ObjectId, ref: 'Instrument', required: true },
        // The sample ID as the analyzer sent it, and the other IDs to try.
        specimenId: { type: String, default: '' },
        orderIds: [String],
        panel: { type: String, default: '' },
        results: [{ _id: false, row: Number, code: String, alt: [String], panel: String, value: String, unit: String, preliminary: Boolean }],
        patient: { _id: false, mrn: String, familyName: String, givenName: String, dob: String },
        // Why it couldn't be matched: the code and message of the refusal.
        code: { type: String, required: true },
        reason: { type: String, required: true },
        status: { type: String, enum: ['open', 'resolved', 'discarded'], default: 'open', index: true },
        accession: String,
        resolvedBy: actor,
        resolvedAt: Date,
        note: String,
    },
    { timestamps: true, versionKey: false },
);
UnmatchedResultSchema.index({ status: 1, createdAt: -1 });

// Defined once: tests and the dev server may import this module more than once.
const defineUnmatched = () => mongoose.model('UnmatchedResult', UnmatchedResultSchema);
export default (mongoose.models.UnmatchedResult as ReturnType<typeof defineUnmatched>) ?? defineUnmatched();
