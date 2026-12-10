import mongoose from 'mongoose';

// results and orders: CSV or Excel; hl7: HL7 v2 result messages;
// historical: released records from an earlier system (admins only).
export const IMPORT_KINDS = ['results', 'orders', 'hl7', 'historical'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const ROW_STATUSES = ['imported', 'skipped', 'failed'] as const;

const actor = { _id: false, id: String, name: String };
// Which file column feeds which field. An array, not an object: column
// headers may hold "." or "$", which MongoDB keys can't.
const columnMap = [{ _id: false, column: String, field: String }];
const options = {
    _id: false,
    layout: { type: String, enum: ['wide', 'long'] },
    dateFormat: String,
    submit: Boolean,
    createDuplicates: Boolean,
};

// One file imported by one person. The file itself isn't kept: the browser
// reads it and sends the mapped rows; the hash is the one it reported.
const ImportBatchSchema = new mongoose.Schema(
    {
        kind: { type: String, enum: IMPORT_KINDS, required: true },
        fileName: { type: String, required: true },
        fileSha256: String,
        fileSize: Number,
        rowCount: Number,
        columns: columnMap,
        options,
        status: { type: String, enum: ['open', 'done'], default: 'open' },
        counts: { _id: false, imported: Number, skipped: Number, failed: Number },
        createdBy: actor,
        finishedAt: Date,
        // Historical records: the stored source file (hashed by the server)
        // and how to read it, so the server builds the items itself.
        attachment: { type: mongoose.Schema.Types.ObjectId, ref: 'Attachment' },
        hashFrom: { type: String, enum: ['browser', 'server'], default: 'browser' },
        source: {
            _id: false,
            sheet: Number,
            headerRow: Number,
            layout: { type: String, enum: ['wide', 'long'] },
            mapping: [String],
            panel: String,
        },
        itemCount: Number,
    },
    { timestamps: true, versionKey: false },
);
ImportBatchSchema.index({ createdAt: -1 });
ImportBatchSchema.index({ fileSha256: 1 });

// What happened to one item of a batch: an order, or one test's results,
// from one or more file rows. Never the values or the patient's details;
// the reason is the server's own message.
const ImportRowSchema = new mongoose.Schema(
    {
        batch: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportBatch', required: true },
        rows: [Number],
        status: { type: String, enum: ROW_STATUSES, required: true },
        code: String,
        reason: String,
        accession: String,
        panels: [String],
        // For bulk orders: the patient the row used, so a later row in the
        // same batch for the same new patient uses it too.
        patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient' },
        patientKey: String,
    },
    { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
ImportRowSchema.index({ batch: 1, rows: 1 });
ImportRowSchema.index({ batch: 1, patientKey: 1 });

// A saved column mapping, so a file from the same source maps in one step.
const ImportMappingSchema = new mongoose.Schema(
    {
        name: { type: String, required: true },
        kind: { type: String, enum: IMPORT_KINDS, required: true },
        columns: columnMap,
        options,
        updatedBy: actor,
    },
    { timestamps: true, versionKey: false },
);
ImportMappingSchema.index({ kind: 1, name: 1 }, { unique: true });

// Defined once: tests and the dev server may import this module more than once.
const defineBatch = () => mongoose.model('ImportBatch', ImportBatchSchema);
const defineRow = () => mongoose.model('ImportRow', ImportRowSchema);
const defineMapping = () => mongoose.model('ImportMapping', ImportMappingSchema);
export const ImportBatch = (mongoose.models.ImportBatch as ReturnType<typeof defineBatch>) ?? defineBatch();
export const ImportRow = (mongoose.models.ImportRow as ReturnType<typeof defineRow>) ?? defineRow();
export const ImportMapping = (mongoose.models.ImportMapping as ReturnType<typeof defineMapping>) ?? defineMapping();
