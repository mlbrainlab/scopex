import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// An EMR (or other hospital system) that exchanges HL7 with Scopex through a
// lab bridge. Orders in: the EMR connects to the bridge and sends ORM^O01 or
// OML^O21 over MLLP. Results out come in Phase 5b.
const EndpointSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        bridge: { type: mongoose.Schema.Types.ObjectId, ref: 'Bridge', required: true, index: true },
        // The EMR's MSH-3 and MSH-4. When set, a message naming another
        // sender is refused (recorded as an error).
        senderApp: { type: String, default: '' },
        senderFacility: { type: String, default: '' },
        ordersIn: {
            _id: false,
            enabled: { type: Boolean, default: false },
            host: { type: String, default: '' },
            port: Number,
            // The addresses the EMR connects from; empty: any. The bridge
            // closes other connections.
            allowFrom: { type: [String], default: [] },
        },
        // The EMR's test codes for catalogue tests, used for orders in (and
        // results out, Phase 5b). Codes not here are looked up in the catalogue.
        codeMap: [{ _id: false, code: String, panel: String }],
        active: { type: Boolean, default: true },
        createdBy: actor,
        updatedBy: actor,
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const defineEndpoint = () => mongoose.model('Endpoint', EndpointSchema);
export default (mongoose.models.Endpoint as ReturnType<typeof defineEndpoint>) ?? defineEndpoint();
