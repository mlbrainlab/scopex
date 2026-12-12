import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// One run of the retention purge: who started it, the cutoff fixed at the
// start, how far it got and what it deleted (counts only, never what).
const PurgeRunSchema = new mongoose.Schema(
    {
        startedBy: actor,
        years: { type: Number, required: true },
        cutoff: { type: Date, required: true },
        cursor: { _id: false, phase: String, after: String },
        counts: { type: Object, default: () => ({}) },
        kept: { type: Object, default: () => ({}) },
        // Set while a step runs, so two steps of one run never overlap.
        busyUntil: Date,
        startedAt: { type: Date, default: Date.now },
        lastStepAt: Date,
        finishedAt: Date,
    },
    { versionKey: false },
);
PurgeRunSchema.index({ startedAt: -1 });

// Defined once: tests and the dev server may import this module more than once.
const define = () => mongoose.model('PurgeRun', PurgeRunSchema);
export default (mongoose.models.PurgeRun as ReturnType<typeof define>) ?? define();
