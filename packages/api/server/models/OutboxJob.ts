import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

export const JOB_STATUSES = ['pending', 'leased', 'done', 'failed', 'cancelled'] as const;

// Work for a lab bridge, picked up when the bridge polls (it can't be
// reached from outside). A leased job the bridge doesn't answer for goes back
// to pending when its lease runs out; after five attempts it fails and waits
// for someone to retry it.
//
// A print job holds the printer and specimen ids only: the label content,
// with the patient's name, is built each time the job is handed to the
// bridge and never stored here.
const OutboxJobSchema = new mongoose.Schema(
    {
        kind: { type: String, enum: ['print_labels'], required: true },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge', required: true },
        printer: { type: mongoose.Schema.Types.ObjectId, ref: 'Printer' },
        // The specimens asked for, and those whose labels the bridge was
        // last given (a specimen rejected meanwhile is left out). Labels are
        // counted for the second list when the bridge says they printed.
        specimens: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Specimen' }],
        printed: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Specimen' }],
        labels: { type: Number, default: 0 },
        status: { type: String, enum: JOB_STATUSES, default: 'pending' },
        attempts: { type: Number, default: 0 },
        // When it was queued (or queued again by a retry); a job not printed
        // soon after is failed rather than printed late.
        queuedAt: { type: Date, default: Date.now },
        // After a failure, not before this.
        notBefore: Date,
        leaseUntil: Date,
        lastError: String,
        doneAt: Date,
        failedAt: Date,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);
OutboxJobSchema.index({ bridge: 1, status: 1, queuedAt: 1 });
OutboxJobSchema.index({ status: 1, updatedAt: -1 });

// Defined once: tests and the dev server may import this module more than once.
const defineJob = () => mongoose.model('OutboxJob', OutboxJobSchema);
export default (mongoose.models.OutboxJob as ReturnType<typeof defineJob>) ?? defineJob();
