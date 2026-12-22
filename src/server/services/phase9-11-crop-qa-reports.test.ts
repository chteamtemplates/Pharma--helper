import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { modules, questionSourcePages, questions } from '../db/schema';
import {
  areCropRectsEqual,
  CROP_PRESET_BOTTOM_HALF,
  CROP_PRESET_FULL,
  CROP_PRESET_TOP_HALF,
  isFullPageCrop,
  normalizeAndClampCropRect,
  parseQaAuditJson,
  parseSourcePageCropJson,
  QUICK_REPORT_REASON_CHIPS,
  sanitizeAiAuditResponse,
  serializeSourcePageCrop,
} from '../../lib/questionCropAndAuditHelpers';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { SourcePageService } from './source-page-service';
import {
  QuestionQaAuditService,
  type QaAuditRunner,
} from './question-qa-audit-service';
import { AdminControlService } from './admin-control-service';

const SAMPLE_VALID_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

test('Phase 9.11 pure helpers: crop clamping, full-page null serialization, and AI audit sanitization', () => {
  // Crop clamping & full-page detection
  assert.equal(isFullPageCrop(CROP_PRESET_FULL), true);
  assert.equal(serializeSourcePageCrop(CROP_PRESET_FULL), null);
  assert.equal(parseSourcePageCropJson(null), null);
  assert.equal(parseSourcePageCropJson('{"x":0,"y":0,"w":1,"h":1}'), null);

  const clamped = normalizeAndClampCropRect({ x: -0.2, y: 0.45, w: 1.5, h: 0.8 });
  assert.ok(clamped);
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 0.45);
  assert.equal(clamped.w, 1);
  assert.equal(clamped.h, 0.55);

  const serializedTop = serializeSourcePageCrop(CROP_PRESET_TOP_HALF);
  assert.ok(serializedTop);
  assert.equal(areCropRectsEqual(parseSourcePageCropJson(serializedTop), CROP_PRESET_TOP_HALF), true);
  assert.equal(areCropRectsEqual(CROP_PRESET_TOP_HALF, CROP_PRESET_BOTTOM_HALF), false);

  // Sanitize AI audit JSON: strips OCR numeric-only junk keywords and clamps splitProposal crops
  const merged = sanitizeAiAuditResponse(
    `\`\`\`json
{
  "status": "merged_or_truncated",
  "reason": "Deux exercices distincts (Exercice 06 et 07) fusionnés sur la même page.",
  "suggestedStem": "Exercice N° 06 (La mesna) : Calculer la masse molaire.",
  "suggestedModelAnswer": "M = 164,20 × 10^15",
  "suggestedKeywords": ["mesna", "102+10", "manganimétrie", "2.0,102", "H2O2"],
  "splitProposal": [
    {
      "stem": "Exercice N° 06 (La mesna) : Calculer la masse molaire.",
      "modelAnswer": "Correction Ex 06",
      "keywords": ["mesna", "999+1"],
      "cropRect": { "x": -0.1, "y": 0, "w": 1.2, "h": 0.52 }
    },
    {
      "stem": "Exercice N° 07 (H2O2) : Déterminer la concentration.",
      "modelAnswer": "Correction Ex 07",
      "keywords": ["H2O2", "permanganate"],
      "cropRect": { "x": 0, "y": 0.48, "w": 1, "h": 0.7 }
    }
  ]
}
\`\`\``,
    { model: 'gemini-helium', auditedAt: '2026-12-18T14:00:00.000Z' }
  );

  assert.ok(merged);
  assert.equal(merged.status, 'merged_or_truncated');
  assert.deepEqual(merged.suggestedKeywords, ['mesna', 'manganimétrie', 'H2O2']);
  assert.ok(merged.splitProposal);
  assert.equal(merged.splitProposal.length, 2);
  assert.deepEqual(merged.splitProposal[0].keywords, ['mesna']);
  assert.equal(merged.splitProposal[0].cropRect?.x, 0);
  assert.equal(merged.splitProposal[0].cropRect?.w, 1);
  assert.equal(merged.splitProposal[1].cropRect?.h, 0.52);

  // All 4 statuses accepted & malformed JSON safely returns null
  for (const status of ['aligned', 'misaligned', 'merged_or_truncated', 'formatting_issues']) {
    const rec = sanitizeAiAuditResponse({ status, reason: `Test ${status}` });
    assert.ok(rec);
    assert.equal(rec.status, status);
  }
  assert.equal(sanitizeAiAuditResponse('{invalid json'), null);
  assert.equal(sanitizeAiAuditResponse({ status: 'unknown_status', reason: 'bad' }), null);
  assert.equal(parseQaAuditJson('not json'), null);

  // Quick report chips contract
  assert.deepEqual(
    QUICK_REPORT_REASON_CHIPS.map((c) => c.reasonTag),
    ['pdf_issue', 'wrong_official_key', 'ai_solution_error', 'merged_or_unreadable']
  );
});

test('Phase 9.11 end-to-end: auto-unlock attached PDFs, non-destructive crop, AI QA audit/cleanup/split/demote, and quick reports', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevGemini = process.env.GEMINI_API_KEY;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.GEMINI_API_KEY;

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  try {
    const auth = new AuthService(conn);
    const admin = await auth.claimInitialAdmin({
      username: 'phase911.admin',
      fullName: 'Phase 9.11 Admin',
      password: 'AdminPassword12345',
    });
    const student = await auth.registerStudent({
      username: 'phase911.student',
      fullName: 'Phase 9.11 Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const mod = await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).get();
    assert.ok(mod);

    const qs = new QuestionService(conn);
    const sourcePages = new SourcePageService(conn.db);
    const adminControl = new AdminControlService(conn);

    // 1. Seed 3 questions:
    // - attachedWithKey: has stale [missing_diagram] + source_page_image_id (imageUrl stays null)
    // - attachedNoKey: has stale [missing_diagram] + source_page_image_id (imageUrl stays null)
    // - imageless: naked stem with NO image -> must stay quarantined
    const attachedWithKey = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Nommer ces acides gras (Exercice 1)',
      modelAnswer: 'Acide palmitique ; virage bleu violacé',
      keywords: ['palmitique', '102+10'],
      explanation: '[missing_diagram] Note conservée',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    const attachedNoKey = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Compléter les équations ci-dessous (Exercice 2)',
      modelAnswer: '',
      explanation: '[missing_diagram] [answer_key_needs_verification]',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    const imageless = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Nommer ces molécules du tableau ci-dessus',
      modelAnswer: '',
      explanation: '[missing_diagram] [answer_key_needs_verification]',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    const mergedQ = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Exercice N° 06 mesna et Exercice N° 07 H2O2',
      modelAnswer: 'Correction fusionnée incomplète',
      keywords: ['mesna', '102+10'],
      difficulty: 3,
      initialStatus: 'in_review',
    });

    // Attach shared Drive PDF page to attachedWithKey, attachedNoKey, and mergedQ (image_url remains null)
    const attached = await sourcePages.attachSourcePage(admin.id, {
      driveFileId: 'drive-td-page-2',
      pageNumber: 2,
      imageDataUrl: SAMPLE_VALID_WEBP_DATA_URL,
      mimeType: 'image/webp',
      width: 900,
      height: 1200,
      questionIds: [attachedWithKey.id, attachedNoKey.id, mergedQ.id],
    });
    assert.equal(attached.linkedQuestionCount, 3);

    // Manually re-inject stale [missing_diagram] to prove startup cleanup clears it when source_page_image_id is set
    await conn.db
      .update(questions)
      .set({ explanation: '[missing_diagram] Note conservée' })
      .where(eq(questions.id, attachedWithKey.id));
    await conn.db
      .update(questions)
      .set({ explanation: '[missing_diagram] [answer_key_needs_verification]' })
      .where(eq(questions.id, attachedNoKey.id));

    const cleanupRes = await sourcePages.clearStaleMissingDiagramMarkersOnAttached(admin.id);
    assert.ok(cleanupRes.clearedCount >= 2);

    const rowWithKey = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedWithKey.id))
      .get();
    assert.ok(rowWithKey);
    assert.equal(rowWithKey.imageUrl, null);
    assert.ok(rowWithKey.sourcePageImageId);
    assert.equal(rowWithKey.explanation.includes('[missing_diagram]'), false);
    assert.equal(rowWithKey.explanation.includes('Note conservée'), true);

    // Single-card approve gate passes with sourcePageImageId even though imageUrl is null
    const approved = await qs.reviewQuestion(admin.id, attachedWithKey.id, { decision: 'approve' });
    assert.equal(approved.status, 'published');

    // Sans corrigé promotion unlocks attachedNoKey, keeps imageless strictly quarantined
    const promo = await qs.promoteUnverifiedQrocsToSansCorrigePool(admin.id);
    assert.ok(promo.promotedCount >= 1);
    const afterPromoNoKey = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedNoKey.id))
      .get();
    const afterPromoImageless = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, imageless.id))
      .get();
    assert.equal(afterPromoNoKey?.status, 'published');
    assert.equal(afterPromoNoKey?.hasOfficialCorrige, false);
    assert.equal(afterPromoImageless?.status, 'in_review');

    // 2. Non-destructive per-question crop: two sub-questions share ONE row with different crops
    await sourcePages.updateSourcePageCrop(admin.id, attachedWithKey.id, CROP_PRESET_TOP_HALF);
    await sourcePages.updateSourcePageCrop(admin.id, attachedNoKey.id, CROP_PRESET_BOTTOM_HALF);

    const pageRows = await conn.db
      .select()
      .from(questionSourcePages)
      .where(eq(questionSourcePages.id, attached.sourcePageId))
      .all();
    assert.equal(pageRows.length, 1);
    assert.equal(pageRows[0].imageDataUrl, SAMPLE_VALID_WEBP_DATA_URL);

    const croppedA = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedWithKey.id))
      .get();
    const croppedB = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedNoKey.id))
      .get();
    assert.equal(
      areCropRectsEqual(parseSourcePageCropJson(croppedA?.sourcePageCropJson), CROP_PRESET_TOP_HALF),
      true
    );
    assert.equal(
      areCropRectsEqual(parseSourcePageCropJson(croppedB?.sourcePageCropJson), CROP_PRESET_BOTTOM_HALF),
      true
    );

    // Full page resets crop JSON to null
    await sourcePages.updateSourcePageCrop(admin.id, attachedNoKey.id, CROP_PRESET_FULL);
    const resetB = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedNoKey.id))
      .get();
    assert.equal(resetB?.sourcePageCropJson, null);

    // 3. detectExerciseCropBox falls back gracefully when GEMINI_API_KEY is missing
    const realQaService = new QuestionQaAuditService(conn);
    const detectFallback = await realQaService.detectExerciseCropBox(admin.id, attachedWithKey.id);
    assert.equal(detectFallback.unavailable, true);
    assert.equal(detectFallback.cropRect, null);

    // 4. Mocked multimodal AI QA audit batch + 1-click cleanup/split/demote
    let sawImagePart = false;
    const mockRunner: QaAuditRunner = async ({ input }) => {
      if (Array.isArray(input) && input.some((part) => part.type === 'image')) {
        sawImagePart = true;
      }
      const promptText = Array.isArray(input)
        ? input.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
        : input;
      if (promptText.includes('Exercice N° 06')) {
        return JSON.stringify({
          status: 'merged_or_truncated',
          reason: 'Deux exercices fusionnés sur la page 2.',
          suggestedStem: 'Exercice N° 06 (La mesna) : Calculer la pureté.',
          suggestedModelAnswer: 'P = 99,2 % ($\\text{C}_2\\text{H}_5\\text{NaO}_3\\text{S}_2$).',
          suggestedKeywords: ['mesna', '102+10', 'pureté'],
          splitProposal: [
            {
              stem: 'Exercice N° 06 (La mesna)',
              modelAnswer: 'Correction Ex 06',
              keywords: ['mesna'],
              cropRect: CROP_PRESET_TOP_HALF,
            },
            {
              stem: 'Exercice N° 07 (H2O2)',
              modelAnswer: 'Correction Ex 07',
              keywords: ['H2O2'],
              cropRect: CROP_PRESET_BOTTOM_HALF,
            },
          ],
        });
      }
      return JSON.stringify({
        status: 'misaligned',
        reason: 'Contradiction avec la page PDF (virage rose vs bleu violacé).',
        suggestedStem: null,
        suggestedModelAnswer: null,
        suggestedKeywords: ['palmitique'],
        splitProposal: null,
      });
    };

    const qaService = new QuestionQaAuditService(conn, mockRunner);
    const batchRes = await qaService.auditQrocBatch(admin.id, {
      questionIds: [attachedWithKey.id, mergedQ.id],
      batchSize: 10,
      onlyUnaudited: true,
      statusFilter: 'all',
    });
    assert.equal(batchRes.auditedCount, 2);
    assert.equal(sawImagePart, true);

    // Ensure AI audit NEVER overwrote model_answer or auto-published mergedQ
    const mergedAfterAudit = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, mergedQ.id))
      .get();
    assert.equal(mergedAfterAudit?.modelAnswer, 'Correction fusionnée incomplète');
    assert.equal(mergedAfterAudit?.status, 'in_review');

    // Filter questions by qaAuditStatus
    const misalignedList = await qs.listQuestionsAndCountsForStaff({
      questionType: 'QROC',
      qaAuditStatus: 'misaligned',
    });
    assert.ok(misalignedList.questions.some((q) => q.id === attachedWithKey.id));

    // Apply cleaned suggestion keeps question in_review and removes numeric OCR junk keyword
    const cleaned = await qaService.applyCleanedSuggestion(admin.id, mergedQ.id);
    assert.equal(cleaned.status, 'in_review');
    assert.equal(cleaned.stem.includes('La mesna'), true);
    const mergedAfterCleanup = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, mergedQ.id))
      .get();
    assert.deepEqual(JSON.parse(mergedAfterCleanup?.keywordsJson ?? '[]'), ['mesna', 'pureté']);

    // Split merged question creates 2 cards sharing source_page_image_id with top/bottom crop, zero deletions
    const splitRes = await qaService.splitMergedQuestion(admin.id, mergedQ.id);
    assert.ok(splitRes.cardAId);
    assert.ok(splitRes.cardBId);
    const splitA = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, splitRes.cardAId))
      .get();
    const splitB = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, splitRes.cardBId))
      .get();
    assert.equal(splitA?.status, 'in_review');
    assert.equal(splitB?.status, 'in_review');
    assert.equal(splitA?.sourcePageImageId, attached.sourcePageId);
    assert.equal(splitB?.sourcePageImageId, attached.sourcePageId);
    assert.equal(
      areCropRectsEqual(parseSourcePageCropJson(splitA?.sourcePageCropJson), CROP_PRESET_TOP_HALF),
      true
    );
    assert.equal(
      areCropRectsEqual(parseSourcePageCropJson(splitB?.sourcePageCropJson), CROP_PRESET_BOTTOM_HALF),
      true
    );

    // Demote misaligned question clears model_answer, sets hasOfficialCorrige=false, preserves source page & crop
    const demoted = await qaService.demoteMisalignedToSansCorrige(admin.id, attachedWithKey.id);
    assert.equal(demoted.hasOfficialCorrige, false);
    const rowAfterDemote = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, attachedWithKey.id))
      .get();
    assert.equal(rowAfterDemote?.modelAnswer, '');
    assert.equal(rowAfterDemote?.sourcePageImageId, attached.sourcePageId);
    assert.equal(
      areCropRectsEqual(parseSourcePageCropJson(rowAfterDemote?.sourcePageCropJson), CROP_PRESET_TOP_HALF),
      true
    );

    // 5. Quick-reason student report persists tag via AdminControlService
    const rep = await adminControl.createReport(student.id, {
      entityType: 'question',
      entityId: attachedWithKey.id,
      reason: '[pdf_issue] Page PDF incorrecte / coupée',
      details: 'Bas de page coupé sur mobile.',
    });
    assert.equal(rep.status, 'open');
    assert.ok(rep.reason.startsWith('[pdf_issue]'));

    // 6. Verify duplicate completion banner regression is eliminated in SourcePageBatchAttachBar
    const barSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/SourcePageBatchAttachBar.tsx'),
      'utf8'
    );
    assert.equal(barSource.includes('{!message && progress.statusText ? ('), true);
    assert.equal(barSource.includes("statusText: '',"), true);
  } finally {
    conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
  }
});
