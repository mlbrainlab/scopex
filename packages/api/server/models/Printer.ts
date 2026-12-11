import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// A ZPL label printer on the lab network, reached through one lab bridge on
// its raw port (9100 on Zebra printers).
const PrinterSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge', required: true, index: true },
        host: { type: String, required: true, trim: true },
        port: { type: Number, default: 9100 },
        // The printhead: 203 dpi (8 dots/mm) or 300 dpi (12 dots/mm).
        dpi: { type: Number, enum: [203, 300], default: 203 },
        // Chosen first on the labels page.
        isDefault: { type: Boolean, default: false },
        active: { type: Boolean, default: true },
        createdBy: actor,
        updatedBy: actor,
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const definePrinter = () => mongoose.model('Printer', PrinterSchema);
export default (mongoose.models.Printer as ReturnType<typeof definePrinter>) ?? definePrinter();
