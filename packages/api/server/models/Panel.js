import mongoose from 'mongoose';

export const ANALYTE_TYPES = ['numeric', 'text', 'choice', 'longtext'];
export const SEXES = ['F', 'M', 'O', 'U'];

const RefRangeSchema = new mongoose.Schema(
    {
        sex: { type: String, enum: ['any', 'F', 'M'], default: 'any' },
        ageFromDays: Number,
        ageToDays: Number,
        low: Number,
        high: Number,
        text: String,
    },
    { _id: false },
);

// One measured or reported item in a panel. `key` is permanent: reports store
// values under it, so it can never be renamed or removed, only deactivated.
const AnalyteSchema = new mongoose.Schema(
    {
        key: { type: String, required: true },
        label: { type: String, required: true },
        type: { type: String, enum: ANALYTE_TYPES, default: 'text' },
        unit: String,
        decimals: Number,
        choices: [String],
        normalChoices: [String],
        loinc: String,
        // Other codes for this analyte (an instrument's, a result file's, an
        // earlier system's), matched without regard to case by importers.
        codes: [String],
        required: { type: Boolean, default: false },
        refRanges: [RefRangeSchema],
        criticalLow: Number,
        criticalHigh: Number,
        active: { type: Boolean, default: true },
    },
    { _id: false },
);

// An orderable test. `code` is permanent; panels are deactivated, never deleted.
const PanelSchema = new mongoose.Schema(
    {
        code: { type: String, required: true, unique: true },
        name: { type: String, required: true },
        color: { type: Number, min: 1, max: 6, default: 1 },
        containerType: { type: String, required: true },
        // Other codes for this panel, as for analytes.
        codes: [String],
        active: { type: Boolean, default: true },
        example: { type: Boolean, default: false },
        analytes: [AnalyteSchema],
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const definePanel = () => mongoose.model('Panel', PanelSchema);
export default /** @type {ReturnType<typeof definePanel>} */ (mongoose.models.Panel) ?? definePanel();
