import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// An analyzer, reached through one lab bridge.
const InstrumentSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge', required: true, index: true },
        driver: { type: String, enum: ['hl7'], required: true },
        // tcp-server: the bridge listens and the analyzer connects;
        // tcp-client: the bridge connects to the analyzer.
        transport: {
            _id: false,
            kind: { type: String, enum: ['tcp-server', 'tcp-client'], required: true },
            host: { type: String, default: '' },
            port: Number,
        },
        // draft: a technician checks and submits; review: complete, final
        // results go straight to the verifiers.
        resultMode: { type: String, enum: ['draft', 'review'], default: 'draft' },
        // Sample IDs that start with one of these are quality-control samples.
        qcPrefixes: { type: [String], default: [] },
        // The analyzer's own codes, tried before the catalogue's codes.
        codeMap: [{ _id: false, code: String, panel: String, analyte: String }],
        active: { type: Boolean, default: true },
        createdBy: actor,
        updatedBy: actor,
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const defineInstrument = () => mongoose.model('Instrument', InstrumentSchema);
export default (mongoose.models.Instrument as ReturnType<typeof defineInstrument>) ?? defineInstrument();
