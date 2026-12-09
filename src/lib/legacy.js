// The six report forms from before Phase 2, kept only to display the old,
// read-only reports: their names, colours, field order and display labels.
// New results come from the test catalogue instead.

const f = (key, label = key) => ({ key, label });
const comment = f('Comment');
const refBy = f('Ref. By', 'Referred by');

const LEGACY_TEMPLATES = [
    {
        name: 'Biochemistry Markers',
        color: 'var(--tpl-1)',
        fields: [f('Alpha Glucosidase'), f('Fructose'), refBy, f('Zinc'), comment],
    },
    {
        name: 'Blood Test',
        color: 'var(--tpl-2)',
        fields: [
            ...['Hemoglobin', 'Red blood cells', 'Hematocrit', 'MCV', 'MCH', 'MCHC', 'Platelets', 'White blood cells', 'Neutrophils'].map((k) => f(k)),
            f('Neut.Staaf', 'Neut. Staaf'),
            ...['Neut. Seg.', 'Lymphocytes', 'Monocytes', 'Eosinophils'].map((k) => f(k)),
            f('Basophiles', 'Basophils'),
            comment,
        ],
    },
    {
        name: 'Bone Marrow Examination',
        color: 'var(--tpl-3)',
        fields: [
            ...['Site', 'Cellularity', 'Erythroblasts', 'Granulopoiesis', 'Lymphocytes'].map((k) => f(k)),
            refBy,
            ...['Blast', 'Promyelocyte', 'Myelocytes', 'Metamyelocytes', 'Band'].map((k) => f(k)),
            f('Netrophils', 'Neutrophils'),
            f('Eosinophils'),
            f('M / E Ratio', 'M/E ratio'),
            comment,
        ],
    },
    {
        name: 'Culture Sensitivity',
        color: 'var(--tpl-4)',
        fields: [
            f('Type of Specimen', 'Type of specimen'),
            f('Leucocytes'),
            f('RBCs'),
            f('Gram Stain', 'Gram stain'),
            f('Bacterial Shape', 'Bacterial shape'),
            refBy,
            f('Bacterial Arrangement', 'Bacterial arrangement'),
            f('Culture Result (MICRO-ORGANISM)', 'Culture result (micro-organism)'),
            ...['Antibiogrammes', 'Sensitivity', 'Intermediate', 'Resistant'].map((k) => f(k)),
            comment,
        ],
    },
    {
        name: 'Semen Examination',
        color: 'var(--tpl-5)',
        fields: [
            ...['Abstinence', 'Collection', 'Volume', 'Color'].map((k) => f(k)),
            f('Oder', 'Odor'),
            f('PH', 'pH'),
            f('Viscosity'),
            f('Liquefaction Time', 'Liquefaction time'),
            f('Liquefaction State', 'Liquefaction state'),
            f('Concentration'),
            f('Total Sperm Count', 'Total sperm count'),
            f('Progressive Motility (PR)', 'Progressive motility (PR)'),
            f('Total Motility (PR + NP)', 'Total motility (PR + NP)'),
            f('Morphology Normal', 'Morphology normal'),
            f('Morphology Index', 'Morphology index'),
            f('Aggregation'),
            f('Agglutination'),
            f('WBC'),
            f('Immature Cell', 'Immature cells'),
            f('Round Cell', 'Round cells'),
            ...['Class A (fast & prog)', 'Class B (slow & prog)', 'Class C (non progressive)', 'Class D (immotile)', 'Vitality', 'Dead', 'Alive'].map((k) => f(k)),
            f('DNA Fragmentation Index', 'DNA fragmentation index'),
            comment,
        ],
    },
    {
        name: 'Stool Examination',
        color: 'var(--tpl-6)',
        fields: [
            ...['Color', 'Consistency', 'Blood', 'Mucus'].map((k) => f(k)),
            f('PH', 'pH'),
            refBy,
            f('Red blood cells'),
            f('Pus Cells', 'Pus cells'),
            ...['Cysts', 'Crystals', 'Trophozoites', 'Ova', 'Larva'].map((k) => f(k)),
            f('Blood (Occult)', 'Blood (occult)'),
            f('Others'),
            comment,
        ],
    },
];

export const legacyTemplateNames = LEGACY_TEMPLATES.map((t) => t.name);

export function legacyTemplate(name) {
    return LEGACY_TEMPLATES.find((t) => t.name === name) ?? null;
}

const labelByKey = new Map(LEGACY_TEMPLATES.flatMap((t) => t.fields).map((x) => [x.key, x.label]));
export function legacyLabel(key) {
    return labelByKey.get(key) ?? key;
}
