import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeExtractedDocumentText,
  buildCurriculumInventoryComparison,
  extractDriveFolderId,
  inferHierarchyFromPath,
  type DiscoveredFileEvidence,
  type ExistingDbModuleSnapshot,
} from './driveDiscoveryHelpers';

test('extractDriveFolderId accepts valid Drive folder URLs and rejects invalid or file links', () => {
  assert.equal(
    extractDriveFolderId('https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'),
    '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'
  );
  assert.equal(
    extractDriveFolderId(
      'https://drive.google.com/drive/u/0/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR?usp=sharing'
    ),
    '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'
  );
  assert.equal(extractDriveFolderId('https://drive.google.com/file/d/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR/view'), null);
  assert.equal(extractDriveFolderId('https://evil.example.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'), null);
  assert.equal(extractDriveFolderId('javascript:alert(1)'), null);
});

test('inferHierarchyFromPath accurately detects Promo, Module, Resource category, and explicit Semester without inventing semesters', () => {
  const biochimie = inferHierarchyFromPath(
    ['2ème année', 'Promo 2024', 'Biochimie', 'Cours'],
    'Chapitre 1 Glucides S1.pdf'
  );
  assert.equal(biochimie.promoLabel, 'Promo 2024');
  assert.equal(biochimie.moduleLabel, 'Biochimie');
  assert.equal(biochimie.resourceCategory, 'cours');
  assert.equal(biochimie.detectedSemester, 1);

  const botaniqueNoSem = inferHierarchyFromPath(
    ['2ème année', 'Promo 2025', 'Botanique', 'EMD & Annales'],
    'EMD_2024_corrige.pdf'
  );
  assert.equal(botaniqueNoSem.promoLabel, 'Promo 2025');
  assert.equal(botaniqueNoSem.moduleLabel, 'Botanique');
  assert.equal(botaniqueNoSem.resourceCategory, 'correction');
  assert.equal(botaniqueNoSem.detectedSemester, null);
});

test('analyzeExtractedDocumentText extracts chapters, topics, exam questions, and correction cues', () => {
  const sample = `
    Université d'Alger - 2ème année Pharmacie - Semestre 2
    Chapitre 1 : Introduction aux lipides
    Chapitre 2 : Métabolisme des acides gras
    - Bêta-oxydation mitochondriale
    - Corps cétoniques
    QCM 1 : Quelle enzyme catalyse l'étape limitante ?
    QCM 2 : Où se déroule la cétogenèse ?
    Corrigé type : Réponse juste B
  `;
  const parsed = analyzeExtractedDocumentText(sample, 'Lipides_EMD_S2.pdf');
  assert.equal(parsed.detectedSemester, 2);
  assert.ok(parsed.chapters.some((c) => c.includes('Chapitre 1')));
  assert.ok(parsed.chapters.some((c) => c.includes('Chapitre 2')));
  assert.ok(parsed.topics.includes('Bêta-oxydation mitochondriale'));
  assert.equal(parsed.questionsCount, 2);
  assert.equal(parsed.hasCorrectionCue, true);
});

test('buildCurriculumInventoryComparison compares Promos, separates Demo vs Official, and flags unreadable files', () => {
  const items: DiscoveredFileEvidence[] = [
    {
      driveFileId: 'f1',
      name: 'Chapitre 1 Glucides.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année / Promo 2024 / Biochimie / Cours / Chapitre 1 Glucides.pdf',
      promoLabel: 'Promo 2024',
      moduleLabel: 'Biochimie',
      resourceCategory: 'cours',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected 10 PDF pages.',
      extractedSummary: 'Structure des oses',
      extractedChapters: ['Chapitre 1 : Structure des oses'],
      extractedTopics: ['Aldoses', 'Cétoses'],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: 'https://drive.google.com/file/d/f1/view',
      fileSizeBytes: 120000,
    },
    {
      driveFileId: 'f2',
      name: 'Scan_TP1.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année / Promo 2025 / Botanique / TP / Scan_TP1.pdf',
      promoLabel: 'Promo 2025',
      moduleLabel: 'Botanique',
      resourceCategory: 'tp',
      detectedSemester: null,
      inspectionStatus: 'scanned_pdf_review',
      inspectionNote: 'Scanned PDF requiring manual review',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: 'https://drive.google.com/file/d/f2/view',
      fileSizeBytes: 500000,
    },
  ];

  const dbModules: ExistingDbModuleSnapshot[] = [
    {
      id: 'mod-demo-bioch',
      code: 'Y2-BIOCH-META',
      officialName: '',
      titleFr: 'Biochimie structurale et métabolique',
      titleAr: 'الكيمياء الحيوية',
      studyYear: 2,
      semester: 1,
      universityId: null,
      verificationStatus: 'draft',
      isDemoSeed: true,
      isActive: true,
      chapters: [],
    },
    {
      id: 'mod-y1-bot',
      code: 'NAT-Y1-BOT',
      officialName: 'Botanique',
      titleFr: 'Botanique',
      titleAr: 'علم النبات',
      studyYear: 1,
      semester: 1,
      universityId: null,
      verificationStatus: 'verified',
      isDemoSeed: false,
      isActive: true,
      chapters: [],
    },
  ];

  const inventory = buildCurriculumInventoryComparison({
    studyYear: 2,
    rootFolderId: '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
    rootFolderName: '2ème année',
    items,
    dbModules,
  });

  assert.equal(inventory.totals.promosCount, 2);
  assert.equal(inventory.totals.modulesCount, 2);
  assert.equal(inventory.totals.unreadableFilesCount, 1);
  assert.equal(inventory.promoDifferences.length, 2);
  assert.equal(inventory.currentDbSummary.otherYearSameNameMatches.length, 1);
  assert.equal(inventory.currentDbSummary.otherYearSameNameMatches[0]?.dbStudyYear, 1);

  const bioch = inventory.modules.find((m) => m.moduleName === 'Biochimie');
  assert.ok(bioch);
  assert.equal(bioch.detectedSemester, 1);
  assert.equal(bioch.dbComparison.status, 'replaces_demo_only');

  const bot = inventory.modules.find((m) => m.moduleName === 'Botanique');
  assert.ok(bot);
  assert.equal(bot.detectedSemester, null);
  assert.equal(bot.semesterConfidence, 'unconfirmed');
  assert.equal(bot.dbComparison.status, 'new_addition');
});

test('Y2 hierarchy excludes Promo/year/EMD/Livres/emploi/zip containers, does not promote nested 2020/2021/2022 to Promos, and consolidates aliases with promoBreakdown', () => {
  const items: DiscoveredFileEvidence[] = [
    {
      driveFileId: 'zip-root',
      name: '-vasperia- 2eme année pharmacie -20261128T102101Z-1-001.zip',
      mimeType: 'application/zip',
      itemKind: 'file',
      pathText: '2ème année pharmacie / -vasperia- 2eme année pharmacie -20261128T102101Z-1-001.zip',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'other',
      detectedSemester: null,
      inspectionStatus: 'unsupported_format',
      inspectionNote: 'ZIP archive',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 1000,
    },
    {
      driveFileId: 'emd-2020-bot',
      name: 'EMD Botanique.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / 2ndPh23-Promo2020 / EMD / 2020 / Botanique / EMD Botanique.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'exam',
      detectedSemester: null,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: ['I. Définition', '1- Objectifs'],
      extractedTopics: [],
      extractedQuestionsCount: 10,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 5000,
    },
    {
      driveFileId: 'emd-2021-ana',
      name: 'EMD Analytique.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / 2ndPh23-Promo2020 / EMD / 2021 / Analytique / EMD Analytique.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'exam',
      detectedSemester: null,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 5,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 5000,
    },
    {
      driveFileId: 'heilung-ana-cours',
      name: 'Solutions and solvents.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / Heilung 2nd year pharmacy / Analytic / Cours / Solutions and solvents.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'cours',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: ['1- Définition', 'I. Solvant', 'II. Soluté'],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 4000,
    },
    {
      driveFileId: 'bioch-fr',
      name: 'Cours 1 Glucides.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / 2ndPh23-Promo2020 / Biochimie structurale / Cours / Cours 1 Glucides.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'cours',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: ['I. Introduction', '1- Définition', '2- Classification'],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 4000,
    },
    {
      driveFileId: 'bioch-en',
      name: 'Carbohydrates1.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / Heilung 2nd year pharmacy / Biochimie / French version / Carbohydrates1.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'cours',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 4000,
    },
    {
      driveFileId: 'livres-bioch',
      name: 'Biochimie QCM Livre.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / 2ème année ☆ / Livres / Biochimie / Biochimie QCM Livre.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'other',
      detectedSemester: null,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: ['Chapitre 1 : QCM Glucides', 'Chapitre 2 : QCM Lipides'],
      extractedTopics: [],
      extractedQuestionsCount: 40,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 9000,
    },
    {
      driveFileId: 'emploi-seca',
      name: 'Emploi S1.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / 2ème année ☆ / emploi-SecA / Emploi S1.pdf',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'other',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 2000,
    },
    {
      driveFileId: 'micro-uncertain',
      name: 'feuille de reponse biochstructurale(biochimie).docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      itemKind: 'file',
      pathText: '2ème année pharmacie / Heilung 2nd year pharmacy / Micro interrogation / feuille de reponse biochstructurale(biochimie).docx',
      promoLabel: null,
      moduleLabel: null,
      resourceCategory: 'other',
      detectedSemester: null,
      inspectionStatus: 'inspected',
      inspectionNote: 'Inspected',
      extractedSummary: '',
      extractedChapters: [],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 3000,
    },
  ];

  const dbModules: ExistingDbModuleSnapshot[] = [
    {
      id: 'mod-y1-bot',
      code: 'Y1-BOTA',
      officialName: '',
      titleFr: 'Botanique pharmaceutique',
      titleAr: 'علم النبات الصيدلاني',
      studyYear: 1,
      semester: 2,
      universityId: null,
      verificationStatus: 'draft',
      isDemoSeed: true,
      isActive: true,
      chapters: [],
    },
    {
      id: 'mod-y5-toxico',
      code: 'Y5-TOXICO',
      officialName: '',
      titleFr: 'Toxicologie clinique et analytique',
      titleAr: 'علم السموم',
      studyYear: 5,
      semester: 1,
      universityId: null,
      verificationStatus: 'draft',
      isDemoSeed: true,
      isActive: true,
      chapters: [],
    },
    {
      id: 'mod-y2-bioch',
      code: 'Y2-BIOCH-META',
      officialName: '',
      titleFr: 'Biochimie structurale et métabolique',
      titleAr: 'الكيمياء الحيوية',
      studyYear: 2,
      semester: 1,
      universityId: null,
      verificationStatus: 'draft',
      isDemoSeed: true,
      isActive: true,
      chapters: [],
    },
  ];

  const inv = buildCurriculumInventoryComparison({
    studyYear: 2,
    rootFolderId: '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
    rootFolderName: '2ème année pharmacie',
    items,
    dbModules,
  });

  // Never classify 2020/2021 exam-year folders as separate Promos; 3 top-level collections only
  const promoNames = inv.promos.map((p) => p.promoLabel);
  assert.ok(!promoNames.includes('2020'));
  assert.ok(!promoNames.includes('2021'));
  assert.equal(inv.totals.promosCount, 3);

  // Only genuine modules (Biochimie, Botanique, Chimie analytique) - zero containers!
  assert.deepEqual(
    inv.modules.map((m) => m.moduleName),
    ['Biochimie', 'Botanique', 'Chimie analytique']
  );

  // Excluded containers capture Promo, year_collection, exam_container, exam_year_archive, reference_books, schedule_admin, root_archive
  const excludedCats = new Set(inv.excludedContainers.map((e) => e.category));
  assert.ok(excludedCats.has('promo'));
  assert.ok(excludedCats.has('year_collection'));
  assert.ok(excludedCats.has('exam_container'));
  assert.ok(excludedCats.has('exam_year_archive'));
  assert.ok(excludedCats.has('reference_books'));
  assert.ok(excludedCats.has('schedule_admin'));
  assert.ok(excludedCats.has('root_archive'));

  // Biochimie deduplicates FR/EN Glucides/Carbohydrates1, ignores PDF headings & Livres QCM book chapters
  const bioch = inv.modules.find((m) => m.moduleName === 'Biochimie')!;
  assert.equal(bioch.chapters.length, 1);
  assert.equal(bioch.dbComparison.status, 'replaces_demo_only');
  assert.equal(bioch.dbComparison.matchedDbModuleCode, 'Y2-BIOCH-META');
  assert.ok(bioch.observedAliases.includes('Biochimie structurale'));
  assert.ok(bioch.promoBreakdown.length >= 2);

  // Chimie analytique consolidates Analytic + Analytique without matching Y5 Toxicologie clinique et analytique
  const ana = inv.modules.find((m) => m.moduleName === 'Chimie analytique')!;
  assert.deepEqual(ana.observedAliases, ['Analytic', 'Analytique']);
  assert.equal(ana.dbComparison.status, 'new_addition');
  assert.ok(
    !inv.currentDbSummary.otherYearSameNameMatches.some((m) => m.dbCode === 'Y5-TOXICO')
  );

  // Botanique Y1 stays isolated in informational warning and never matches Y2
  const bot = inv.modules.find((m) => m.moduleName === 'Botanique')!;
  assert.equal(bot.dbComparison.status, 'new_addition');
  assert.equal(inv.currentDbSummary.otherYearSameNameMatches.length, 1);
  assert.equal(inv.currentDbSummary.otherYearSameNameMatches[0].dbCode, 'Y1-BOTA');

  // Uncertain file inside Micro interrogation without module subfolder is flagged for review
  assert.ok(inv.uncertainItems.some((u) => u.driveFileId === 'micro-uncertain'));
});

