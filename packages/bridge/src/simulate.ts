import { parseArgs } from 'node:util';
import { astmOrdersIn, astmQuery, astmResults, astmTo, astmWhenConnected, bloodCount, oruMessage, sendTo, sendWhenConnected } from './simulator.ts';

// npm run simulate -- --connect localhost:5100 --sample 261211000101
// npm run simulate -- --listen 6000 --sample 261211000101 --repeat
// npm run simulate -- --astm --connect localhost:5101 --sample 261211000101
// npm run simulate -- --astm --query --connect localhost:5101 --sample 261211000101
//
// Sends a synthetic blood count for each sample ID, as an analyzer would:
// HL7 over MLLP, or ASTM with --astm. --connect: to a bridge listening for
// this analyzer (tcp-server). --listen: wait for a bridge that connects to
// this analyzer (tcp-client). --qc sends a quality-control sample; --repeat
// sends each message twice, as an analyzer does when it missed an
// acknowledgement. --query (ASTM) asks which tests to run for the samples
// instead, and prints the answer.

const { values } = parseArgs({
    options: {
        connect: { type: 'string' },
        listen: { type: 'string' },
        sample: { type: 'string', multiple: true, default: [] },
        qc: { type: 'boolean', default: false },
        repeat: { type: 'boolean', default: false },
        astm: { type: 'boolean', default: false },
        query: { type: 'boolean', default: false },
        sender: { type: 'string', default: 'SIMULATOR^LAB' },
    },
});

const qcId = `QC-${Date.now().toString().slice(-6)}`;
const samples = [...values.sample, ...(values.qc ? [qcId] : [])];
if (!samples.length || (!values.connect && !values.listen) || (values.query && !values.astm)) {
    console.log('Usage: simulate [--astm [--query]] (--connect host:port | --listen port) --sample <barcode> [--sample …] [--qc] [--repeat]');
    process.exit(1);
}
const [host = 'localhost', port = '5100'] = values.connect?.includes(':') ? values.connect.split(':') : ['localhost', values.connect ?? values.listen];
if (values.listen) console.log(`Waiting for the bridge to connect on port ${values.listen}…`);

if (values.astm) {
    const messages = values.query
        ? [astmQuery(samples)]
        : samples.flatMap((sampleId) => {
              const m = astmResults({ sampleId, results: bloodCount(), qc: sampleId === qcId });
              return values.repeat ? [m, m] : [m];
          });
    const options = { answers: values.query ? 1 : 0 };
    const { delivered, received } = values.connect ? await astmTo(host, Number(port), messages, options) : await astmWhenConnected(Number(values.listen), messages, options);
    if (values.query) {
        for (const o of astmOrdersIn(received[0] ?? 'H|\\^&\rL|1|I')) console.log(`${o.sampleId}: ${o.reportType === 'Y' ? 'no order' : o.tests.join(', ')}`);
    } else {
        messages.forEach((m, i) => console.log(`${m.split('\r')[2]?.split('|')[2]}: ${delivered[i] ? 'accepted' : 'not accepted'}`));
    }
} else {
    const messages = samples.flatMap((sampleId) => {
        const m = oruMessage({ sampleId, results: bloodCount(), sender: values.sender });
        return values.repeat ? [m, m] : [m];
    });
    const codes = values.connect ? await sendTo(host, Number(port), messages) : await sendWhenConnected(Number(values.listen), messages);
    messages.forEach((m, i) => console.log(`${m.split('\r')[1]?.split('|')[3]}: ${codes[i]}`));
}
