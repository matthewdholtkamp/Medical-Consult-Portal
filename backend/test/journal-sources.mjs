// Public source metadata and short abstract summaries for repeatable ranking checks.
// Each related publication is supplied before the requested primary trial.
export const trials = [
    {
        name: 'SELECT2',
        topic: 'thrombectomy large core ischemic stroke',
        scope: 'Focus on SELECT2, 90-day disability, complications, and which patients the findings apply to.',
        primary: '36762865',
        articles: [
            {
                pmid: '41906875', year: '2026',
                title: 'Cerebral Edema in Patients With Large Ischemic Core After Thrombectomy: A Secondary Analysis of SELECT2 Randomized Trial',
                abstract: 'This prespecified secondary analysis of SELECT2 examined midline shift after treatment.'
            },
            {
                pmid: '36762865', year: '2023',
                title: 'Trial of Endovascular Thrombectomy for Large Ischemic Strokes',
                abstract: 'In SELECT2, investigators randomly assigned participants to thrombectomy plus medical care or medical care alone. Disability was measured at 90 days.'
            }
        ]
    },
    {
        name: 'DAPA-CKD',
        topic: 'dapagliflozin chronic kidney disease albuminuria',
        scope: 'Focus on DAPA-CKD, the primary composite and how eligibility limits extrapolation.',
        primary: '32970396',
        articles: [
            {
                pmid: '33338413', year: '2021',
                title: 'Effects of dapagliflozin on major adverse kidney and cardiovascular events in patients with diabetic and non-diabetic chronic kidney disease: a prespecified analysis from the DAPA-CKD trial',
                abstract: 'This prespecified subgroup analysis of DAPA-CKD compared outcomes by diabetes status and cause of kidney disease.'
            },
            {
                pmid: '32970396', year: '2020',
                title: 'Dapagliflozin in Patients with Chronic Kidney Disease',
                abstract: 'In DAPA-CKD, investigators randomly assigned adults with chronic kidney disease and albuminuria to dapagliflozin or placebo and assessed a kidney and cardiovascular composite.'
            }
        ]
    },
    {
        name: 'TRISS',
        topic: 'transfusion hemoglobin threshold septic shock TRISS',
        scope: 'Focus on the TRISS primary endpoint, transfusion exposure, and populations to which the findings should not be extrapolated.',
        primary: '25270275',
        articles: [
            {
                pmid: '27910086', year: '2017',
                title: 'Higher vs. lower haemoglobin threshold for transfusion in septic shock: subgroup analyses of the TRISS trial',
                abstract: 'These post-hoc TRISS analyses assessed 90-day mortality in subgroups of patients from the parent transfusion trial.'
            },
            {
                pmid: '25270275', year: '2014',
                title: 'Lower versus higher hemoglobin threshold for transfusion in septic shock',
                abstract: 'In TRISS, investigators randomly assigned ICU patients with septic shock to two red-cell transfusion thresholds. The primary outcome was 90-day mortality.'
            }
        ]
    }
];

// Reduced copy of the official JTS index, including related entries that can
// compete in the ranking. The PDF dates below come from their title pages.
export const jtsIndex = `
<ul>
    <li><a href="/assets/docs/cpgs/K9_Hypothermia_CPG_C10_22_June_2026.pdf">K9 Hypothermia and Cold Injuries</a>, 22 Jun 2026</li>
    <li><a href="/assets/docs/cpgs/Burn_Management_PFC_13_Jan_2017_ID57.pdf">Burn Wound Management in Prolonged Field Care</a>, 13 Jan 2017</li>
    <li><a href="/assets/docs/cpgs/Damage_Control_Resuscitation_12_Jul_2019_ID18.pdf">Damage Control Resuscitation</a>, 12 Jul 2019</li>
    <li><a href="/assets/docs/cpgs/Burn_Care_CPG_10_June_2025_ID12_v1.3.pdf">Burn Care</a>, 10 June 2025</li>
    <li><a href="/assets/docs/cpgs/Hypothermia_Prevention_Treatment_07_Jun_2023_ID23.pdf">Hypothermia Prevention, Monitoring, and Management</a>, 7 Jun 2023</li>
    <li><a href="/assets/docs/cpgs/Orthopaedic_Trauma_Extremity_Fractures_ID56_22_Jun_2026.pdf">Orthopaedic Trauma: Extremity Fractures</a>, 22 Jun 2026</li>
    <li><a href="/assets/docs/cpgs/Pelvic_Fracture_Care_17_Feb_2026_ID34v1.1.pdf">Pelvic Fracture Care</a>, 17 Feb 2026</li>
</ul>`;

export const guidelines = [
    {
        name: 'Hypothermia',
        topic: 'hypothermia prevention monitoring management',
        scope: 'Compare the guideline and primary evidence for temperature monitoring in trauma, and identify where evidence from different settings may not transfer.',
        url: 'https://jts.health.mil/assets/docs/cpgs/Hypothermia_Prevention_Treatment_07_Jun_2023_ID23.pdf#page=9',
        pdfDate: '07 Jun 2023',
        excerpt: 'Continuous temperature monitoring is preferred, and temperatures should be documented on arrival to and discharge from the facility.'
    },
    {
        name: 'Burn Care',
        topic: 'burn care resuscitation thermal injury',
        scope: 'Focus on how the guideline addresses fluid monitoring, uncertainty behind the evidence, and limiting extrapolation to other settings.',
        url: 'https://jts.health.mil/assets/docs/cpgs/Burn_Care_CPG_10_June_2025_ID12_v1.3.pdf#page=10',
        pdfDate: '10 June 2025',
        excerpt: 'UOP may not be a reliable indicator of adequate resuscitation in some patients.'
    },
    {
        name: 'Pelvic fracture',
        topic: 'pelvic fracture care hemorrhage',
        scope: 'Focus on the guideline rationale, practical limitations and quality of the supporting studies.',
        url: 'https://jts.health.mil/assets/docs/cpgs/Pelvic_Fracture_Care_17_Feb_2026_ID34v1.1.pdf#page=7',
        pdfDate: '17 Feb 2026',
        excerpt: 'Pelvic stabilization can be initially accomplished with a circumferential compression device or pelvic binder.'
    }
];
