import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

export const DELIVERY_STATUSES = ['pending', 'leased', 'done', 'rejected', 'failed', 'superseded', 'cancelled'] as const;

// One test's released results (one report version) for one EMR interface,
// waiting for its bridge to send them. Queued with the release itself, in
// the same transaction, so a release never goes unsent.
//
// pending → leased (the bridge has it) → done (the EMR answered AA, or the
// file was written). The EMR answering AE or AR: rejected. No proper answer:
// pending again, later, until the attempts run out: failed. No connection
// at all: pending again until the results are days old: failed.
// rejected and failed wait for someone to send them again. A newer version
// of the same results supersedes one not yet done, so a correction is never
// overtaken by the results it corrects.
//
// The ORU itself is built the first time the bridge is given it and kept as
// an outgoing message (so every attempt sends the same message, with the
// same control ID).
const DeliverySchema = new mongoose.Schema(
    {
        endpoint: { type: mongoose.Schema.Types.ObjectId, ref: 'Endpoint', required: true },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge', required: true },
        order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
        report: { type: mongoose.Schema.Types.ObjectId, ref: 'Report', required: true },
        accession: String,
        panel: String,
        version: Number,
        status: { type: String, enum: DELIVERY_STATUSES, default: 'pending' },
        // Bad or missing answers from the EMR; at maxAttempts it fails.
        attempts: { type: Number, default: 0 },
        // Every failure, for the wait before the next try.
        failures: { type: Number, default: 0 },
        queuedAt: { type: Date, default: Date.now },
        notBefore: Date,
        leaseUntil: Date,
        // The outgoing message, once built.
        message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' },
        controlId: String,
        ackCode: String,
        // Why it isn't done: refused, unreachable, no_answer, turned_off or
        // not_released, and in words (lastError), or the bridge's error.
        reason: String,
        lastError: String,
        // What the EMR said when refusing: may name the patient, so for
        // admins only.
        emrText: String,
        doneAt: Date,
        failedAt: Date,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);
DeliverySchema.index({ bridge: 1, status: 1, queuedAt: 1 });
DeliverySchema.index({ report: 1, endpoint: 1, version: -1 });
DeliverySchema.index({ order: 1 });
DeliverySchema.index({ status: 1, updatedAt: -1 });

// Defined once: tests and the dev server may import this module more than once.
const defineDelivery = () => mongoose.model('Delivery', DeliverySchema);
export default (mongoose.models.Delivery as ReturnType<typeof defineDelivery>) ?? defineDelivery();
