import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// An EMR (or other hospital system) that exchanges HL7 with Scopex through a
// lab bridge. Orders in: the EMR connects to the bridge and sends ORM^O01 or
// OML^O21 over MLLP. Results out: when a test's results are released (or a
// correction is), the bridge sends an ORU^R01 to the EMR over MLLP, or
// writes it as a file in a folder.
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
        resultsOut: {
            _id: false,
            enabled: { type: Boolean, default: false },
            kind: { type: String, enum: ['mllp', 'file', 'sftp'], default: 'mllp' },
            // mllp, sftp: the EMR's address and port, which the bridge connects to.
            host: { type: String, default: '' },
            port: Number,
            // file: a folder under the bridge's export folder; sftp: a folder
            // on the SFTP server.
            folder: { type: String, default: '' },
            // sftp: the user the bridge logs in as (with its own SSH key), and
            // the server's host key (SHA256:…): no other server is trusted.
            username: { type: String, default: '' },
            hostKey: { type: String, default: '' },
            // ordered: results of orders this EMR sent; all: every order's.
            scope: { type: String, enum: ['ordered', 'all'], default: 'ordered' },
        },
        // The EMR's test codes for catalogue tests, used for orders in and
        // results out. Codes not here are looked up in the catalogue.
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
