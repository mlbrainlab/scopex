// Report templates for each lab test.
//
// `key` is what gets stored in MongoDB (formData[key]) and must never change,
// or new records stop matching old ones. `label` is only what the form shows,
// so spelling fixes go there. A field without a label displays its key.
//
// `color` is the template's identity colour: a CSS variable (see index.css)
// holding a validated categorical palette slot, stepped separately for light
// and dark. It always appears next to the template name, never alone.

const text = (key, label) => ({ key, label: label ?? key, type: 'text' });
const comment = { key: 'Comment', label: 'Comment', type: 'textarea' };

export const templates = [
    {
        name: 'Biochemistry Markers',
        color: 'var(--tpl-1)',
        requiredFields: [text('Alpha Glucosidase'), text('Fructose')],
        optionalFields: [text('Ref. By', 'Referred by'), text('Zinc'), comment],
    },
    {
        name: 'Blood Test',
        color: 'var(--tpl-2)',
        requiredFields: [
            text('Hemoglobin'),
            text('Red blood cells'),
            text('Hematocrit'),
            text('MCV'),
            text('MCH'),
            text('MCHC'),
        ],
        optionalFields: [
            text('Platelets'),
            text('White blood cells'),
            text('Neutrophils'),
            text('Neut.Staaf', 'Neut. Staaf'),
            text('Neut. Seg.'),
            text('Lymphocytes'),
            text('Monocytes'),
            text('Eosinophils'),
            text('Basophiles', 'Basophils'),
            comment,
        ],
    },
    {
        name: 'Bone Marrow Examination',
        color: 'var(--tpl-3)',
        requiredFields: [
            text('Site'),
            text('Cellularity'),
            text('Erythroblasts'),
            text('Granulopoiesis'),
            text('Lymphocytes'),
        ],
        optionalFields: [
            text('Ref. By', 'Referred by'),
            text('Blast'),
            text('Promyelocyte'),
            text('Myelocytes'),
            text('Metamyelocytes'),
            text('Band'),
            text('Netrophils', 'Neutrophils'),
            text('Eosinophils'),
            text('M / E Ratio', 'M/E ratio'),
            comment,
        ],
    },
    {
        name: 'Culture Sensitivity',
        color: 'var(--tpl-4)',
        requiredFields: [
            text('Type of Specimen', 'Type of specimen'),
            text('Leucocytes'),
            text('RBCs'),
            text('Gram Stain', 'Gram stain'),
            text('Bacterial Shape', 'Bacterial shape'),
        ],
        optionalFields: [
            text('Ref. By', 'Referred by'),
            text('Bacterial Arrangement', 'Bacterial arrangement'),
            text('Culture Result (MICRO-ORGANISM)', 'Culture result (micro-organism)'),
            text('Antibiogrammes'),
            text('Sensitivity'),
            text('Intermediate'),
            text('Resistant'),
            comment,
        ],
    },
    {
        name: 'Semen Examination',
        color: 'var(--tpl-5)',
        requiredFields: [
            text('Abstinence'),
            text('Collection'),
            text('Volume'),
            text('Color'),
            text('Oder', 'Odor'),
            text('PH', 'pH'),
        ],
        optionalFields: [
            text('Viscosity'),
            text('Liquefaction Time', 'Liquefaction time'),
            text('Liquefaction State', 'Liquefaction state'),
            text('Concentration'),
            text('Total Sperm Count', 'Total sperm count'),
            text('Progressive Motility (PR)', 'Progressive motility (PR)'),
            text('Total Motility (PR + NP)', 'Total motility (PR + NP)'),
            text('Morphology Normal', 'Morphology normal'),
            text('Morphology Index', 'Morphology index'),
            text('Aggregation'),
            text('Agglutination'),
            text('WBC'),
            text('Immature Cell', 'Immature cells'),
            text('Round Cell', 'Round cells'),
            text('Class A (fast & prog)'),
            text('Class B (slow & prog)'),
            text('Class C (non progressive)'),
            text('Class D (immotile)'),
            text('Vitality'),
            text('Dead'),
            text('Alive'),
            text('DNA Fragmentation Index', 'DNA fragmentation index'),
            comment,
        ],
    },
    {
        name: 'Stool Examination',
        color: 'var(--tpl-6)',
        requiredFields: [
            text('Color'),
            text('Consistency'),
            text('Blood'),
            text('Mucus'),
            text('PH', 'pH'),
        ],
        optionalFields: [
            text('Ref. By', 'Referred by'),
            text('Red blood cells'),
            text('Pus Cells', 'Pus cells'),
            text('Cysts'),
            text('Crystals'),
            text('Trophozoites'),
            text('Ova'),
            text('Larva'),
            text('Blood (Occult)', 'Blood (occult)'),
            text('Others'),
            comment,
        ],
    },
];

export const templateNames = templates.map((t) => t.name);

export function getTemplate(name) {
    return templates.find((t) => t.name === name) ?? null;
}

// Display label for a stored formData key, across all templates.
const labelByKey = new Map(
    templates.flatMap((t) => [...t.requiredFields, ...t.optionalFields]).map((f) => [f.key, f.label]),
);
export function labelFor(key) {
    return labelByKey.get(key) ?? key;
}
