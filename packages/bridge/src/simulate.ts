import { parseArgs } from 'node:util';
import { bloodCount, oruMessage, sendTo, sendWhenConnected } from './simulator.ts';

// npm run simulate -- --connect localhost:5100 --sample 261211000101
// npm run simulate -- --listen 6000 --sample 261211000101 --repeat
//
// Sends a synthetic blood count for each sample ID, as an HL7 analyzer
// would. --connect: to a bridge listening for this analyzer (tcp-server).
// --listen: wait for a bridge that connects to this analyzer (tcp-client).
// --qc sends a quality-control sample; --repeat sends each message twice,
// as an analyzer does when it missed an acknowledgement.

const { values } = parseArgs({
    options: {
        connect: { type: 'string' },
        listen: { type: 'string' },
        sample: { type: 'string', multiple: true, default: [] },
        qc: { type: 'boolean', default: false },
        repeat: { type: 'boolean', default: false },
        sender: { type: 'string', default: 'SIMULATOR^LAB' },
    },
});

const samples = [...values.sample, ...(values.qc ? [`QC-${Date.now().toString().slice(-6)}`] : [])];
if (!samples.length || (!values.connect && !values.listen)) {
    console.log('Usage: simulate (--connect host:port | --listen port) --sample <barcode> [--sample …] [--qc] [--repeat]');
    process.exit(1);
}
const messages = samples.flatMap((sampleId) => {
    const m = oruMessage({ sampleId, results: bloodCount(), sender: values.sender });
    return values.repeat ? [m, m] : [m];
});

let codes: string[];
if (values.connect) {
    const [host = 'localhost', port = '5100'] = values.connect.includes(':') ? values.connect.split(':') : ['localhost', values.connect];
    codes = await sendTo(host, Number(port), messages);
} else {
    console.log(`Waiting for the bridge to connect on port ${values.listen}…`);
    codes = await sendWhenConnected(Number(values.listen), messages);
}
messages.forEach((m, i) => console.log(`${m.split('\r')[1]?.split('|')[3]}: ${codes[i]}`));
