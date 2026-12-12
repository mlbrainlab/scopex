import mongoose from 'mongoose';

export const REPORT_STATUSES = ['draft', 'awaiting_review', 'released'];

const actor = { _id: false, id: String, name: String };

// One result, with the unit, range and critical limits as they were when it
// was entered, so later catalogue edits never rewrite a report.
const ValueSchema = new mongoose.Schema(
    {
        key: { type: String, required: true },
        label: String,
        type: String,
        value: String,
        num: Number,
        // For a bound such as "<5": num is 5 and comparator '<'.
        comparator: { type: String, enum: ['<', '<=', '>', '>='] },
        unit: String,
        refRange: { _id: false, low: Number, high: Number, text: String },
        criticalLow: Number,
        criticalHigh: Number,
        flag: String,
        // Historical records: the flag wasn't in the file and was worked out
        // at import, from the file's range or the catalogue of the day.
        flagComputed: Boolean,
    },
    { _id: false },
);

// One version of the results. Only the last version can change, and only
// until it is verified: a released version is never edited. A correction
// adds a new version, which goes through review again.
const VersionSchema = new mongoose.Schema(
    {
        n: { type: Number, required: true },
        values: [ValueSchema],
        comment: { type: String, default: '' },
        // Everyone who saved this version: none of them may verify it when
        // two-person verification is on.
        editors: [actor],
        enteredBy: actor,
        submittedAt: Date,
        verifiedBy: actor,
        verifiedAt: Date,
        // The verifier's electronic signature, when the lab asks for one:
        // how they proved it was them and what signing meant. No secrets.
        signature: { _id: false, method: String, meaning: String, at: Date },
        correctionReason: String,
        reviewNotes: [{ _id: false, by: actor, at: Date, comment: String }],
        // Where the values came from when not typed in: an import batch, or
        // an analyzer's message (with the analyzer's name).
        source: { _id: false, kind: String, batch: String, instrument: String },
        createdAt: { type: Date, default: Date.now },
    },
    { _id: false },
);

// The results of one panel on one order.
const ReportSchema = new mongoose.Schema(
    {
        order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
        accession: { type: String, required: true },
        patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
        panel: { _id: false, code: String, name: String, color: Number },
        status: { type: String, enum: REPORT_STATUSES, default: 'draft', index: true },
        versions: [VersionSchema],
        // First release, for turnaround times.
        releasedAt: Date,
        // Bumped on every write; writes only apply to the revision they read.
        rev: { type: Number, default: 0 },
    },
    { timestamps: true, versionKey: false },
);
ReportSchema.index({ order: 1, 'panel.code': 1 }, { unique: true });
// FHIR: a system pulling what was released since it last asked (issued=ge…).
ReportSchema.index({ 'versions.verifiedAt': 1 });

// Defined once: tests and the dev server may import this module more than once.
const defineReport = () => mongoose.model('Report', ReportSchema);
export default /** @type {ReturnType<typeof defineReport>} */ (mongoose.models.Report) ?? defineReport();

// The version the patient report shows: the last verified one.
export function releasedVersion(report) {
    return [...(report?.versions ?? [])].reverse().find((v) => v.verifiedAt) ?? null;
}

export function currentVersion(report) {
    return report?.versions?.at(-1) ?? null;
}
