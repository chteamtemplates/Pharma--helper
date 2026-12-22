import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { createDatabase, type AppDatabase } from './client';
import { runMigrations } from './migrate';
import { chapters, modules, settings, universities } from './schema';
import { AUTHORITATIVE_PLATFORM_PHASE_SETTING } from '../config/platform';

const ALGERIAN_PHARMACY_UNIVERSITIES = [
  {
    id: 'univ-alger',
    code: 'ALGER-1',
    nameFr: 'Université d’Alger 1 — Faculté de Pharmacie',
    nameAr: 'جامعة الجزائر 1 — كلية الصيدلة',
    city: 'Alger',
  },
  {
    id: 'univ-oran',
    code: 'ORAN-1',
    nameFr: 'Université d’Oran 1 — Département de Pharmacie',
    nameAr: 'جامعة وهران 1 — قسم الصيدلة',
    city: 'Oran',
  },
  {
    id: 'univ-constantine',
    code: 'CONST-3',
    nameFr: 'Université Constantine 3 — Faculté de Médecine / Pharmacie',
    nameAr: 'جامعة قسنطينة 3 — كلية الطب / الصيدلة',
    city: 'Constantine',
  },
  {
    id: 'univ-annaba',
    code: 'ANNABA-BM',
    nameFr: 'Université Badji Mokhtar Annaba — Pharmacie',
    nameAr: 'جامعة باجي مختار عنابة — الصيدلة',
    city: 'Annaba',
  },
  {
    id: 'univ-setif',
    code: 'SETIF-1',
    nameFr: 'Université Ferhat Abbas Sétif 1 — Pharmacie',
    nameAr: 'جامعة فرحات عباس سطيف 1 — الصيدلة',
    city: 'Sétif',
  },
  {
    id: 'univ-tlemcen',
    code: 'TLEMCEN-AB',
    nameFr: 'Université Abou Bekr Belkaïd Tlemcen — Pharmacie',
    nameAr: 'جامعة أبو بكر بلقايد تلمسان — الصيدلة',
    city: 'Tlemcen',
  },
  {
    id: 'univ-blida',
    code: 'BLIDA-1',
    nameFr: 'Université Saad Dahlab Blida 1 — Pharmacie',
    nameAr: 'جامعة سعد دحلب البليدة 1 — الصيدلة',
    city: 'Blida',
  },
  {
    id: 'univ-batna',
    code: 'BATNA-2',
    nameFr: 'Université Batna 2 — Pharmacie',
    nameAr: 'جامعة باتنة 2 — الصيدلة',
    city: 'Batna',
  },
];

interface SeedChapter {
  slug: string;
  titleFr: string;
  titleAr: string;
  summaryFr: string;
  summaryAr: string;
}

interface SeedModule {
  code: string;
  studyYear: number;
  semester: number;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number;
  chapters: SeedChapter[];
}

// Synthetic development curriculum aligned with the 6-year Algerian pharmacy track.
// Marked isDemoSeed = true and fully editable by administrators.
export const DEMO_CURRICULUM_MODULES: SeedModule[] = [
  // Year 1
  {
    code: 'Y1-CHIM-GEN',
    studyYear: 1,
    semester: 1,
    titleFr: 'Chimie générale et minérale',
    titleAr: 'الكيمياء العامة والمعدنية',
    descriptionFr: 'Structure atomique, liaisons chimiques, équilibres en solution aqueuse et cinétique.',
    descriptionAr: 'البنية الذرية، الروابط الكيميائية، التوازنات في المحاليل المائية والحركية الكيميائية.',
    coefficient: 3,
    chapters: [
      {
        slug: 'structure-atomique',
        titleFr: 'Structure atomique et classification périodique',
        titleAr: 'البنية الذرية والتصنيف الدوري',
        summaryFr: 'Configuration électronique, orbitales et propriétés périodiques.',
        summaryAr: 'التوزيع الإلكتروني، المدارات والخواص الدورية.',
      },
      {
        slug: 'equilibres-acido-basiques',
        titleFr: 'Équilibres acido-basiques et pH',
        titleAr: 'التوازنات الحمضية القاعدية ودرجة الحموضة',
        summaryFr: 'Calculs de pH, solutions tampons et dosages acidimétriques.',
        summaryAr: 'حساب درجة الحموضة، المحاليل المنظمة والمعايرة.',
      },
    ],
  },
  {
    code: 'Y1-BIO-CELL',
    studyYear: 1,
    semester: 1,
    titleFr: 'Biologie cellulaire et cytologie',
    titleAr: 'بيولوجيا الخلية وعلم الخلايا',
    descriptionFr: 'Organisation structurale et fonctionnelle des cellules eucaryotes et procaryotes.',
    descriptionAr: 'التنظيم البنيوي والوظيفي للخلايا حقيقية وبدائية النواة.',
    coefficient: 2,
    chapters: [
      {
        slug: 'membrane-plasmique',
        titleFr: 'Membrane plasmique et transport cellulaire',
        titleAr: 'الغشاء البلازمي والنقل الخلوي',
        summaryFr: 'Bicouche lipidique, canaux ioniques et transport actif.',
        summaryAr: 'الطبقة الدهنية المزدوجة، القنوات الأيونية والنقل النشط.',
      },
    ],
  },
  {
    code: 'Y1-BOTA',
    studyYear: 1,
    semester: 2,
    titleFr: 'Botanique pharmaceutique',
    titleAr: 'علم النبات الصيدلاني',
    descriptionFr: 'Systématique végétale, morphologie et plantes d’intérêt officinal.',
    descriptionAr: 'تصنيف النباتات، التشكل والنباتات ذات الأهمية الصيدلانية.',
    coefficient: 2,
    chapters: [
      {
        slug: 'angiospermes-medicinales',
        titleFr: 'Grandes familles d’angiospermes médicinales',
        titleAr: 'العائلات الكبرى للنباتات كاسيات البذور الطبية',
        summaryFr: 'Critères botaniques d’identification des familles officinales.',
        summaryAr: 'المعايير النباتية لتحديد العائلات الطبية.',
      },
    ],
  },
  // Year 2
  {
    code: 'Y2-CHIM-ANA',
    studyYear: 2,
    semester: 1,
    titleFr: 'Chimie analytique',
    titleAr: 'الكيمياء التحليلية',
    descriptionFr: 'Méthodes volumétriques, électrochimiques et séparatives appliquées au médicament.',
    descriptionAr: 'الطرق الحجمية والكهروكيميائية وطرق الفصل المطبقة على الدواء.',
    coefficient: 3,
    chapters: [
      {
        slug: 'chromatographie-liquide',
        titleFr: 'Principes de chromatographie liquide (HPLC)',
        titleAr: 'مبادئ الاستشراب السائل عالي الأداء',
        summaryFr: 'Phases stationnaires, phases mobiles et paramètres de séparation.',
        summaryAr: 'الأطوار الثابتة والمتحركة ومعاملات الفصل.',
      },
      {
        slug: 'titrages-oxydoreduction',
        titleFr: 'Titrages d’oxydoréduction et potentiométrie',
        titleAr: 'معايرة الأكسدة والإرجاع وقياس الجهد',
        summaryFr: 'Équation de Nernst et courbes potentiométriques.',
        summaryAr: 'معادلة نرنست ومنحنيات قياس الجهد.',
      },
    ],
  },
  {
    code: 'Y2-BIOCH-META',
    studyYear: 2,
    semester: 1,
    titleFr: 'Biochimie structurale et métabolique',
    titleAr: 'الكيمياء الحيوية البنيوية والأيضية',
    descriptionFr: 'Glucides, lipides, protéines, enzymologie et voies métaboliques majeures.',
    descriptionAr: 'السكريات، الدهون، البروتينات، علم الإنزيمات والمسارات الأيضية الرئيسية.',
    coefficient: 3,
    chapters: [
      {
        slug: 'cinetique-enzymatique',
        titleFr: 'Cinétique enzymatique de Michaelis-Menten',
        titleAr: 'الحركية الإنزيمية لميكايليس-منتن',
        summaryFr: 'Constantes Km, Vmax et types d’inhibition enzymatique.',
        summaryAr: 'ثوابت Km و Vmax وأنواع التثبيط الإنزيمي.',
      },
    ],
  },
  // Year 3
  {
    code: 'Y3-PHARMACO-GEN',
    studyYear: 3,
    semester: 1,
    titleFr: 'Pharmacologie générale et moléculaire',
    titleAr: 'علم الأدوية العام والجزيئي',
    descriptionFr: 'Pharmacocinétique ADME, pharmacodynamie et cibles des médicaments.',
    descriptionAr: 'الحركية الدوائية والديناميكا الدوائية والأهداف الجزيئية للأدوية.',
    coefficient: 4,
    chapters: [
      {
        slug: 'pharmacocinetique-adme',
        titleFr: 'Absorption, distribution, métabolisme et élimination',
        titleAr: 'الامتصاص والتوزع والأيض والإطراح',
        summaryFr: 'Biodisponibilité, clairance, volume de distribution et demi-vie.',
        summaryAr: 'التوافر الحيوي، التصفية، حجم التوزع وعمر النصف.',
      },
      {
        slug: 'recepteurs-pharmacodynamie',
        titleFr: 'Récepteurs et relations dose-effet',
        titleAr: 'المستقبلات وعلاقات الجرعة والتأثير',
        summaryFr: 'Agonistes complets, partiels, antagonistes compétitifs et non compétitifs.',
        summaryAr: 'الناهضات الكاملة والجزئية والمضادات التنافسية وغير التنافسية.',
      },
    ],
  },
  {
    code: 'Y3-GALENIQUE',
    studyYear: 3,
    semester: 2,
    titleFr: 'Pharmacie galénique et biopharmacie',
    titleAr: 'الصيدلة الغالينية والصيدلة الحيوية',
    descriptionFr: 'Formulation, opérations pharmaceutiques et formes solides, liquides et stériles.',
    descriptionAr: 'الصياغة، العمليات الصيدلانية والأشكال الصلبة والسائلة والمعقمة.',
    coefficient: 3,
    chapters: [
      {
        slug: 'comprimes-enrobage',
        titleFr: 'Comprimés et contrôles pharmacotechniques',
        titleAr: 'الأقراص والاختبارات التقنية الصيدلانية',
        summaryFr: 'Dureté, friabilité, désagrégation et dissolution in vitro.',
        summaryAr: 'الصلابة، الهشاشة، التفكك والذوبان المخبرية.',
      },
    ],
  },
  // Year 4
  {
    code: 'Y4-PHARMACO-CLIN',
    studyYear: 4,
    semester: 1,
    titleFr: 'Pharmacologie spéciale et thérapeutique',
    titleAr: 'علم الأدوية الخاص والعلاجي',
    descriptionFr: 'Classes pharmacologiques cardiovasculaires, anti-infectieuses et du SNC.',
    descriptionAr: 'الفئات الدوائية القلبية الوعائية ومضادات العدوى والجهاز العصبي المركزي.',
    coefficient: 4,
    chapters: [
      {
        slug: 'antibiotiques-beta-lactamines',
        titleFr: 'Bêta-lactamines et mécanismes de résistance',
        titleAr: 'البيتالاكتامات وآليات المقاومة البكتيرية',
        summaryFr: 'Pénicillines, céphalosporines, carbapénèmes et bêta-lactamases.',
        summaryAr: 'البنسلينات والسيفالوسبورينات والكاربابينيمات وإنزيمات البيتالاكتاماز.',
      },
      {
        slug: 'antihypertenseurs',
        titleFr: 'Antihypertenseurs et système rénine-angiotensine',
        titleAr: 'خافضات ضغط الدم ونظام الرينين-أنجيوتنسين',
        summaryFr: 'IEC, ARA II, inhibiteurs calciques et diurétiques.',
        summaryAr: 'مثبطات الإنزيم المحول، حاصرات مستقبلات الأنجيوتنسين وحاصرات قنوات الكالسيوم.',
      },
    ],
  },
  {
    code: 'Y4-MICROBIO',
    studyYear: 4,
    semester: 2,
    titleFr: 'Microbiologie médicale et immunologie',
    titleAr: 'علم الأحياء الدقيقة الطبي والمناعة',
    descriptionFr: 'Bactériologie, virologie, diagnostic microbiologique et réponse immunitaire.',
    descriptionAr: 'علم الجراثيم والفيروسات والتشخيص المخبري والاستجابة المناعية.',
    coefficient: 3,
    chapters: [
      {
        slug: 'antibiogramme-cmi',
        titleFr: 'Antibiogramme et détermination des CMI',
        titleAr: 'اختبار الحساسية للمضادات الحيوية وتحديد التركيز المثبط الأدنى',
        summaryFr: 'Interprétation selon les référentiels cliniques.',
        summaryAr: 'تفسير النتائج وفق المعايير السريرية.',
      },
    ],
  },
  // Year 5
  {
    code: 'Y5-TOXICO',
    studyYear: 5,
    semester: 1,
    titleFr: 'Toxicologie clinique et analytique',
    titleAr: 'علم السموم السريري والتحليلي',
    descriptionFr: 'Toxiques médicamenteux, industriels, analytique toxicologique et antidotes.',
    descriptionAr: 'السموم الدوائية والصناعية والتحليل السمي والترياقات.',
    coefficient: 3,
    chapters: [
      {
        slug: 'intoxications-medicamenteuses',
        titleFr: 'Intoxications au paracétamol et salicylés',
        titleAr: 'التسمم بالباراسيتامول والساليسيلات',
        summaryFr: 'Nomogramme de Rumack-Matthew et N-acétylcystéine.',
        summaryAr: 'مخطط روماك-ماثيو واستخدام إن-أسيتيل سيستئين.',
      },
    ],
  },
  {
    code: 'Y5-PHARM-HOSP',
    studyYear: 5,
    semester: 2,
    titleFr: 'Pharmacie clinique et hospitalière',
    titleAr: 'الصيدلة السريرية والاستشفائية',
    descriptionFr: 'Validation d’ordonnance, interactions médicamenteuses et suivi thérapeutique.',
    descriptionAr: 'مراجعة الوصفات الطبية، التداخلات الدوائية والمتابعة العلاجية.',
    coefficient: 3,
    chapters: [
      {
        slug: 'analyse-ordonnance',
        titleFr: 'Méthodologie d’analyse pharmaceutique de l’ordonnance',
        titleAr: 'منهجية التحليل الصيدلاني للوصفة الطبية',
        summaryFr: 'Détection des contre-indications, posologies et redondances.',
        summaryAr: 'كشف موانع الاستعمال والجرعات والتكرار الدوائي.',
      },
    ],
  },
  // Year 6
  {
    code: 'Y6-DROIT-DEONTO',
    studyYear: 6,
    semester: 1,
    titleFr: 'Législation, déontologie et gestion officinale',
    titleAr: 'التشريع وأخلاقيات المهنة وتسيير الصيدلية',
    descriptionFr: 'Réglementation pharmaceutique algérienne, substances vénéneuses et exercice officinal.',
    descriptionAr: 'التشريع الصيدلاني الجزائري، المواد السامة والممارسة الصيدلانية.',
    coefficient: 2,
    chapters: [
      {
        slug: 'reglementation-substances',
        titleFr: 'Dispensation des psychotropes et stupéfiants',
        titleAr: 'صرف المؤثرات العقلية والمخدرات',
        summaryFr: 'Règles d’ordonnancier, durée de validité et traçabilité réglementaire.',
        summaryAr: 'قواعد السجل الصيدلاني ومدة الصلاحية والتتبع القانوني.',
      },
    ],
  },
  {
    code: 'Y6-STAGE-PREP',
    studyYear: 6,
    semester: 2,
    titleFr: 'Synthèse clinique et préparation à l’internat',
    titleAr: 'التركيب السريري والتحضير للإقامة',
    descriptionFr: 'Cas cliniques transversaux et révision intégrée des sciences pharmaceutiques.',
    descriptionAr: 'حالات سريرية شاملة ومراجعة متكاملة للعلوم الصيدلانية.',
    coefficient: 3,
    chapters: [
      {
        slug: 'cas-transversaux-internat',
        titleFr: 'Dossiers biologiques et thérapeutiques intégrés',
        titleAr: 'ملفات بيولوجية وعلاجية متكاملة',
        summaryFr: 'Synthèse biochimie, pharmacologie et toxicologie.',
        summaryAr: 'تركيب الكيمياء الحيوية وعلم الأدوية وعلم السموم.',
      },
    ],
  },
];

export async function seedDatabase(db: AppDatabase): Promise<{
  universitiesCount: number;
  modulesCount: number;
  chaptersCount: number;
}> {
  let universitiesAdded = 0;
  let modulesAdded = 0;
  let chaptersAdded = 0;

  for (const univ of ALGERIAN_PHARMACY_UNIVERSITIES) {
    const existing = await db
      .select({ id: universities.id })
      .from(universities)
      .where(eq(universities.code, univ.code))
      .get();

    if (!existing) {
      await db.insert(universities).values(univ).run();
      universitiesAdded += 1;
    }
  }

  for (const [modIndex, mod] of DEMO_CURRICULUM_MODULES.entries()) {
    const existingMod = await db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.code, mod.code))
      .get();

    let moduleId: string;
    if (!existingMod) {
      moduleId = `mod-${mod.code.toLowerCase()}`;
      await db
        .insert(modules)
        .values({
          id: moduleId,
          code: mod.code,
          officialName: '',
          officialCode: null,
          studyYear: mod.studyYear,
          semester: mod.semester,
          universityId: null,
          titleFr: mod.titleFr,
          titleAr: mod.titleAr,
          descriptionFr: mod.descriptionFr,
          descriptionAr: mod.descriptionAr,
          coefficient: mod.coefficient,
          documentedCoefficient: mod.coefficient,
          sortOrder: modIndex + 1,
          sourceReference: '',
          verificationStatus: 'draft',
          isDemoSeed: true,
          isActive: true,
        })
        .run();
      modulesAdded += 1;
    } else {
      moduleId = existingMod.id;
    }

    for (const [chapIndex, chap] of mod.chapters.entries()) {
      const existingChap = await db
        .select({ id: chapters.id })
        .from(chapters)
        .where(and(eq(chapters.moduleId, moduleId), eq(chapters.slug, chap.slug)))
        .get();

      if (!existingChap) {
        await db
          .insert(chapters)
          .values({
            id: `chap-${crypto.randomUUID().slice(0, 8)}-${chap.slug}`,
            moduleId,
            parentChapterId: null,
            slug: chap.slug,
            officialCode: null,
            titleFr: chap.titleFr,
            titleAr: chap.titleAr,
            summaryFr: chap.summaryFr,
            summaryAr: chap.summaryAr,
            sortOrder: chapIndex + 1,
            sourceReference: '',
            verificationStatus: 'draft',
            isDemoSeed: true,
            isActive: true,
          })
          .run();
        chaptersAdded += 1;
      }
    }
  }

  const defaultSettings: Array<{ key: string; value: unknown }> = [
    {
      key: 'platform.phase',
      value: AUTHORITATIVE_PLATFORM_PHASE_SETTING,
    },
    {
      key: 'ai.provider',
      value: { enabled: false, provider: 'disabled' },
    },
    {
      key: 'ingestion.defaults',
      value: { defaultLicenseStatus: 'unknown', autoPublish: false, minCrawlDelaySeconds: 5 },
    },
  ];

  for (const item of defaultSettings) {
    const serialized = JSON.stringify(item.value);
    const existingSetting = await db
      .select({ key: settings.key, valueJson: settings.valueJson })
      .from(settings)
      .where(eq(settings.key, item.key))
      .get();
    if (!existingSetting) {
      await db
        .insert(settings)
        .values({
          key: item.key,
          valueJson: serialized,
        })
        .run();
    } else if (item.key === 'platform.phase' && existingSetting.valueJson !== serialized) {
      await db
        .update(settings)
        .set({ valueJson: serialized })
        .where(eq(settings.key, 'platform.phase'))
        .run();
    }
  }

  return {
    universitiesCount: universitiesAdded,
    modulesCount: modulesAdded,
    chaptersCount: chaptersAdded,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    const conn = await createDatabase();
    try {
      await runMigrations(conn);
      const result = await seedDatabase(conn.db);
      console.log('Seed complete:', result);
    } finally {
      conn.close();
    }
  })().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
