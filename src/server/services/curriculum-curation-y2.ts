import type {
  CurriculumDiscoveryInventory,
  DiscoveredFileEvidence,
  DiscoveredModuleInventory,
  UncertainClassificationItem,
} from '../../lib/driveDiscoveryHelpers';
import type { SemesterStatus } from './curriculum-service';

export type CurationAction =
  | 'kept'
  | 'reassigned'
  | 'deduplicated'
  | 'normalized'
  | 'merged_with_supporting_fragments';

export interface CuratedSourceEvidenceEntry {
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  webViewLink: string | null;
  inspectionStatus: string;
  detectedSemester: 1 | 2 | null;
  role:
    | 'primary'
    | 'supporting_fragment'
    | 'reassigned_from_culture_generale'
    | 'stub_preserved'
    | 'duplicate_preserved'
    | 'composite_cross_linked';
}

export interface CuratedChapterDraft {
  slug: string;
  titleFr: string;
  titleAr: string;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: CuratedSourceEvidenceEntry[];
}

export interface CuratedDemoMappingProposal {
  demoModuleId: string;
  demoCode: string;
  demoTitleFr: string;
  status: 'proposed_replacement_pending_review';
  note: string;
}

export interface CuratedModuleDraft {
  normalizedKey: string;
  proposedCode: string;
  officialName: string;
  titleFr: string;
  titleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  sortOrder: number;
  aliases: string[];
  promos: string[];
  promoBreakdown: DiscoveredModuleInventory['promoBreakdown'];
  demoMapping: CuratedDemoMappingProposal | null;
  sourceFiles: Array<{
    driveFileId: string;
    name: string;
    pathText: string;
    promoLabel: string | null;
    category: string;
    inspectionStatus: string;
    detectedSemester: 1 | 2 | null;
    webViewLink: string | null;
  }>;
  evidenceSummary: string;
  chapters: CuratedChapterDraft[];
}

export interface CuratedReviewItemDraft {
  itemKind: 'excluded' | 'uncertain';
  decisionStatus: 'excluded_from_year' | 'pending_manual_review';
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  tentativeModuleName: string | null;
  inspectionStatus: string;
  webViewLink: string | null;
  reason: string;
  evidence: Record<string, unknown>;
}

export interface CuratedYear2StagingPlan {
  scanId: string;
  studyYear: number;
  title: string;
  sourceReference: string;
  sourceUrl: string | null;
  modules: CuratedModuleDraft[];
  reviewItems: CuratedReviewItemDraft[];
  summary: {
    scanId: string;
    studyYear: number;
    modulesCount: number;
    rawChaptersCount: number;
    curatedChaptersCount: number;
    excludedReviewItemsCount: number;
    uncertainReviewItemsCount: number;
    reassignedChaptersCount: number;
    supportingFragmentsMergedCount: number;
    deferredQuestionCandidatesCount: number;
    semesterCounts: Record<SemesterStatus, number>;
    demoModulesPreservedUnchanged: string[];
    moduleBreakdown: Array<{
      normalizedKey: string;
      proposedCode: string;
      titleFr: string;
      semesterStatus: SemesterStatus;
      rawChaptersCount: number;
      curatedChaptersCount: number;
      supportingFragmentsCount: number;
    }>;
  };
}

interface ChapterRuleSpec {
  slug: string;
  titleFr: string;
  curationAction: CurationAction;
  curationNote: string;
  sourceSlugs: Array<{
    moduleKey: string;
    slug: string;
    role?: 'primary' | 'supporting_fragment' | 'reassigned_from_culture_generale';
  }>;
}

interface ModuleRuleSpec {
  normalizedKey: string;
  proposedCode: string;
  officialName: string;
  titleFr: string;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  demoMapping: CuratedDemoMappingProposal | null;
  chapters: ChapterRuleSpec[];
}

export const EXCLUDED_YEAR3_IRC_FILE_ID = '1-gCbSBVSIUZPVeUaRzn2QUYv-oZCjJBt';

const EXCLUDED_RAW_CHAPTERS = [
  {
    moduleKey: 'physiopathologie',
    slug: 'irc',
    driveFileId: EXCLUDED_YEAR3_IRC_FILE_ID,
    reason:
      'Excluded from Year 2 curriculum: slide header explicitly states "COUR DESTINE AUX ETUDIANTS EN 3ANNEE PHARMACIE" (3rd Year Pharmacy). Source evidence preserved for audit.',
  },
] as const;

const MODULE_CURATION_RULES: ModuleRuleSpec[] = [
  {
    normalizedKey: 'anglais',
    proposedCode: 'Y2-ANGLAIS',
    officialName: 'Anglais',
    titleFr: 'Anglais',
    semesterStatus: 's1',
    semesterEvidenceNote:
      'Confirmed Semester 1 (S1): all semester-tagged Year 2 Drive course folders place Anglais exclusively in S1.',
    demoMapping: null,
    chapters: [
      {
        slug: 'an-introduction-to-pharmacologie-terminologie',
        titleFr: 'An Introduction to Pharmacology and Terminology',
        curationAction: 'normalized',
        curationNote: 'Normalized English spelling ("pharmacologie and terminologie" -> "Pharmacology and Terminology").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'an-introduction-to-pharmacologie-terminologie' }],
      },
      {
        slug: 'articles-a-an',
        titleFr: 'Articles (a, an, the)',
        curationAction: 'normalized',
        curationNote: 'Normalized title punctuation.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'articles-a-an' }],
      },
      {
        slug: 'pharmaceutical-terminologie',
        titleFr: 'Pharmaceutical Terminology',
        curationAction: 'normalized',
        curationNote: 'Normalized French/English hybrid spelling ("Terminologie" -> "Terminology").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'pharmaceutical-terminologie' }],
      },
      {
        slug: 'pharmacy-abreviations',
        titleFr: 'Pharmacy Abbreviations',
        curationAction: 'normalized',
        curationNote: 'Fixed English spelling ("Abreviations" -> "Abbreviations").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'pharmacy-abreviations' }],
      },
      {
        slug: 'simple-compound-complex-sentences',
        titleFr: 'Simple, Compound, and Complex Sentences',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'simple-compound-complex-sentences' }],
      },
      {
        slug: 'anglais-pharmaceutique',
        titleFr: 'Anglais pharmaceutique',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'anglais-pharmaceutique' }],
      },
      {
        slug: 'bases-terminologie-pharmaceutique-en-anglais',
        titleFr: 'Bases de la terminologie pharmaceutique en anglais',
        curationAction: 'normalized',
        curationNote: 'Normalized capitalization.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'bases-terminologie-pharmaceutique-en-anglais' }],
      },
      {
        slug: 'some-terminologies-used-in-medicine',
        titleFr: 'Some Terminologies Used in Medicine',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'some-terminologies-used-in-medicine' }],
      },
      {
        slug: '1-general-intro-eng-french',
        titleFr: 'Scientific Writing: General Introduction (EN/FR)',
        curationAction: 'normalized',
        curationNote: 'Normalized bilingual scientific writing unit title.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: '1-general-intro-eng-french' }],
      },
      {
        slug: '2-intr-eng-french',
        titleFr: 'Scientific Writing: Introduction Structure (EN/FR)',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated heading ("2. intr ENG-FRENCH").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: '2-intr-eng-french' }],
      },
      {
        slug: 'mat-eng-french',
        titleFr: 'Scientific Writing: Materials and Methods (EN/FR)',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated heading ("Mat ENG-FRENCH").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'mat-eng-french' }],
      },
      {
        slug: 'resu-eng-french',
        titleFr: 'Scientific Writing: Results (EN/FR)',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated heading ("Resu ENG-FRENCH").',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'resu-eng-french' }],
      },
      {
        slug: 'unit-4-discussion-conclusion-eng',
        titleFr: 'Scientific Writing: Discussion and Conclusion',
        curationAction: 'normalized',
        curationNote: 'Normalized uppercase heading.',
        sourceSlugs: [{ moduleKey: 'anglais', slug: 'unit-4-discussion-conclusion-eng' }],
      },
      {
        slug: 'scientists-study-children-who-feel-no-pain',
        titleFr: 'Reading: Scientists Study Children Who Feel No Pain',
        curationAction: 'reassigned',
        curationNote:
          'Reassigned from Culture générale (Heilung 2nd year pharmacy / Culture générale / Cours / Cours 2) to Anglais; fixed OCR split word "Ch ildren".',
        sourceSlugs: [
          {
            moduleKey: 'culture generale',
            slug: 'scientists-study-ch-ildren-who-feel-no-pain',
            role: 'reassigned_from_culture_generale',
          },
        ],
      },
      {
        slug: 'vitamins-issues-answers',
        titleFr: 'Reading: Vitamins: Issues and Answers',
        curationAction: 'reassigned',
        curationNote:
          'Reassigned English reading lesson from Culture générale (Heilung 2nd year pharmacy / Culture générale / Cours / Cours 3) to Anglais.',
        sourceSlugs: [
          {
            moduleKey: 'culture generale',
            slug: 'vitamins-issues-answers',
            role: 'reassigned_from_culture_generale',
          },
        ],
      },
      {
        slug: 'dangers-high-blood-pressure',
        titleFr: 'Reading: The Dangers of High Blood Pressure',
        curationAction: 'reassigned',
        curationNote:
          'Reassigned English reading lesson from Culture générale (Heilung 2nd year pharmacy / Culture générale / Cours / COURS 4) to Anglais.',
        sourceSlugs: [
          {
            moduleKey: 'culture generale',
            slug: 'dangers-high-blood-pressure',
            role: 'reassigned_from_culture_generale',
          },
        ],
      },
      {
        slug: 'nails',
        titleFr: 'Reading: Nails',
        curationAction: 'reassigned',
        curationNote:
          'Reassigned English reading lesson from Culture générale (Heilung 2nd year pharmacy / Culture générale / Cours / NAILS (1)) to Anglais.',
        sourceSlugs: [
          {
            moduleKey: 'culture generale',
            slug: 'nails',
            role: 'reassigned_from_culture_generale',
          },
        ],
      },
    ],
  },
  {
    normalizedKey: 'biochimie',
    proposedCode: 'Y2-BIOCHIMIE',
    officialName: 'Biochimie',
    titleFr: 'Biochimie',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos (e.g., OPIUM/Promo 2024 S1+S2). Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: {
      demoModuleId: 'mod-y2-bioch-meta',
      demoCode: 'Y2-BIOCH-META',
      demoTitleFr: 'Biochimie structurale et métabolique',
      status: 'proposed_replacement_pending_review',
      note: 'Demo seed module Y2-BIOCH-META preserved unchanged in live database; proposed mapping only.',
    },
    chapters: [
      {
        slug: 'glucides',
        titleFr: 'Structure et métabolisme des glucides',
        curationAction: 'normalized',
        curationNote: 'Removed "Chapitre I :" prefix and unified structural/metabolic carbohydrate sources.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'glucides' }],
      },
      {
        slug: 'neoglucogenese',
        titleFr: 'Néoglucogenèse',
        curationAction: 'normalized',
        curationNote: 'Normalized spelling ("Gluconéogenése" -> "Néoglucogenèse").',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'neoglucogenese' }],
      },
      {
        slug: 'lipides',
        titleFr: 'Structure des lipides',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'lipides' }],
      },
      {
        slug: '2-lipides-simples',
        titleFr: 'Les lipides simples (triglycérides)',
        curationAction: 'normalized',
        curationNote: 'Removed "Cours 2 :" numbering prefix.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: '2-lipides-simples' }],
      },
      {
        slug: '3-lipides-complexes-hetero-lipides',
        titleFr: 'Les lipides complexes (hétéro-lipides)',
        curationAction: 'normalized',
        curationNote: 'Removed "Cours 3 :" numbering prefix.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: '3-lipides-complexes-hetero-lipides' }],
      },
      {
        slug: 'sphingolipides',
        titleFr: 'Sphingolipides',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'sphingolipides' }],
      },
      {
        slug: 'metabolisme-des-lipides',
        titleFr: 'Métabolisme des lipides',
        curationAction: 'normalized',
        curationNote: 'Normalized uppercase casing ("METABOLISME DES LIPIDES").',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'metabolisme-des-lipides' }],
      },
      {
        slug: 'acides-gras-et-beta-oxydation',
        titleFr: 'Acides gras et bêta-oxydation',
        curationAction: 'normalized',
        curationNote: 'Normalized bilingual title ("Fatty acid metabolism" / beta-oxidation).',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'acides-gras-et-beta-oxydation' }],
      },
      {
        slug: 'cholesterol',
        titleFr: 'Métabolisme du cholestérol',
        curationAction: 'normalized',
        curationNote: 'Added accent and clarified topic title.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'cholesterol' }],
      },
      {
        slug: 'corps-cetoniques',
        titleFr: 'Métabolisme des corps cétoniques',
        curationAction: 'normalized',
        curationNote: 'Standardized French topic title from "METABOLISM OF KETONE BODIES".',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'corps-cetoniques' }],
      },
      {
        slug: 'acides-amines',
        titleFr: 'Acides aminés : structure et fonctions',
        curationAction: 'normalized',
        curationNote: 'Expanded raw filename label "Acideamine".',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'acides-amines' }],
      },
      {
        slug: 'proteines-et-metabolisme',
        titleFr: 'Structure et métabolisme des protéines',
        curationAction: 'normalized',
        curationNote: 'Fixed mixed spelling ("Métabolisme des proteins") and unified structure/metabolism files.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'proteines-et-metabolisme' }],
      },
      {
        slug: 'enzymologie',
        titleFr: 'Enzymologie',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'enzymologie' }],
      },
      {
        slug: 'bioenergetique',
        titleFr: 'Bioénergétique',
        curationAction: 'normalized',
        curationNote: 'Stripped numeric suffix from "Bioenergetique1" and added accent.',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'bioenergetique' }],
      },
      {
        slug: 'cycle-de-krebs',
        titleFr: 'Le cycle de Krebs',
        curationAction: 'normalized',
        curationNote: 'Normalized proper noun capitalization ("Cycle de krebs" -> "Le cycle de Krebs").',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'cycle-de-krebs' }],
      },
      {
        slug: 'chaine-respiratoire',
        titleFr: 'Chaîne respiratoire mitochondriale',
        curationAction: 'normalized',
        curationNote: 'Normalized casing from "CHAINE RESPIRATOIRE".',
        sourceSlugs: [{ moduleKey: 'biochimie', slug: 'chaine-respiratoire' }],
      },
    ],
  },
  {
    normalizedKey: 'biophysique',
    proposedCode: 'Y2-BIOPHYSIQUE',
    officialName: 'Biophysique',
    titleFr: 'Biophysique',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: null,
    chapters: [
      {
        slug: 'statique-des-fluides-et-surfaces',
        titleFr: 'Statique des fluides et phénomènes de surface',
        curationAction: 'deduplicated',
        curationNote:
          'Merged cross-Promo duplicates ("Statistiques des fluides et phénomène de surfaces" + "Rappels statiques des fluides") and fixed typo "Statistiques" -> "Statique".',
        sourceSlugs: [
          { moduleKey: 'biophysique', slug: 'statistiques-fluides-phenomene-surfaces' },
          { moduleKey: 'biophysique', slug: 'rappels-statiques-fluides' },
        ],
      },
      {
        slug: 'diffusion',
        titleFr: 'Phénomènes de diffusion',
        curationAction: 'normalized',
        curationNote: 'Standardized plural heading.',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'diffusion' }],
      },
      {
        slug: 'osmometrie',
        titleFr: "L'osmométrie",
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'osmometrie' }],
      },
      {
        slug: 'phenomenes-de-surface',
        titleFr: 'Phénomènes de surface',
        curationAction: 'deduplicated',
        curationNote:
          'Merged cross-Promo duplicates and continuation part ("Phénomène de surface", "Phénomènes de surface1 Ph", "Phenomenes surface suite").',
        sourceSlugs: [
          { moduleKey: 'biophysique', slug: 'phenomenes-de-surface' },
          { moduleKey: 'biophysique', slug: 'phenomenes-surface1' },
          { moduleKey: 'biophysique', slug: 'phenomenes-surface' },
        ],
      },
      {
        slug: 'viscosimetrie',
        titleFr: 'Viscosimétrie hydrodynamique biologique',
        curationAction: 'normalized',
        curationNote: 'Fixed French spelling ("Viscométrie" -> "Viscosimétrie").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'viscosimetrie' }],
      },
      {
        slug: 'macromolecules-et-colloides',
        titleFr: 'Les macromolécules et les colloïdes',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'macromolecules-et-colloides' }],
      },
      {
        slug: 'electrophorese',
        titleFr: 'Électrophorèse',
        curationAction: 'normalized',
        curationNote: 'Stripped "Suite " prefix and fixed accent casing ("Électrophorèse").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'electrophorese' }],
      },
      {
        slug: 'spectrophotometrie',
        titleFr: 'Spectrophotométrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Spectrophotometrie" -> "Spectrophotométrie").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'spectrophotometrie' }],
      },
      {
        slug: 'spectroscopie-moleculaire',
        titleFr: 'Spectroscopie moléculaire',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated title ("Spectro moléculaire").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'spectroscopie-moleculaire' }],
      },
      {
        slug: 'spectro-ir',
        titleFr: 'Spectroscopie infrarouge (IR)',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated title ("Spectro IR").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'spectro-ir' }],
      },
      {
        slug: 'fluorescence',
        titleFr: 'Fluorescence',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'fluorescence' }],
      },
      {
        slug: 'spectrometrie-atomique',
        titleFr: 'Spectrométrie atomique',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated title ("Spectro atomique").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'spectrometrie-atomique' }],
      },
      {
        slug: 'polarimetrie',
        titleFr: 'Polarimétrie',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'polarimetrie' }],
      },
      {
        slug: 'dosimetrie',
        titleFr: 'Dosimétrie (rayonnements X et gamma)',
        curationAction: 'normalized',
        curationNote: 'Added accent and clarified scope from source files ("3-Dosimétrie X et Gamma.pdf").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'dosimetrie' }],
      },
      {
        slug: 'radioelements',
        titleFr: 'Utilisation des radioéléments en pharmacie',
        curationAction: 'normalized',
        curationNote: 'Completed truncated chapter heading ("Utilisation des radioéléments en" -> "Utilisation des radioéléments en pharmacie").',
        sourceSlugs: [{ moduleKey: 'biophysique', slug: 'radioelements' }],
      },
    ],
  },
  {
    normalizedKey: 'botanique',
    proposedCode: 'Y2-BOTANIQUE',
    officialName: 'Botanique',
    titleFr: 'Botanique',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: null,
    chapters: [
      {
        slug: 'introduction-a-botanique-medicale',
        titleFr: 'Introduction à la botanique médicale',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'introduction-a-botanique-medicale' }],
      },
      {
        slug: 'generalites-champignons',
        titleFr: 'Généralités sur les champignons (Mycologie)',
        curationAction: 'normalized',
        curationNote: 'Fixed accent spelling ("Generalités champignons") and unified introductory mycology files.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'generalites-champignons' }],
      },
      {
        slug: 'champignons-inferieurs',
        titleFr: 'Champignons inférieurs',
        curationAction: 'normalized',
        curationNote: 'Added French accent ("inferieurs" -> "inférieurs").',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'champignons-inferieurs' }],
      },
      {
        slug: 'chytridiomycota',
        titleFr: 'Embranchement des Chytridiomycota',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'chytridiomycota' }],
      },
      {
        slug: 'mucoromycota',
        titleFr: 'Embranchement des Mucoromycota',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'mucoromycota' }],
      },
      {
        slug: 'ascomycetes',
        titleFr: 'Embranchement des Ascomycètes',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'ascomycetes' }],
      },
      {
        slug: 'basidiomycetes',
        titleFr: 'Embranchement des Basidiomycètes',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated heading "Basidio" to formal phylum name.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'basidiomycetes' }],
      },
      {
        slug: 'lichens',
        titleFr: 'Les lichens',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'lichens' }],
      },
      {
        slug: 'mycotoxines-et-mycotoxicoses',
        titleFr: 'Mycotoxines et mycotoxicoses',
        curationAction: 'normalized',
        curationNote: 'Normalized uppercase title ("MYCOTOXICOSE").',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'mycotoxines-et-mycotoxicoses' }],
      },
      {
        slug: 'mycetismes',
        titleFr: 'Mycétismes (intoxications par les macromycètes)',
        curationAction: 'deduplicated',
        curationNote: 'Merged cross-Promo duplicates ("MYCETISME" + "Les intoxications par les macromycetes").',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'mycetismes' },
          { moduleKey: 'botanique', slug: 'intoxications-par-macromycetes' },
        ],
      },
      {
        slug: 'gymnospermes',
        titleFr: 'Gymnospermes',
        curationAction: 'deduplicated',
        curationNote: 'Merged bilingual/cross-Promo variants ("GYMNOSPERMES" + "Gymnosperms(english)" + "Gymnospermes(français)").',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'gymnospermes' },
          { moduleKey: 'botanique', slug: 'gymnosperms-english' },
          { moduleKey: 'botanique', slug: 'gymnospermes-francais' },
        ],
      },
      {
        slug: 'introduction-systematique-angiospermes',
        titleFr: 'Introduction à la systématique et généralités des Angiospermes',
        curationAction: 'deduplicated',
        curationNote: 'Merged cross-Promo equivalents ("Généralités des Angiospermes" + "Introduction à la systématique des Angiospermes").',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'generalites-angiospermes' },
          { moduleKey: 'botanique', slug: 'introduction-a-systematique-angiospermes' },
        ],
      },
      {
        slug: 'classe-monocotyledones',
        titleFr: 'Classe des Monocotylédones et classification',
        curationAction: 'deduplicated',
        curationNote: 'Merged "Classe des Monocotylédones" with standalone "Classification" outline from Promo 2022.',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'classe-monocotyledones' },
          { moduleKey: 'botanique', slug: 'classification' },
        ],
      },
      {
        slug: 'monocotyledones-liliidees',
        titleFr: 'Sous-classe des Liliidées (et Aracées)',
        curationAction: 'normalized',
        curationNote: 'Clarified scope across source files (Liliidées & Aracées).',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'monocotyledones-liliidees' }],
      },
      {
        slug: 'commelinidees',
        titleFr: 'Sous-classe des Commélinidées',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'commelinidees' }],
      },
      {
        slug: 'classe-eudicots',
        titleFr: 'Classe des Eudicotylédones (Eudicots)',
        curationAction: 'deduplicated',
        curationNote: 'Merged truncated "Classe des Eudicots ou" with "Classe des Eudicots".',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'classe-eudicots-ou' },
          { moduleKey: 'botanique', slug: 'classe-eudicots' },
        ],
      },
      {
        slug: 'dicotyledones-archaiques',
        titleFr: 'Dicotylédones archaïques',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated title ("Dico-archaiques").',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'dicotyledones-archaiques' }],
      },
      {
        slug: 'rosidees',
        titleFr: 'Sous-classe des Rosidées',
        curationAction: 'normalized',
        curationNote: 'Standardized French taxonomic title ("La sous classe des Rosidae" -> "Sous-classe des Rosidées").',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'rosidees' }],
      },
      {
        slug: 'fabidees',
        titleFr: 'Clade des Fabidées',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'fabidees' }],
      },
      {
        slug: 'malvidees',
        titleFr: 'Clade des Malvidées',
        curationAction: 'normalized',
        curationNote: 'Standardized taxonomic chapter title.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'malvidees' }],
      },
      {
        slug: 'asteridees',
        titleFr: 'Sous-classe des Astéridées',
        curationAction: 'normalized',
        curationNote: 'Standardized French spelling ("Astéridae" -> "Sous-classe des Astéridées").',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'asteridees' }],
      },
      {
        slug: '1-apiacees',
        titleFr: 'Famille des Apiacées',
        curationAction: 'normalized',
        curationNote: 'Removed numbering prefix from "1-Cours des Apiacées".',
        sourceSlugs: [{ moduleKey: 'botanique', slug: '1-apiacees' }],
      },
      {
        slug: '2-asteracees',
        titleFr: 'Famille des Astéracées',
        curationAction: 'normalized',
        curationNote: 'Removed numbering prefix from "2-Cours des Astéracées".',
        sourceSlugs: [{ moduleKey: 'botanique', slug: '2-asteracees' }],
      },
      {
        slug: 'plantes-toxiques',
        titleFr: 'Plantes toxiques',
        curationAction: 'normalized',
        curationNote: 'Normalized capitalization.',
        sourceSlugs: [{ moduleKey: 'botanique', slug: 'plantes-toxiques' }],
      },
      {
        slug: 'ogm',
        titleFr: 'Organismes génétiquement modifiés (OGM)',
        curationAction: 'deduplicated',
        curationNote: 'Merged punctualized duplicate ("O.G.M" + "OGM").',
        sourceSlugs: [
          { moduleKey: 'botanique', slug: 'o-g-m' },
          { moduleKey: 'botanique', slug: 'ogm' },
        ],
      },
    ],
  },
  {
    normalizedKey: 'chimie analytique',
    proposedCode: 'Y2-CHIMIE-ANALYTIQUE',
    officialName: 'Chimie analytique',
    titleFr: 'Chimie analytique',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: {
      demoModuleId: 'mod-y2-chim-ana',
      demoCode: 'Y2-CHIM-ANA',
      demoTitleFr: 'Chimie analytique',
      status: 'proposed_replacement_pending_review',
      note: 'Demo seed module Y2-CHIM-ANA preserved unchanged in live database; proposed mapping only.',
    },
    chapters: [
      {
        slug: 'theories-acide-base',
        titleFr: 'Théories acides-bases et neutralisation',
        curationAction: 'normalized',
        curationNote: 'Normalized bilingual acid-base theory chapter title.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'theories-acide-base' }],
      },
      {
        slug: 'equilibres-acidobasiques',
        titleFr: 'Équilibres acidobasiques',
        curationAction: 'normalized',
        curationNote: 'Removed "etudiant" tag and normalized uppercase heading.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'equilibres-acidobasiques-etudiant' }],
      },
      {
        slug: 'expressions-du-ph',
        titleFr: 'Expressions du pH',
        curationAction: 'deduplicated',
        curationNote: 'Merged singular/plural cross-Promo variants ("Expression de pH" + "Les expressions du ph").',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'expression' },
          { moduleKey: 'chimie analytique', slug: 'expressions' },
        ],
      },
      {
        slug: 'ph-meme-nature',
        titleFr: 'pH des solutions de même nature',
        curationAction: 'normalized',
        curationNote: 'Fixed casing and accents.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'ph-meme-nature' }],
      },
      {
        slug: 'ph-nature-differente',
        titleFr: 'pH des solutions de nature différente',
        curationAction: 'normalized',
        curationNote: 'Fixed casing and accents.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'ph-nature-differente' }],
      },
      {
        slug: 'tampons',
        titleFr: 'Solutions tampons',
        curationAction: 'normalized',
        curationNote: 'Clarified chapter title from "Tampons".',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'tampons' }],
      },
      {
        slug: 'neutralisation-acide-base',
        titleFr: 'Neutralisation acido-basique et courbes de titration',
        curationAction: 'normalized',
        curationNote: 'Normalized punctuation and phrasing.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'neutralisation-acide-base' }],
      },
      {
        slug: 'indicateurs-colores',
        titleFr: 'Les indicateurs colorés',
        curationAction: 'normalized',
        curationNote: 'Removed hyphenated artifact ("Indicateurs-Colorés").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'indicateurs-colores' }],
      },
      {
        slug: 'protometrie-milieu-non-aqueux',
        titleFr: 'Protométrie en milieu non aqueux',
        curationAction: 'normalized',
        curationNote: 'Restored preposition ("Protométrie milieu non aqueux").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'protometrie-milieu-non-aqueux' }],
      },
      {
        slug: 'complexometrie',
        titleFr: 'Complexométrie : théorie et applications analytiques',
        curationAction: 'deduplicated',
        curationNote:
          'Merged cross-Promo complexometry parts ("Complexométrie" + "Etude théorique des complexes" + "APPLICATIONS ANALYTIQUE DES RÉACTIONS DE LA COMPLEXATION").',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'complexometrie' },
          { moduleKey: 'chimie analytique', slug: 'etude-theorique-complexes' },
          { moduleKey: 'chimie analytique', slug: 'applications-analytique-reactions-complexation' },
        ],
      },
      {
        slug: 'precipitation',
        titleFr: 'Réactions de précipitation',
        curationAction: 'deduplicated',
        curationNote: 'Merged "Précipitation" and "Précipitation annèe" while removing year/typo suffix.',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'precipitation' },
          { moduleKey: 'chimie analytique', slug: 'precipitation-annee' },
        ],
      },
      {
        slug: 'precipitation-solubilite',
        titleFr: 'Précipitation et solubilité',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Precipitation" -> "Précipitation").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'precipitation-solubilite' }],
      },
      {
        slug: 'oxydoreduction',
        titleFr: "Réactions d'oxydoréduction",
        curationAction: 'deduplicated',
        curationNote:
          'Merged cross-Promo duplicates ("Oxydo réduction" + "Oxydoreduction" + "Généralités sur les réactions d\'oxydoréduction").',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'generalites-sur-reactions-oxydoreduction' },
          { moduleKey: 'chimie analytique', slug: 'oxydo-reduction' },
          { moduleKey: 'chimie analytique', slug: 'oxydoreduction' },
        ],
      },
      {
        slug: 'manganimetrie',
        titleFr: 'Manganimétrie',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'manganimetrie' }],
      },
      {
        slug: 'cerimetrie',
        titleFr: 'Cérimétrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Cerimetrie" -> "Cérimétrie").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'cerimetrie' }],
      },
      {
        slug: 'chromimetrie',
        titleFr: 'Chromimétrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Chromimetrie" -> "Chromimétrie").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'chromimetrie' }],
      },
      {
        slug: 'mangani-ceri-chromi-synthese',
        titleFr: 'Synthèse : manganimétrie, cérimétrie et chromimétrie',
        curationAction: 'normalized',
        curationNote: 'Removed instructor tag ("labouiz") and expanded abbreviated heading ("Mangani ceri chromi").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'mangani-ceri-chromi-labouiz' }],
      },
      {
        slug: 'chlorometrie',
        titleFr: 'Chlorométrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Chlorometrie" -> "Chlorométrie").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'chlorometrie' }],
      },
      {
        slug: 'bromometrie',
        titleFr: 'Bromométrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Bromometrie" -> "Bromométrie").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'bromometrie' }],
      },
      {
        slug: 'iodometrie',
        titleFr: 'Iodométrie',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Iodometrie" -> "Iodométrie").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'iodometrie' }],
      },
      {
        slug: 'halogenometrie',
        titleFr: 'Halogénométrie',
        curationAction: 'deduplicated',
        curationNote: 'Merged "Halogènométrie" and "HALOGENOMETRIE labouiz", stripping instructor tag and fixing accent.',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'halogenometrie' },
          { moduleKey: 'chimie analytique', slug: 'halogenometrie-labouiz' },
        ],
      },
      {
        slug: 'extraction-liquide-liquide',
        titleFr: 'Extraction liquide-liquide',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'extraction-liquide-liquide' }],
      },
      {
        slug: 'applications-extraction-liquide-liquide',
        titleFr: "Applications de l'extraction liquide-liquide",
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'applications-extraction-liquide-liquide' }],
      },
      {
        slug: 'etude-quantitative-extraction-par-un-solvant-non',
        titleFr: "Étude quantitative de l'extraction par un solvant non miscible",
        curationAction: 'normalized',
        curationNote: 'Added French accent on "Étude".',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'etude-quantitative-extraction-par-un-solvant-non' },
        ],
      },
      {
        slug: 'analyse-immediate',
        titleFr: 'Analyse immédiate',
        curationAction: 'deduplicated',
        curationNote: 'Merged spelling duplicate ("Analyse imediate" + "Analyse immédiate").',
        sourceSlugs: [
          { moduleKey: 'chimie analytique', slug: 'analyse-immediate' },
          { moduleKey: 'chimie analytique', slug: 'analyse-imediate' },
        ],
      },
      {
        slug: 'methodes-electrochimiques',
        titleFr: 'Les méthodes électrochimiques',
        curationAction: 'normalized',
        curationNote: 'Removed trailing stray letter ("Les méthodes électrochimiques L").',
        sourceSlugs: [{ moduleKey: 'chimie analytique', slug: 'methodes-electrochimiques' }],
      },
    ],
  },
  {
    normalizedKey: 'chimie minerale',
    proposedCode: 'Y2-CHIMIE-MINERALE',
    officialName: 'Chimie minérale',
    titleFr: 'Chimie minérale',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: null,
    chapters: [
      {
        slug: 'introduction-classification-periodique',
        titleFr: 'Introduction à la chimie minérale et classification périodique',
        curationAction: 'deduplicated',
        curationNote:
          'Consolidated 4 cross-Promo & bilingual variants and fixed typo "Introdution" + truncated "classification des".',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'introdution-a-chimie-minerale-classification-per' },
          { moduleKey: 'chimie minerale', slug: 'classification-periodique' },
          { moduleKey: 'chimie minerale', slug: 'chapitre-1-introduction-a-chimie-minerale-pharma' },
          { moduleKey: 'chimie minerale', slug: 'introduction-to-inorganic-chemistry-periodic-cla' },
        ],
      },
      {
        slug: 'hydrogene',
        titleFr: 'Hydrogène',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'hydrogene' }],
      },
      {
        slug: 'metaux-alcalins',
        titleFr: 'Groupe I (1) : Les métaux alcalins',
        curationAction: 'normalized',
        curationNote: 'Standardized periodic group numbering alongside title.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'metaux-alcalins' }],
      },
      {
        slug: 'metaux-alcalinoterreux',
        titleFr: 'Groupe II (2) : Les métaux alcalinoterreux',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 4 cross-Promo variants of Group II alkaline earth metals.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'metaux-alcalinoterreux' },
          { moduleKey: 'chimie minerale', slug: 'group-2-alcalinoterreux' },
          { moduleKey: 'chimie minerale', slug: 'alcalino-terreux-part-i' },
          { moduleKey: 'chimie minerale', slug: 'alcalino-terreux' },
        ],
      },
      {
        slug: 'elements-groupe-13-terreux',
        titleFr: 'Groupe III (13) : Éléments du groupe 13 (Les terreux)',
        curationAction: 'deduplicated',
        curationNote:
          'Consolidated 6 cross-Promo Group III / Group 13 variants and removed "Destiné aux étudiants de 2ème année" boilerplate.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'etude-elements-groupe-iii-tableau-periodique-des' },
          { moduleKey: 'chimie minerale', slug: 'etude-elements-groupe-iii-tableau-periodique' },
          { moduleKey: 'chimie minerale', slug: 'groupe-iii-2' },
          { moduleKey: 'chimie minerale', slug: 'groupe-3-terreux' },
          { moduleKey: 'chimie minerale', slug: 'elements-groupe' },
          { moduleKey: 'chimie minerale', slug: 'groupe-13-part-i' },
        ],
      },
      {
        slug: 'elements-groupe-14-cristallogenes',
        titleFr: 'Groupe IV (14) : Éléments du groupe 14 (Cristallogènes)',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 3 cross-Promo Group IV / Group 14 variants.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'etude-elements-groupe-iv' },
          { moduleKey: 'chimie minerale', slug: 'elements-groupe-iv' },
          { moduleKey: 'chimie minerale', slug: 'chapitre-7-elements-groupe-iv' },
        ],
      },
      {
        slug: 'elements-groupe-15-pnictogenes',
        titleFr: 'Groupe V (15) : Éléments du groupe 15 (Pnictogènes)',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 3 cross-Promo Group V / Group 15 variants.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'groupe-5-v' },
          { moduleKey: 'chimie minerale', slug: 'elements-groupe-v' },
          { moduleKey: 'chimie minerale', slug: 'chapitre-8-element-groupe-va' },
        ],
      },
      {
        slug: 'elements-groupe-16-chalcogenes',
        titleFr: 'Groupe VI (16) : Éléments du groupe 16 (Chalcogènes)',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 3 cross-Promo Group VI / Group 16 variants.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'groupe-6-vi' },
          { moduleKey: 'chimie minerale', slug: 'elements-groupe-vi-1' },
          { moduleKey: 'chimie minerale', slug: 'chapitre-9-elements-groupe-via' },
        ],
      },
      {
        slug: 'elements-groupe-17-halogenes',
        titleFr: 'Groupe VII (17) : Éléments du groupe 17 (Les halogènes)',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 3 cross-Promo Group VII / Group 17 variants.',
        sourceSlugs: [
          { moduleKey: 'chimie minerale', slug: 'groupe-7-halogenes' },
          { moduleKey: 'chimie minerale', slug: 'halogenes' },
          { moduleKey: 'chimie minerale', slug: 'chapitre-10-element-groupe-viia' },
        ],
      },
      {
        slug: 'elements-groupe-18-gaz-rares',
        titleFr: 'Groupe VIII (18) : Éléments du groupe 18 (Gaz rares)',
        curationAction: 'normalized',
        curationNote: 'Removed "Chapitre 11." prefix and standardized periodic group title.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'chapitre-11-elements-groupe-viiia' }],
      },
      {
        slug: 'metaux-transition',
        titleFr: 'Métaux de transition',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'metaux-transition' }],
      },
      {
        slug: 'carbonate-bicarbonate',
        titleFr: 'Carbonate et bicarbonate',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'carbonate-bicarbonate' }],
      },
      {
        slug: 'oligoelements',
        titleFr: 'Oligoéléments',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'oligoelements' }],
      },
      {
        slug: 'dispositifs-medicaux',
        titleFr: 'Dispositifs médicaux en chimie minérale',
        curationAction: 'normalized',
        curationNote: 'Removed instructor name ("Hadjer") while preserving exact Drive filename provenance.',
        sourceSlugs: [{ moduleKey: 'chimie minerale', slug: 'dispositifs-medicaux-hadjer' }],
      },
    ],
  },
  {
    normalizedKey: 'culture generale',
    proposedCode: 'Y2-CULTURE-GENERALE',
    officialName: 'Culture générale',
    titleFr: 'Culture générale',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders span both S1 and S2 across Promos. Four misfiled English reading lessons were reassigned to Anglais.',
    demoMapping: null,
    chapters: [
      {
        slug: 'histoire-medecine',
        titleFr: 'Histoire de la médecine',
        curationAction: 'normalized',
        curationNote: 'Restored article ("Histoire médecine" -> "Histoire de la médecine").',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'histoire-medecine' }],
      },
      {
        slug: 'histoire-hopitaux',
        titleFr: 'Histoire des hôpitaux',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'histoire-hopitaux' }],
      },
      {
        slug: 'sante-culture',
        titleFr: 'Santé et culture',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Sante et culture" -> "Santé et culture").',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'sante-culture' }],
      },
      {
        slug: 'sante-publique-sante-individuelle',
        titleFr: 'Santé publique et santé individuelle',
        curationAction: 'normalized',
        curationNote: 'Normalized French title capitalization.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'sante-publique-sante-individuelle' }],
      },
      {
        slug: 'promouvoir-sante',
        titleFr: 'Promouvoir la santé',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'promouvoir-sante' }],
      },
      {
        slug: 'epidemies-algerie',
        titleFr: 'Épidémies en Algérie',
        curationAction: 'normalized',
        curationNote: 'Fixed accent and preposition ("Epidèmies Algérie" -> "Épidémies en Algérie").',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'epidemies-algerie' }],
      },
      {
        slug: 'economie-sante',
        titleFr: 'Économie de la santé',
        curationAction: 'normalized',
        curationNote: 'Fixed accents ("Economie de sante" -> "Économie de la santé").',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'economie-sante' }],
      },
      {
        slug: 'depenses-sante',
        titleFr: 'Dépenses de la santé',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'depenses-sante' }],
      },
      {
        slug: 'consommation-medicale',
        titleFr: 'Consommation médicale',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'consommation-medicale' }],
      },
      {
        slug: 'securite-sociale-algerie',
        titleFr: 'Sécurité sociale en Algérie',
        curationAction: 'normalized',
        curationNote: 'Restored preposition ("Sécurité sociale Algérie" -> "Sécurité sociale en Algérie").',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'securite-sociale-algerie' }],
      },
      {
        slug: 'politique-publique-medicament-algerie',
        titleFr: 'La politique publique du médicament en Algérie',
        curationAction: 'normalized',
        curationNote: 'Normalized uppercase heading and accents.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'politique-publique-medicament-algerie' }],
      },
      {
        slug: 'industrie-medicament-algerie',
        titleFr: "L'industrie du médicament en Algérie : état des lieux et contraintes",
        curationAction: 'normalized',
        curationNote: 'Removed filename hyphens and restored proper French spacing.',
        sourceSlugs: [
          { moduleKey: 'culture generale', slug: 'industrie-medicament-algerie-etat-lieux-contrain' },
        ],
      },
      {
        slug: 'pharmacien-officine-communication',
        titleFr: "Le pharmacien d'officine : communication",
        curationAction: 'normalized',
        curationNote: 'Removed filename hyphens and restored apostrophe.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'pharmacien-dofficine-communication' }],
      },
      {
        slug: 'artemisia',
        titleFr: 'Artemisia',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'culture generale', slug: 'artemisia' }],
      },
    ],
  },
  {
    normalizedKey: 'genetique',
    proposedCode: 'Y2-GENETIQUE',
    officialName: 'Génétique',
    titleFr: 'Génétique',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Official annual vs semester-specific curriculum status requires faculty confirmation.',
    demoMapping: null,
    chapters: [
      {
        slug: 'structure-acides-nucleiques',
        titleFr: 'Structure et rôles des acides nucléiques (ADN/ARN)',
        curationAction: 'merged_with_supporting_fragments',
        curationNote:
          'Merged cross-Promo duplicates and attached supporting date fragment "suite du cours génétique du 4 02 2024.docx" (`4-mars-2024`).',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'structure-acides-nucleiques' },
          { moduleKey: 'genetique', slug: 'genetique-moleculaire-structures-roles-adn-er-ar' },
          { moduleKey: 'genetique', slug: 'acides-nucleiques' },
          { moduleKey: 'genetique', slug: '4-mars-2024', role: 'supporting_fragment' },
        ],
      },
      {
        slug: 'chromatine-chromosomes',
        titleFr: 'Chromatine et chromosomes',
        curationAction: 'normalized',
        curationNote: 'Normalized French casing.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'chromatine-chromosomes' }],
      },
      {
        slug: 'replication-adn',
        titleFr: 'Réplication de l’ADN',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'replication-adn' }],
      },
      {
        slug: 'transcription',
        titleFr: 'La transcription',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'transcription' }],
      },
      {
        slug: 'etude-arnm-chez-procaryotes-eucaryotes',
        titleFr: 'Étude des ARNm chez les procaryotes et les eucaryotes',
        curationAction: 'normalized',
        curationNote: 'Normalized casing ("Des ARNm" -> "des ARNm") and added accent on "Étude".',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'etude-arnm-chez-procaryotes-eucaryotes' }],
      },
      {
        slug: 'traduction',
        titleFr: 'La traduction',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'traduction' }],
      },
      {
        slug: 'regulation-expression-un-gene',
        titleFr: "Régulation de l'expression d'un gène",
        curationAction: 'deduplicated',
        curationNote: 'Merged duplicate with ".pptx · version 1-1" artifact.',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'regulation-expression-un-gene' },
          { moduleKey: 'genetique', slug: 'regulation-expression-version-1-1' },
        ],
      },
      {
        slug: 'mutation-mutagenese',
        titleFr: 'Mutations et mutagenèse',
        curationAction: 'merged_with_supporting_fragments',
        curationNote:
          'Merged cross-Promo variants ("Mutation Mutagenese" + "MUTAGENESE-1") and attached supporting summary fragment "Suite Mutation (À RETENIR).pdf".',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'mutation-mutagenese' },
          { moduleKey: 'genetique', slug: 'mutagenese-1' },
          { moduleKey: 'genetique', slug: 'mutation-a-retenir', role: 'supporting_fragment' },
        ],
      },
      {
        slug: 'reparation-par-excision-resynthese',
        titleFr: "Réparation de l'ADN par excision-resynthèse",
        curationAction: 'deduplicated',
        curationNote: 'Fixed OCR typo ("Préparation" -> "Réparation") and merged with "Réparation par Excision-1".',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'preparation-par-excision-resynthese-1' },
          { moduleKey: 'genetique', slug: 'reparation-par-excision-1' },
        ],
      },
      {
        slug: 'genetique-moleculaire',
        titleFr: 'Génétique moléculaire',
        curationAction: 'normalized',
        curationNote: 'Normalized French title casing.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'genetique-moleculaire' }],
      },
      {
        slug: 'cycle-cellulaire-mitose-meiose',
        titleFr: 'Cycle cellulaire, mitose et méiose',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 4 cross-Promo variants and stripped trailing month label "NOVEMBRE".',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'genetique-cycle-cellulaire-mitose-meiose-novembr' },
          { moduleKey: 'genetique', slug: 'mitose-meiose' },
          { moduleKey: 'genetique', slug: 'caracteristiques-mitose-meiose' },
          { moduleKey: 'genetique', slug: 'introduction-a-genetique-mitose-meiose' },
        ],
      },
      {
        slug: 'genetique-formelle-mendelienne',
        titleFr: 'Génétique formelle et mendélienne',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 4 cross-Promo & bilingual Mendel/formal genetics variants.',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: '2-genetique-formelle' },
          { moduleKey: 'genetique', slug: 'genetique-mendel' },
          { moduleKey: 'genetique', slug: 'notion-genetique-formelle' },
          { moduleKey: 'genetique', slug: 'genetique-mendelienne' },
        ],
      },
      {
        slug: 'exceptions-lois-mendel',
        titleFr: 'Exceptions aux lois de Mendel',
        curationAction: 'normalized',
        curationNote: 'Fixed spelling ("3-exeption des lois de Mendel" -> "Exceptions aux lois de Mendel").',
        sourceSlugs: [{ moduleKey: 'genetique', slug: '3-exeption-lois-mendel' }],
      },
      {
        slug: 'recombinaisons-genetiques-et-linkage',
        titleFr: 'Recombinaisons génétiques et linkage',
        curationAction: 'merged_with_supporting_fragments',
        curationNote:
          'Merged cross-Promo recombination courses and attached supporting fragments "2-4-1résumé de linkage pdf" and "2-4-2exos du cour .pdf".',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'recombinaisons-inter-intrachromosomique' },
          { moduleKey: 'genetique', slug: 'recombinaisons-genetiques' },
          { moduleKey: 'genetique', slug: '4-1resume-linkage', role: 'supporting_fragment' },
          { moduleKey: 'genetique', slug: '4-2exos', role: 'supporting_fragment' },
        ],
      },
      {
        slug: 'genetique-liee-au-sexe',
        titleFr: 'Génétique liée au sexe',
        curationAction: 'normalized',
        curationNote: 'Added accent ("Genetique" -> "Génétique").',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'genetique-liee-au-sexe' }],
      },
      {
        slug: 'genetique-humaine',
        titleFr: 'La génétique humaine',
        curationAction: 'deduplicated',
        curationNote: 'Merged Part 1 and Part 2 ("La génétique humaine" + "La génétique humaine-2").',
        sourceSlugs: [
          { moduleKey: 'genetique', slug: 'genetique-humaine' },
          { moduleKey: 'genetique', slug: 'genetique-humaine-2' },
        ],
      },
      {
        slug: 'cytogenetique',
        titleFr: 'Cytogénétique',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'cytogenetique' }],
      },
      {
        slug: 'anomalies-chromosomiques',
        titleFr: 'Les anomalies chromosomiques',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'genetique', slug: 'anomalies-chromosomiques' }],
      },
    ],
  },
  {
    normalizedKey: 'physiopathologie',
    proposedCode: 'Y2-PHYSIOPATHOLOGIE',
    officialName: 'Physiopathologie',
    titleFr: 'Physiopathologie',
    semesterStatus: 'unconfirmed',
    semesterEvidenceNote:
      'Unconfirmed semester: Drive folders contain S1 and S2 files across Promos. Note: 7-irc.pptx (Year 3 course) excluded from Year 2 chapters.',
    demoMapping: null,
    chapters: [
      {
        slug: 'inflammation',
        titleFr: 'Inflammation',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'inflammation' }],
      },
      {
        slug: 'douleur',
        titleFr: 'Douleur',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'douleur' }],
      },
      {
        slug: 'infection-sepsis',
        titleFr: 'Infection et sepsis',
        curationAction: 'normalized',
        curationNote: 'Normalized uppercase heading.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'infection-sepsis' }],
      },
      {
        slug: 'asthme-et-allergie',
        titleFr: "Physiopathologie de l'asthme et de l'allergie",
        curationAction: 'deduplicated',
        curationNote: 'Merged "L\'asthme" (including allergy EN slides) and "Physiopathologie de l\'allergie".',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'asthme-et-allergie' },
          { moduleKey: 'physiopathologie', slug: 'physiopathologie-allergie' },
        ],
      },
      {
        slug: 'oedeme-allergie',
        titleFr: 'Œdèmes et allergie',
        curationAction: 'normalized',
        curationNote: 'Normalized French ligature and accents.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'oedeme-allergie' }],
      },
      {
        slug: 'physiopathologie-des-oedemes',
        titleFr: 'Physiopathologie des œdèmes',
        curationAction: 'normalized',
        curationNote: 'Removed promo & instructor tags ("Physiopath2an pharm-oedemes mosbah").',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'physiopath2an-pharm-oedemes-mosbah' }],
      },
      {
        slug: 'troubles-hydrosodique',
        titleFr: 'Troubles hydrosodés',
        curationAction: 'normalized',
        curationNote: 'Normalized terminology ("Troubles hydrosodique" -> "Troubles hydrosodés").',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'troubles-hydrosodique' }],
      },
      {
        slug: 'dysnatremies',
        titleFr: 'Dysnatrémies',
        curationAction: 'deduplicated',
        curationNote: 'Merged bilingual FR/EN variants ("Dysnatremies" + "Dysnatremias").',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'dysnatremies' },
          { moduleKey: 'physiopathologie', slug: 'dysnatremias' },
        ],
      },
      {
        slug: 'dyskaliemies',
        titleFr: 'Dyskaliémies',
        curationAction: 'deduplicated',
        curationNote: 'Merged bilingual FR/EN variants ("Dyskaliemies" + "Dyskalaemia").',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'dyskaliemies' },
          { moduleKey: 'physiopathologie', slug: 'dyskalaemia' },
        ],
      },
      {
        slug: 'desequilibres-acido-basiques',
        titleFr: 'Physiopathologie des déséquilibres acido-basiques',
        curationAction: 'normalized',
        curationNote: 'Added hyphen ("acido basiques" -> "acido-basiques").',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'desequilibres-acido-basiques' }],
      },
      {
        slug: 'troubles-thermoregulation',
        titleFr: 'Troubles de la thermorégulation (hypothermie et hyperthermie)',
        curationAction: 'deduplicated',
        curationNote: 'Merged "Les troubles de la thermo régulation - pharma" and "Hypothermie-Hyperthermie cours".',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'troubles-thermo-regulation-pharma' },
          { moduleKey: 'physiopathologie', slug: 'hypothermie-hyperthermie' },
        ],
      },
      {
        slug: 'etats-de-choc',
        titleFr: 'États de choc',
        curationAction: 'deduplicated',
        curationNote: 'Consolidated 3 cross-Promo shock variants and stripped promo/program tags ("PHARM 22").',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'etats-choc-pharmacie' },
          { moduleKey: 'physiopathologie', slug: 'etats-choc-ppath-pharm-22' },
          { moduleKey: 'physiopathologie', slug: 'etat-choc' },
        ],
      },
      {
        slug: 'crises-hypertensives',
        titleFr: 'Crises hypertensives',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'crises-hypertensives' }],
      },
      {
        slug: 'insuffisance-cardiaque',
        titleFr: "Physiopathologie de l'insuffisance cardiaque",
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'insuffisance-cardiaque' }],
      },
      {
        slug: 'physiopathologie-circulation-coronaire',
        titleFr: 'Physiopathologie de la circulation coronaire',
        curationAction: 'kept',
        curationNote: 'Kept distinct from Insuffisance coronaire as recorded in Promo 2022 curriculum.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'physiopathologie-circulation-coronaire' }],
      },
      {
        slug: 'insuffisance-coronaire',
        titleFr: 'Insuffisance coronaire',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'insuffisance-coronaire' }],
      },
      {
        slug: 'oedeme-aigu-pulmonaire',
        titleFr: 'Œdème aigu pulmonaire (OAP)',
        curationAction: 'normalized',
        curationNote: 'Normalized heading from "OAP physiopath pharmacie".',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'oedeme-aigu-pulmonaire' }],
      },
      {
        slug: 'insuffisance-respiratoire-aigue',
        titleFr: 'Insuffisance respiratoire aiguë',
        curationAction: 'deduplicated',
        curationNote: 'Merged spelling duplicate ("Physiopatholgie de l\'insuffisance respiratoire aigue" + "L\'insuffisance respiratoire aiguë").',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'physiopatholgie-insuffisance-respiratoire-aigue' },
          { moduleKey: 'physiopathologie', slug: 'insuffisance-respiratoire-aigue' },
        ],
      },
      {
        slug: 'insuffisance-renale-aigue',
        titleFr: 'Insuffisance rénale aiguë',
        curationAction: 'normalized',
        curationNote: 'Added French accents.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'insuffisance-renale-aigue' }],
      },
      {
        slug: 'insuffisance-hepatocellulaire',
        titleFr: 'Insuffisance hépatocellulaire',
        curationAction: 'deduplicated',
        curationNote: 'Merged "L insuffisance hepatique MIADI" (instructor tag removed) and "Insuffisance hépatocellulaire".',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'insuffisance-hepatique' },
          { moduleKey: 'physiopathologie', slug: 'insuffisance-hepatocellulaire' },
        ],
      },
      {
        slug: 'affections-digestives',
        titleFr: 'Affections digestives',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'affections-digestives' }],
      },
      {
        slug: 'endocrinopathies',
        titleFr: 'Endocrinopathies',
        curationAction: 'normalized',
        curationNote: 'Fixed spelling ("Endocrinophaties" -> "Endocrinopathies").',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'endocrinophaties' }],
      },
      {
        slug: 'maladies-metaboliques',
        titleFr: 'Les maladies métaboliques',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'maladies-metaboliques' }],
      },
      {
        slug: 'acidocetose-diabetique',
        titleFr: 'Acidocétose diabétique',
        curationAction: 'deduplicated',
        curationNote: 'Merged "PHYSIOPATH ACIDOCETOSE DIABETIQUE" and "L\'acidocétose diabétique".',
        sourceSlugs: [
          { moduleKey: 'physiopathologie', slug: 'physiopath-acidocetose-diabetique' },
          { moduleKey: 'physiopathologie', slug: 'acidocetose-diabetique' },
        ],
      },
      {
        slug: 'affections-neurologiques',
        titleFr: 'Affections neurologiques',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'affections-neurologiques' }],
      },
      {
        slug: 'polyradiculonevrite-et-myasthenie',
        titleFr: 'Polyradiculonévrites et myasthénie',
        curationAction: 'normalized',
        curationNote: 'Expanded abbreviated heading "PRN myasthénie".',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'polyradiculonevrite-et-myasthenie' }],
      },
      {
        slug: 'troubles-sommeil',
        titleFr: 'Troubles du sommeil',
        curationAction: 'normalized',
        curationNote: 'Normalized French title casing.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'troubles-sommeil' }],
      },
      {
        slug: 'cancerogenese',
        titleFr: 'Cancérogenèse',
        curationAction: 'kept',
        curationNote: 'Clean extracted chapter title preserved.',
        sourceSlugs: [{ moduleKey: 'physiopathologie', slug: 'cancerogenese' }],
      },
    ],
  },
];

function normalizeLabelForMatch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function buildCuratedYear2StagingPlan(params: {
  scanId: string;
  studyYear: number;
  rootFolderName: string;
  rootFolderUrl: string | null;
  inventory: CurriculumDiscoveryInventory;
  items: DiscoveredFileEvidence[];
}): CuratedYear2StagingPlan {
  const { scanId, studyYear, rootFolderName, rootFolderUrl, inventory, items } = params;

  if (studyYear !== 2) {
    throw new Error(`Year 2 curation engine only supports studyYear=2 (received ${studyYear})`);
  }

  const fileItems = items.filter((item) => item.itemKind === 'file');

  // Index inventory modules and chapters by (moduleKey, slug)
  const moduleByKey = new Map<string, DiscoveredModuleInventory>();
  const aliasToModuleKey = new Map<string, string>();
  const rawChapterMap = new Map<
    string,
    {
      moduleKey: string;
      slug: string;
      title: string;
      sourceFiles: string[];
      promoOrigins: string[];
    }
  >();

  for (const mod of inventory.modules) {
    moduleByKey.set(mod.normalizedKey, mod);
    aliasToModuleKey.set(normalizeLabelForMatch(mod.normalizedKey), mod.normalizedKey);
    aliasToModuleKey.set(normalizeLabelForMatch(mod.moduleName), mod.normalizedKey);
    for (const alias of mod.observedAliases) {
      aliasToModuleKey.set(normalizeLabelForMatch(alias), mod.normalizedKey);
    }
    for (const chap of mod.chapters) {
      const compositeKey = `${mod.normalizedKey}::${chap.slug}`;
      rawChapterMap.set(compositeKey, {
        moduleKey: mod.normalizedKey,
        slug: chap.slug,
        title: chap.title,
        sourceFiles: chap.sourceFiles,
        promoOrigins: chap.promoOrigins ?? [],
      });
    }
  }

  const itemsByDriveFileId = new Map<string, DiscoveredFileEvidence>();
  const itemsByModuleAndFilename = new Map<string, DiscoveredFileEvidence[]>();

  for (const item of fileItems) {
    itemsByDriveFileId.set(item.driveFileId, item);
    const resolvedModKey =
      aliasToModuleKey.get(normalizeLabelForMatch(item.moduleLabel)) ??
      normalizeLabelForMatch(item.moduleLabel);
    if (resolvedModKey) {
      const k = `${resolvedModKey}::${item.name}`;
      const list = itemsByModuleAndFilename.get(k) ?? [];
      list.push(item);
      itemsByModuleAndFilename.set(k, list);
    }
  }

  const consumedRawChapterKeys = new Set<string>();
  let reassignedChaptersCount = 0;
  let supportingFragmentsMergedCount = 0;

  const curatedModules: CuratedModuleDraft[] = MODULE_CURATION_RULES.map((modRule, modIndex) => {
    const rawMod = moduleByKey.get(modRule.normalizedKey);
    if (!rawMod) {
      throw new Error(
        `Required Year 2 module "${modRule.normalizedKey}" is missing from discovery inventory`
      );
    }

    const curatedChapters: CuratedChapterDraft[] = modRule.chapters.map((chapRule, chapIndex) => {
      const originalTitlesSet = new Set<string>();
      const promoOriginsSet = new Set<string>();
      const sourceFileIdsSet = new Set<string>();
      const sourceFilenamesSet = new Set<string>();
      const evidenceByFileId = new Map<string, CuratedSourceEvidenceEntry>();

      for (const srcRef of chapRule.sourceSlugs) {
        const compositeKey = `${srcRef.moduleKey}::${srcRef.slug}`;
        const rawChap = rawChapterMap.get(compositeKey);
        if (!rawChap) {
          throw new Error(
            `Curated chapter rule "${modRule.normalizedKey}/${chapRule.slug}" references unknown raw chapter "${compositeKey}"`
          );
        }
        if (consumedRawChapterKeys.has(compositeKey)) {
          throw new Error(`Raw chapter "${compositeKey}" was mapped more than once`);
        }
        consumedRawChapterKeys.add(compositeKey);

        const role = srcRef.role ?? 'primary';
        if (role === 'reassigned_from_culture_generale') {
          reassignedChaptersCount += 1;
        }
        if (role === 'supporting_fragment') {
          supportingFragmentsMergedCount += 1;
        }

        originalTitlesSet.add(rawChap.title);
        for (const p of rawChap.promoOrigins) {
          if (p) promoOriginsSet.add(p);
        }
        for (const filename of rawChap.sourceFiles) {
          sourceFilenamesSet.add(filename);
          const matchedItems =
            itemsByModuleAndFilename.get(`${srcRef.moduleKey}::${filename}`) ?? [];
          for (const ev of matchedItems) {
            sourceFileIdsSet.add(ev.driveFileId);
            if (ev.promoLabel) promoOriginsSet.add(ev.promoLabel);
            if (!evidenceByFileId.has(ev.driveFileId)) {
              evidenceByFileId.set(ev.driveFileId, {
                driveFileId: ev.driveFileId,
                filename: ev.name,
                pathText: ev.pathText,
                promoLabel: ev.promoLabel,
                webViewLink: ev.webViewLink,
                inspectionStatus: ev.inspectionStatus,
                detectedSemester: ev.detectedSemester,
                role,
              });
            }
          }
        }
      }

      if (sourceFileIdsSet.size === 0) {
        throw new Error(
          `Curated chapter "${modRule.normalizedKey}/${chapRule.slug}" has zero matched Drive file IDs`
        );
      }

      return {
        slug: chapRule.slug,
        titleFr: chapRule.titleFr,
        titleAr: '',
        sortOrder: chapIndex,
        curationAction: chapRule.curationAction,
        curationNote: chapRule.curationNote,
        originalExtractedTitles: [...originalTitlesSet],
        promoOrigins: [...promoOriginsSet].sort(),
        sourceFileIds: [...sourceFileIdsSet].sort(),
        sourceFilenames: [...sourceFilenamesSet].sort(),
        sourceEvidence: [...evidenceByFileId.values()],
      };
    });

    const modAllFiles = fileItems
      .filter((it) => {
        const key = aliasToModuleKey.get(normalizeLabelForMatch(it.moduleLabel));
        return key === modRule.normalizedKey && it.driveFileId !== EXCLUDED_YEAR3_IRC_FILE_ID;
      })
      .map((it) => ({
        driveFileId: it.driveFileId,
        name: it.name,
        pathText: it.pathText,
        promoLabel: it.promoLabel,
        category: it.resourceCategory,
        inspectionStatus: it.inspectionStatus,
        detectedSemester: it.detectedSemester,
        webViewLink: it.webViewLink,
      }));

    return {
      normalizedKey: modRule.normalizedKey,
      proposedCode: modRule.proposedCode,
      officialName: modRule.officialName,
      titleFr: modRule.titleFr,
      titleAr: '',
      studyYear,
      semester: modRule.semesterStatus === 's1' ? 1 : modRule.semesterStatus === 's2' ? 2 : null,
      semesterStatus: modRule.semesterStatus,
      semesterEvidenceNote: modRule.semesterEvidenceNote,
      sortOrder: modIndex,
      aliases: rawMod.observedAliases,
      promos: rawMod.promos,
      promoBreakdown: rawMod.promoBreakdown,
      demoMapping: modRule.demoMapping,
      sourceFiles: modAllFiles,
      evidenceSummary: `${rawMod.chapters.length} extracted raw chapters -> ${curatedChapters.length} curated chapters across ${rawMod.promos.length} Promos (${modAllFiles.length} Drive files preserved).`,
      chapters: curatedChapters,
    };
  });

  // Verify excluded raw chapters exist and mark them consumed
  const excludedReviewItems: CuratedReviewItemDraft[] = EXCLUDED_RAW_CHAPTERS.map((excl) => {
    const compositeKey = `${excl.moduleKey}::${excl.slug}`;
    const rawChap = rawChapterMap.get(compositeKey);
    if (!rawChap) {
      throw new Error(`Excluded raw chapter "${compositeKey}" not found in discovery inventory`);
    }
    if (consumedRawChapterKeys.has(compositeKey)) {
      throw new Error(`Excluded raw chapter "${compositeKey}" was also included in curated chapters`);
    }
    consumedRawChapterKeys.add(compositeKey);

    const fileEvidence = itemsByDriveFileId.get(excl.driveFileId);
    if (!fileEvidence) {
      throw new Error(`Excluded Drive file "${excl.driveFileId}" not found in scan items`);
    }

    return {
      itemKind: 'excluded',
      decisionStatus: 'excluded_from_year',
      driveFileId: fileEvidence.driveFileId,
      filename: fileEvidence.name,
      pathText: fileEvidence.pathText,
      promoLabel: fileEvidence.promoLabel,
      tentativeModuleName: fileEvidence.moduleLabel ?? 'Physiopathologie',
      inspectionStatus: fileEvidence.inspectionStatus,
      webViewLink: fileEvidence.webViewLink,
      reason: excl.reason,
      evidence: {
        rawModuleKey: excl.moduleKey,
        rawChapterSlug: excl.slug,
        rawChapterTitle: rawChap.title,
        detectedSemester: fileEvidence.detectedSemester,
        extractedSummary: fileEvidence.extractedSummary,
      },
    };
  });

  // Verify 100% of raw chapters from inventory were accounted for
  const unconsumed: string[] = [];
  for (const key of rawChapterMap.keys()) {
    if (!consumedRawChapterKeys.has(key)) {
      unconsumed.push(key);
    }
  }
  if (unconsumed.length > 0) {
    throw new Error(
      `Year 2 curation omitted ${unconsumed.length} raw chapters: ${unconsumed.slice(0, 10).join(', ')}`
    );
  }

  const uncertainReviewItems: CuratedReviewItemDraft[] = (inventory.uncertainItems ?? []).map(
    (u: UncertainClassificationItem) => {
      const fileEvidence = itemsByDriveFileId.get(u.driveFileId);
      return {
        itemKind: 'uncertain',
        decisionStatus: 'pending_manual_review',
        driveFileId: u.driveFileId,
        filename: u.name,
        pathText: u.pathText,
        promoLabel: u.promoLabel,
        tentativeModuleName: u.tentativeModuleName,
        inspectionStatus: u.inspectionStatus,
        webViewLink: u.webViewLink,
        reason: u.uncertainReason,
        evidence: {
          resourceCategory: fileEvidence?.resourceCategory ?? null,
          detectedSemester: fileEvidence?.detectedSemester ?? null,
          inspectionNote: fileEvidence?.inspectionNote ?? '',
        },
      };
    }
  );

  const semesterCounts: Record<SemesterStatus, number> = {
    s1: 0,
    s2: 0,
    annual: 0,
    unconfirmed: 0,
  };
  for (const mod of curatedModules) {
    semesterCounts[mod.semesterStatus] += 1;
  }

  const curatedChaptersCount = curatedModules.reduce((acc, m) => acc + m.chapters.length, 0);

  return {
    scanId,
    studyYear,
    title: `Année ${studyYear} — Brouillon curé (${rootFolderName})`,
    sourceReference: `Google Drive Discovery Scan ${scanId} (${rootFolderName})`,
    sourceUrl: rootFolderUrl,
    modules: curatedModules,
    reviewItems: [...excludedReviewItems, ...uncertainReviewItems],
    summary: {
      scanId,
      studyYear,
      modulesCount: curatedModules.length,
      rawChaptersCount: rawChapterMap.size,
      curatedChaptersCount,
      excludedReviewItemsCount: excludedReviewItems.length,
      uncertainReviewItemsCount: uncertainReviewItems.length,
      reassignedChaptersCount,
      supportingFragmentsMergedCount,
      deferredQuestionCandidatesCount: inventory.totals.detectedQuestionsCount,
      semesterCounts,
      demoModulesPreservedUnchanged: ['Y2-BIOCH-META', 'Y2-CHIM-ANA'],
      moduleBreakdown: curatedModules.map((m) => ({
        normalizedKey: m.normalizedKey,
        proposedCode: m.proposedCode,
        titleFr: m.titleFr,
        semesterStatus: m.semesterStatus,
        rawChaptersCount: moduleByKey.get(m.normalizedKey)?.chapters.length ?? 0,
        curatedChaptersCount: m.chapters.length,
        supportingFragmentsCount: m.chapters.reduce(
          (cnt, ch) =>
            cnt +
            ch.sourceEvidence.filter((e) => e.role === 'supporting_fragment').length,
          0
        ),
      })),
    },
  };
}
