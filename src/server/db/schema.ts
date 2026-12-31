import { sql } from 'drizzle-orm';
import {
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  index,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// ============================================================================
// IDENTITY
// ============================================================================

export const universities = sqliteTable(
  'universities',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    nameFr: text('name_fr').notNull(),
    nameAr: text('name_ar').notNull(),
    city: text('city').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_universities_code').on(table.code)]
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull().unique(),
    email: text('email').unique(),
    googleId: text('google_id'),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    role: text('role', { enum: ['student', 'moderator', 'admin'] })
      .notNull()
      .default('student'),
    studyYear: integer('study_year').notNull().default(1),
    universityId: text('university_id').references(() => universities.id, {
      onDelete: 'set null',
    }),
    preferredLocale: text('preferred_locale', { enum: ['fr', 'ar'] })
      .notNull()
      .default('fr'),
    preferredTheme: text('preferred_theme', { enum: ['light', 'dark', 'system'] })
      .notNull()
      .default('light'),
    preferredTimezone: text('preferred_timezone'),
    plan: text('plan', { enum: ['free', 'pro'] })
      .notNull()
      .default('free'),
    planTier: text('plan_tier', { enum: ['free', 'pro'] })
      .notNull()
      .default('free'),
    proExpiresAt: text('pro_expires_at'),
    proActivatedAt: text('pro_activated_at'),
    proNotes: text('pro_notes'),
    dailyAiCount: integer('daily_ai_count').notNull().default(0),
    dailyAiDate: text('daily_ai_date'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_users_username').on(table.username),
    uniqueIndex('uq_users_google_id').on(table.googleId),
    index('idx_users_role').on(table.role),
    index('idx_users_study_year').on(table.studyYear),
    index('idx_users_active_role').on(table.isActive, table.role),
  ]
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: text('expires_at').notNull(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    lastSeenAt: text('last_seen_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

// ============================================================================
// CURRICULUM
// ============================================================================

export const curriculumImportBatches = sqliteTable(
  'curriculum_import_batches',
  {
    id: text('id').primaryKey(),
    format: text('format', { enum: ['csv', 'json'] }).notNull(),
    sourceReference: text('source_reference').notNull().default(''),
    sourceUrl: text('source_url'),
    universityId: text('university_id').references(() => universities.id, {
      onDelete: 'set null',
    }),
    status: text('status', { enum: ['applied', 'rolled_back'] })
      .notNull()
      .default('applied'),
    totalRows: integer('total_rows').notNull().default(0),
    createdModulesCount: integer('created_modules_count').notNull().default(0),
    createdChaptersCount: integer('created_chapters_count').notNull().default(0),
    createdSubchaptersCount: integer('created_subchapters_count').notNull().default(0),
    manifestJson: text('manifest_json').notNull().default('{}'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    rolledBackBy: text('rolled_back_by').references(() => users.id, { onDelete: 'set null' }),
    rolledBackAt: text('rolled_back_at'),
    rollbackReason: text('rollback_reason').notNull().default(''),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_curriculum_import_batches_created').on(table.createdAt)]
);

export const modules = sqliteTable(
  'modules',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    slug: text('slug'),
    officialName: text('official_name').notNull().default(''),
    officialCode: text('official_code'),
    studyYear: integer('study_year').notNull(),
    semester: integer('semester').notNull().default(1),
    semesterStatus: text('semester_status', {
      enum: ['s1', 's2', 'annual', 'unconfirmed'],
    })
      .notNull()
      .default('s1'),
    semesterEvidenceNote: text('semester_evidence_note').notNull().default(''),
    universityId: text('university_id').references(() => universities.id, {
      onDelete: 'set null',
    }),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    descriptionFr: text('description_fr').notNull().default(''),
    descriptionAr: text('description_ar').notNull().default(''),
    coefficient: real('coefficient').notNull().default(1),
    documentedCoefficient: real('documented_coefficient'),
    hoursCours: integer('hours_cours'),
    hoursTd: integer('hours_td'),
    sortOrder: integer('sort_order').notNull().default(0),
    sourceReference: text('source_reference').notNull().default(''),
    sourceUrl: text('source_url'),
    sourceDocumentId: text('source_document_id'),
    verificationStatus: text('verification_status', {
      enum: ['draft', 'in_review', 'verified', 'rejected'],
    })
      .notNull()
      .default('draft'),
    verifiedBy: text('verified_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: text('verified_at'),
    verificationNote: text('verification_note').notNull().default(''),
    importBatchId: text('import_batch_id').references(() => curriculumImportBatches.id, {
      onDelete: 'set null',
    }),
    sourceDraftId: text('source_draft_id'),
    sourceManifestNote: text('source_manifest_note').notNull().default(''),
    promoOriginsJson: text('promo_origins_json').notNull().default('[]'),
    isDemoSeed: integer('is_demo_seed', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_modules_year_sort').on(table.studyYear, table.sortOrder),
    index('idx_modules_year_sem_univ').on(table.studyYear, table.semester, table.universityId),
    index('idx_modules_year_sem_status').on(
      table.studyYear,
      table.semesterStatus,
      table.universityId
    ),
    index('idx_modules_verification_status').on(table.verificationStatus, table.isActive),
    index('idx_modules_import_batch').on(table.importBatchId),
    index('idx_modules_official_code').on(table.officialCode),
    index('idx_modules_source_draft').on(table.sourceDraftId),
    uniqueIndex('uq_modules_code').on(table.code),
  ]
);

export const chapters = sqliteTable(
  'chapters',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    parentChapterId: text('parent_chapter_id').references(
      (): AnySQLiteColumn => chapters.id,
      { onDelete: 'cascade' }
    ),
    slug: text('slug').notNull(),
    officialCode: text('official_code'),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    summaryFr: text('summary_fr').notNull().default(''),
    summaryAr: text('summary_ar').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    sourceReference: text('source_reference').notNull().default(''),
    sourceDocumentId: text('source_document_id'),
    verificationStatus: text('verification_status', {
      enum: ['draft', 'in_review', 'verified', 'rejected'],
    })
      .notNull()
      .default('draft'),
    verifiedBy: text('verified_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: text('verified_at'),
    verificationNote: text('verification_note').notNull().default(''),
    importBatchId: text('import_batch_id').references(() => curriculumImportBatches.id, {
      onDelete: 'set null',
    }),
    chapterKind: text('chapter_kind', {
      enum: ['parent', 'lecture', 'subsection'],
    })
      .notNull()
      .default('lecture'),
    qualityFlagsJson: text('quality_flags_json').notNull().default('[]'),
    provenanceJson: text('provenance_json').notNull().default('{}'),
    sourceStagingChapterId: text('source_staging_chapter_id'),
    isDemoSeed: integer('is_demo_seed', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_chapters_module_slug').on(table.moduleId, table.slug),
    index('idx_chapters_module_sort').on(table.moduleId, table.sortOrder),
    index('idx_chapters_parent').on(table.parentChapterId, table.sortOrder),
    index('idx_chapters_import_batch').on(table.importBatchId),
    index('idx_chapters_verification_status').on(table.verificationStatus, table.isActive),
    index('idx_chapters_staging_source').on(table.sourceStagingChapterId),
  ]
);

export const curriculumResources = sqliteTable(
  'curriculum_resources',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    resourceKind: text('resource_kind', { enum: ['reference', 'exercise'] }).notNull(),
    title: text('title').notNull(),
    titleAr: text('title_ar').notNull().default(''),
    driveFileId: text('drive_file_id').notNull(),
    originalFilename: text('original_filename').notNull(),
    promoLabel: text('promo_label'),
    webViewLink: text('web_view_link'),
    curationNote: text('curation_note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_curriculum_res_mod_file_kind').on(
      table.moduleId,
      table.driveFileId,
      table.resourceKind
    ),
    index('idx_curriculum_res_mod_kind_active').on(
      table.moduleId,
      table.isActive,
      table.resourceKind,
      table.sortOrder
    ),
    index('idx_curriculum_res_chapter').on(table.chapterId),
  ]
);

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    nameFr: text('name_fr').notNull(),
    nameAr: text('name_ar').notNull(),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [uniqueIndex('uq_tags_slug').on(table.slug)]
);

// ============================================================================
// DOCUMENTS
// ============================================================================

export const sources = sqliteTable(
  'sources',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    sourceType: text('source_type', { enum: ['local_inbox', 'admin_upload', 'approved_web'] }).notNull(),
    baseUrl: text('base_url'),
    licenseStatus: text('license_status', {
      enum: ['unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted'],
    })
      .notNull()
      .default('unknown'),
    universityId: text('university_id').references(() => universities.id, { onDelete: 'set null' }),
    isApproved: integer('is_approved', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_sources_approved').on(table.isApproved)]
);

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id').references(() => sources.id, { onDelete: 'set null' }),
    moduleId: text('module_id').references(() => modules.id, { onDelete: 'set null' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    language: text('language', { enum: ['fr', 'ar', 'en', 'mixed'] }).notNull().default('fr'),
    sha256Hash: text('sha256_hash').notNull().unique(),
    storageKey: text('storage_key').notNull(),
    sourceUrl: text('source_url'),
    pageCount: integer('page_count').notNull().default(0),
    licenseStatus: text('license_status', {
      enum: ['unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted'],
    })
      .notNull()
      .default('unknown'),
    status: text('status', { enum: ['pending', 'reviewed', 'published', 'archived'] })
      .notNull()
      .default('pending'),
    uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_documents_module').on(table.moduleId),
    index('idx_documents_status').on(table.status),
  ]
);

export const documentPages = sqliteTable(
  'document_pages',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    extractedText: text('extracted_text').notNull().default(''),
    ocrConfidence: real('ocr_confidence'),
    imageStorageKey: text('image_storage_key'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_document_pages_doc_num').on(table.documentId, table.pageNumber),
  ]
);

// ============================================================================
// QUESTION BANK
// ============================================================================

export const questionSourcePages = sqliteTable(
  'question_source_pages',
  {
    id: text('id').primaryKey(),
    driveFileId: text('drive_file_id').notNull(),
    pageNumber: integer('page_number').notNull(),
    imageDataUrl: text('image_data_url').notNull(),
    mimeType: text('mime_type').notNull().default('image/webp'),
    width: integer('width').notNull().default(0),
    height: integer('height').notNull().default(0),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_question_source_pages_file_page').on(table.driveFileId, table.pageNumber),
  ]
);

export const questions = sqliteTable(
  'questions',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    resourceId: text('resource_id').references((): AnySQLiteColumn => revisionResources.id, {
      onDelete: 'set null',
    }),
    questionType: text('question_type', { enum: ['QCS', 'QCM', 'QROC'] }).notNull(),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }).notNull().default('strict'),
    language: text('language', { enum: ['fr', 'ar'] }).notNull().default('fr'),
    stem: text('stem').notNull(),
    modelAnswer: text('model_answer').notNull().default(''),
    keywordsJson: text('keywords_json').notNull().default('[]'),
    explanation: text('explanation').notNull().default(''),
    imageUrl: text('image_url'),
    sourcePageImageId: text('source_page_image_id').references(() => questionSourcePages.id, {
      onDelete: 'set null',
    }),
    sourcePageNumber: integer('source_page_number'),
    sourceDriveFileId: text('source_drive_file_id'),
    sourceSecondaryPageImageId: text('source_secondary_page_image_id').references(
      () => questionSourcePages.id,
      { onDelete: 'set null' }
    ),
    sourcePageCropJson: text('source_page_crop_json'),
    qaAuditJson: text('qa_audit_json'),
    hasOfficialCorrige: integer('has_official_corrige', { mode: 'boolean' }).notNull().default(true),
    aiSolution: text('ai_solution'),
    aiSolutionUpdatedAt: text('ai_solution_updated_at'),
    difficulty: integer('difficulty').notNull().default(3),
    sourceDocumentId: text('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    sourcePage: integer('source_page'),
    sourceQuestionRef: text('source_question_ref'),
    contentHash: text('content_hash'),
    status: text('status', { enum: ['draft', 'in_review', 'published', 'flagged', 'retired'] })
      .notNull()
      .default('draft'),
    version: integer('version').notNull().default(1),
    verifiedBy: text('verified_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: text('verified_at'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_questions_module_status').on(table.moduleId, table.status),
    index('idx_questions_chapter_status').on(table.chapterId, table.status),
    index('idx_questions_resource_id').on(table.resourceId),
    index('idx_questions_status_type').on(table.status, table.questionType),
    index('idx_questions_status_corrige').on(table.status, table.hasOfficialCorrige),
    index('idx_questions_source_page_image').on(table.sourcePageImageId),
    index('idx_questions_source_drive_file').on(table.sourceDriveFileId),
  ]
);

export const questionOptions = sqliteTable(
  'question_options',
  {
    id: text('id').primaryKey(),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    label: text('label', { enum: ['A', 'B', 'C', 'D', 'E'] }).notNull(),
    optionText: text('option_text').notNull(),
    isCorrect: integer('is_correct', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_question_options_q_label').on(table.questionId, table.label),
  ]
);

export const questionMedia = sqliteTable(
  'question_media',
  {
    id: text('id').primaryKey(),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    altText: text('alt_text').notNull().default(''),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_question_media_question').on(table.questionId)]
);

export const questionStats = sqliteTable('question_stats', {
  questionId: text('question_id')
    .primaryKey()
    .references(() => questions.id, { onDelete: 'cascade' }),
  attemptsCount: integer('attempts_count').notNull().default(0),
  correctCount: integer('correct_count').notNull().default(0),
  avgResponseMs: integer('avg_response_ms').notNull().default(0),
  updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});

// ============================================================================
// EXAMS
// ============================================================================

export const examSets = sqliteTable(
  'exam_sets',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    studyYear: integer('study_year'),
    universityId: text('university_id').references(() => universities.id, { onDelete: 'set null' }),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    academicYear: text('academic_year'),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }).notNull().default('strict'),
    instructionsFr: text('instructions_fr').notNull().default(''),
    instructionsAr: text('instructions_ar').notNull().default(''),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (table) => [
    index('idx_exam_sets_module').on(table.moduleId),
    index('idx_exam_sets_published_module').on(table.isPublished, table.moduleId),
  ]
);

export const examSetItems = sqliteTable(
  'exam_set_items',
  {
    id: text('id').primaryKey(),
    examSetId: text('exam_set_id')
      .notNull()
      .references(() => examSets.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    questionVersion: integer('question_version').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_exam_set_items_order').on(table.examSetId, table.questionId),
  ]
);

export const examTemplates = sqliteTable(
  'exam_templates',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    studyYear: integer('study_year'),
    universityId: text('university_id').references(() => universities.id, { onDelete: 'set null' }),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    questionCount: integer('question_count').notNull().default(20),
    durationMinutes: integer('duration_minutes').notNull().default(30),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }).notNull().default('strict'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    configJson: text('config_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (table) => [
    index('idx_exam_templates_module').on(table.moduleId),
    index('idx_exam_templates_univ').on(table.universityId),
  ]
);

export const attempts = sqliteTable(
  'attempts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mode: text('mode', { enum: ['practice', 'exam_set', 'exam_template', 'revision'] }).notNull(),
    examSetId: text('exam_set_id').references(() => examSets.id, { onDelete: 'set null' }),
    examTemplateId: text('exam_template_id').references(() => examTemplates.id, {
      onDelete: 'set null',
    }),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }),
    examMetadataJson: text('exam_metadata_json'),
    status: text('status', { enum: ['in_progress', 'submitted', 'expired'] })
      .notNull()
      .default('in_progress'),
    startedAt: text('started_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    deadlineAt: text('deadline_at'),
    submittedAt: text('submitted_at'),
    scorePercent: real('score_percent'),
  },
  (table) => [
    index('idx_attempts_user_status').on(table.userId, table.status),
    index('idx_attempts_user_mode_status').on(table.userId, table.mode, table.status),
    index('idx_attempts_mode_status').on(table.mode, table.status, table.submittedAt),
  ]
);

export const attemptItems = sqliteTable(
  'attempt_items',
  {
    id: text('id').primaryKey(),
    attemptId: text('attempt_id')
      .notNull()
      .references(() => attempts.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    questionVersion: integer('question_version').notNull().default(1),
    selectedLabelsJson: text('selected_labels_json').notNull().default('[]'),
    studentAnswerText: text('student_answer_text'),
    isFlagged: integer('is_flagged', { mode: 'boolean' }).notNull().default(false),
    isCorrect: integer('is_correct', { mode: 'boolean' }),
    earnedScore: real('earned_score'),
    answeredAt: text('answered_at'),
  },
  (table) => [
    uniqueIndex('uq_attempt_items_attempt_question').on(table.attemptId, table.questionId),
    index('idx_attempt_items_attempt_answered').on(table.attemptId, table.answeredAt),
    index('idx_attempt_items_question').on(table.questionId),
  ]
);

// ============================================================================
// LEARNING & RETENTION
// ============================================================================

export const decks = sqliteTable(
  'decks',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id').references(() => modules.id, { onDelete: 'set null' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    ownerUserId: text('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    descriptionFr: text('description_fr').notNull().default(''),
    descriptionAr: text('description_ar').notNull().default(''),
    isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
    isOfficial: integer('is_official', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (table) => [
    index('idx_decks_module').on(table.moduleId),
    index('idx_decks_owner_official').on(table.ownerUserId, table.isOfficial),
  ]
);

export const flashcards = sqliteTable(
  'flashcards',
  {
    id: text('id').primaryKey(),
    deckId: text('deck_id')
      .notNull()
      .references(() => decks.id, { onDelete: 'cascade' }),
    frontText: text('front_text').notNull(),
    backText: text('back_text').notNull(),
    hints: text('hints').notNull().default(''),
    moduleId: text('module_id').references(() => modules.id, { onDelete: 'set null' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    sourceQuestionId: text('source_question_id').references(() => questions.id, {
      onDelete: 'set null',
    }),
    sourceDocumentId: text('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    language: text('language', { enum: ['fr', 'ar'] }).notNull().default('fr'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (table) => [
    index('idx_flashcards_deck').on(table.deckId),
    index('idx_flashcards_module').on(table.moduleId),
    index('idx_flashcards_source_question').on(table.sourceQuestionId),
  ]
);

export const cardStates = sqliteTable(
  'card_states',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    flashcardId: text('flashcard_id')
      .notNull()
      .references(() => flashcards.id, { onDelete: 'cascade' }),
    dueAt: text('due_at').notNull(),
    stability: real('stability').notNull().default(0),
    difficulty: real('difficulty').notNull().default(0),
    elapsedDays: real('elapsed_days').notNull().default(0),
    scheduledDays: real('scheduled_days').notNull().default(0),
    learningSteps: integer('learning_steps').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    state: integer('state').notNull().default(0),
    lastReviewAt: text('last_review_at'),
  },
  (table) => [
    uniqueIndex('uq_card_states_user_card').on(table.userId, table.flashcardId),
    index('idx_card_states_due').on(table.userId, table.dueAt),
  ]
);

export const reviewLogs = sqliteTable(
  'review_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    flashcardId: text('flashcard_id')
      .notNull()
      .references(() => flashcards.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    reviewedAt: text('reviewed_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    elapsedDays: real('elapsed_days').notNull().default(0),
    scheduledDays: real('scheduled_days').notNull().default(0),
    idempotencyKey: text('idempotency_key'),
    stateBefore: integer('state_before').notNull().default(0),
    stateAfter: integer('state_after').notNull().default(0),
    stabilityAfter: real('stability_after').notNull().default(0),
    difficultyAfter: real('difficulty_after').notNull().default(0),
    dueAfter: text('due_after'),
  },
  (table) => [
    index('idx_review_logs_user_date').on(table.userId, table.reviewedAt),
    index('idx_review_logs_user_card').on(table.userId, table.flashcardId, table.reviewedAt),
  ]
);

export const mistakeEntries = sqliteTable(
  'mistake_entries',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['open', 'learning', 'mastered'] })
      .notNull()
      .default('open'),
    wrongCount: integer('wrong_count').notNull().default(1),
    consecutiveCorrect: integer('consecutive_correct').notNull().default(0),
    notes: text('notes').notNull().default(''),
    nextReviewAt: text('next_review_at'),
    lastMissedAt: text('last_missed_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    lastReviewedAt: text('last_reviewed_at'),
    masteredAt: text('mastered_at'),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_mistake_entries_user_q').on(table.userId, table.questionId),
    index('idx_mistake_entries_user_status').on(table.userId, table.status),
    index('idx_mistake_entries_user_next_review').on(table.userId, table.status, table.nextReviewAt),
  ]
);

export const mistakeRetryLogs = sqliteTable(
  'mistake_retry_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    selectedLabelsJson: text('selected_labels_json').notNull().default('[]'),
    studentAnswerText: text('student_answer_text'),
    isCorrect: integer('is_correct', { mode: 'boolean' }).notNull(),
    earnedScore: real('earned_score').notNull(),
    retriedAt: text('retried_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_mistake_retry_logs_user_date').on(table.userId, table.retriedAt),
    index('idx_mistake_retry_logs_user_question').on(table.userId, table.questionId),
  ]
);

export const revisionSessions = sqliteTable(
  'revision_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    durationMinutes: integer('duration_minutes').notNull(),
    status: text('status', { enum: ['in_progress', 'completed'] })
      .notNull()
      .default('in_progress'),
    targetItemCount: integer('target_item_count').notNull(),
    completedItemCount: integer('completed_item_count').notNull().default(0),
    startedAt: text('started_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    completedAt: text('completed_at'),
    metadataJson: text('metadata_json').notNull().default('{}'),
  },
  (table) => [
    index('idx_revision_sessions_user_status').on(table.userId, table.status, table.startedAt),
  ]
);

export const revisionSessionItems = sqliteTable(
  'revision_session_items',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => revisionSessions.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    itemKind: text('item_kind', {
      enum: [
        'flashcard',
        'mistake_question',
        'weak_chapter_question',
        'exam_priority_question',
      ],
    }).notNull(),
    flashcardId: text('flashcard_id').references(() => flashcards.id, { onDelete: 'cascade' }),
    questionId: text('question_id').references(() => questions.id, { onDelete: 'cascade' }),
    completedAt: text('completed_at'),
    rating: integer('rating'),
    selectedLabelsJson: text('selected_labels_json').notNull().default('[]'),
    studentAnswerText: text('student_answer_text'),
    isCorrect: integer('is_correct', { mode: 'boolean' }),
    earnedScore: real('earned_score'),
  },
  (table) => [
    index('idx_revision_session_items_session').on(table.sessionId, table.sortOrder),
    index('idx_rev_items_question_completed').on(table.questionId, table.completedAt),
  ]
);

export const topicMastery = sqliteTable(
  'topic_mastery',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    alpha: real('alpha').notNull().default(1),
    beta: real('beta').notNull().default(1),
    sampleCount: integer('sample_count').notNull().default(0),
    masteryEstimate: real('mastery_estimate').notNull().default(0.5),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_topic_mastery_user_chapter').on(table.userId, table.chapterId),
  ]
);

export const dailyActivity = sqliteTable(
  'daily_activity',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activityDate: text('activity_date').notNull(),
    questionsAnswered: integer('questions_answered').notNull().default(0),
    flashcardsReviewed: integer('flashcards_reviewed').notNull().default(0),
    minutesStudied: integer('minutes_studied').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_daily_activity_user_date').on(table.userId, table.activityDate),
  ]
);

export const goals = sqliteTable(
  'goals',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    moduleId: text('module_id').references(() => modules.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    targetDate: text('target_date'),
    dailyQuestionTarget: integer('daily_question_target').notNull().default(20),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_goals_user').on(table.userId)]
);

export const bookmarks = sqliteTable(
  'bookmarks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entityType: text('entity_type', { enum: ['question', 'document', 'chapter'] }).notNull(),
    entityId: text('entity_id').notNull(),
    note: text('note').notNull().default(''),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_bookmarks_user_entity').on(table.userId, table.entityType, table.entityId),
  ]
);

// ============================================================================
// ADMINISTRATION & INGESTION
// ============================================================================

export const crawlSources = sqliteTable('crawl_sources', {
  id: text('id').primaryKey(),
  sourceId: text('source_id')
    .notNull()
    .references(() => sources.id, { onDelete: 'cascade' }),
  allowedDomain: text('allowed_domain').notNull(),
  crawlDelaySeconds: integer('crawl_delay_seconds').notNull().default(5),
  respectRobotsTxt: integer('respect_robots_txt', { mode: 'boolean' }).notNull().default(true),
  isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(false),
  lastCrawledAt: text('last_crawled_at'),
});

export const ingestionJobs = sqliteTable(
  'ingestion_jobs',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id').references(() => sources.id, { onDelete: 'set null' }),
    workflowJobId: text('workflow_job_id'),
    stage: text('stage', {
      enum: ['collect', 'deduplicate', 'classify', 'extract', 'ocr', 'parse', 'stage'],
    }).notNull(),
    status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] })
      .notNull()
      .default('queued'),
    currentPhase: text('current_phase').notNull().default('queued'),
    processedCount: integer('processed_count').notNull().default(0),
    totalCount: integer('total_count').notNull().default(0),
    cursorIndex: integer('cursor_index').notNull().default(0),
    lastCheckpointAt: text('last_checkpoint_at'),
    summaryJson: text('summary_json').notNull().default('{}'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at'),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_ingestion_jobs_status').on(table.status),
    index('idx_ingestion_jobs_workflow_job').on(table.workflowJobId),
  ]
);

export const ingestionItems = sqliteTable(
  'ingestion_items',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => ingestionJobs.id, { onDelete: 'cascade' }),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
    rawPayloadJson: text('raw_payload_json').notNull(),
    reviewStatus: text('review_status', { enum: ['pending', 'approved', 'rejected'] })
      .notNull()
      .default('pending'),
    reviewedBy: text('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_ingestion_items_job_status').on(table.jobId, table.reviewStatus)]
);

export const reports = sqliteTable(
  'reports',
  {
    id: text('id').primaryKey(),
    reporterUserId: text('reporter_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entityType: text('entity_type', { enum: ['question', 'document', 'chapter'] }).notNull(),
    entityId: text('entity_id').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status', { enum: ['open', 'in_review', 'resolved', 'dismissed'] })
      .notNull()
      .default('open'),
    handledBy: text('handled_by').references(() => users.id, { onDelete: 'set null' }),
    resolutionNote: text('resolution_note').notNull().default(''),
    resolvedAt: text('resolved_at'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_reports_status').on(table.status),
    index('idx_reports_type_status').on(table.entityType, table.status),
  ]
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_audit_log_created_at').on(table.createdAt),
    index('idx_audit_log_actor').on(table.actorUserId),
    index('idx_audit_log_action_created').on(table.action, table.createdAt),
    index('idx_audit_log_target').on(table.targetType, table.targetId),
  ]
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});

export const backupRecords = sqliteTable(
  'backup_records',
  {
    id: text('id').primaryKey(),
    filename: text('filename').notNull().unique(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256Hash: text('sha256_hash').notNull(),
    integrityOk: integer('integrity_ok', { mode: 'boolean' }).notNull().default(true),
    foreignKeysOk: integer('foreign_keys_ok', { mode: 'boolean' }).notNull().default(true),
    walCheckpointMode: text('wal_checkpoint_mode').notNull().default('PASSIVE'),
    tablesCount: integer('tables_count').notNull().default(0),
    note: text('note').notNull().default(''),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_backup_records_created_at').on(table.createdAt)]
);

export const fullBackupRecords = sqliteTable(
  'full_backup_records',
  {
    id: text('id').primaryKey(),
    filename: text('filename').notNull().unique(),
    sizeBytes: integer('size_bytes').notNull(),
    dbSha256: text('db_sha256').notNull(),
    archiveSha256: text('archive_sha256').notNull(),
    integrityOk: integer('integrity_ok', { mode: 'boolean' }).notNull().default(true),
    foreignKeysOk: integer('foreign_keys_ok', { mode: 'boolean' }).notNull().default(true),
    encryptionAlg: text('encryption_alg').notNull().default('aes-256-gcm'),
    kdfAlg: text('kdf_alg').notNull().default('scrypt'),
    walCheckpointMode: text('wal_checkpoint_mode').notNull().default('PASSIVE'),
    tablesCount: integer('tables_count').notNull().default(0),
    migrationsCount: integer('migrations_count').notNull().default(0),
    storageFilesCount: integer('storage_files_count').notNull().default(0),
    storageTotalBytes: integer('storage_total_bytes').notNull().default(0),
    note: text('note').notNull().default(''),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastVerifiedAt: text('last_verified_at'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_full_backup_records_created_at').on(table.createdAt)]
);

export const driveYearLinks = sqliteTable('drive_year_links', {
  studyYear: integer('study_year').primaryKey(),
  folderUrl: text('folder_url'),
  isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(false),
  noteFr: text('note_fr').notNull().default(''),
  noteAr: text('note_ar').notNull().default(''),
  lastTestedAt: text('last_tested_at'),
  lastTestStatus: text('last_test_status', {
    enum: ['untested', 'reachable', 'restricted', 'not_found', 'invalid', 'unreachable'],
  })
    .notNull()
    .default('untested'),
  lastTestHttpStatus: integer('last_test_http_status'),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});

export const driveDiscoveryScans = sqliteTable(
  'drive_discovery_scans',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id'),
    rootFolderId: text('root_folder_id').notNull(),
    rootFolderUrl: text('root_folder_url').notNull(),
    rootFolderName: text('root_folder_name').notNull().default(''),
    studyYear: integer('study_year').notNull().default(2),
    connectedGoogleEmail: text('connected_google_email'),
    status: text('status', {
      enum: ['running', 'paused', 'cancelled', 'completed', 'failed'],
    })
      .notNull()
      .default('running'),
    currentPhase: text('current_phase').notNull().default('folder_discovery'),
    pauseReason: text('pause_reason'),
    pendingFoldersJson: text('pending_folders_json').notNull().default('[]'),
    seenFolderIdsJson: text('seen_folder_ids_json').notNull().default('[]'),
    completedFolderIdsJson: text('completed_folder_ids_json').notNull().default('[]'),
    completedFileIdsJson: text('completed_file_ids_json').notNull().default('[]'),
    pendingFileQueueJson: text('pending_file_queue_json').notNull().default('[]'),
    paginationCursorsJson: text('pagination_cursors_json').notNull().default('{}'),
    processedDocumentIdsJson: text('processed_document_ids_json').notNull().default('[]'),
    errorRetryRecordsJson: text('error_retry_records_json').notNull().default('[]'),
    manualReviewDecisionsJson: text('manual_review_decisions_json').notNull().default('{}'),
    lastCheckpointSeq: integer('last_checkpoint_seq').notNull().default(0),
    lastSuccessfulCheckpointAt: text('last_successful_checkpoint_at'),
    currentPath: text('current_path').notNull().default(''),
    foldersScannedCount: integer('folders_scanned_count').notNull().default(0),
    filesDiscoveredCount: integer('files_discovered_count').notNull().default(0),
    filesInspectedCount: integer('files_inspected_count').notNull().default(0),
    filesUnreadableCount: integer('files_unreadable_count').notNull().default(0),
    apiStatusNote: text('api_status_note').notNull().default(''),
    errorMessage: text('error_message'),
    inventoryJson: text('inventory_json').notNull().default('{}'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_drive_discovery_scans_created').on(table.createdAt),
    index('idx_drive_discovery_scans_status').on(table.status),
    index('idx_drive_discovery_scans_job_id').on(table.jobId),
  ]
);

export const driveDiscoveryItems = sqliteTable(
  'drive_discovery_items',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id')
      .notNull()
      .references(() => driveDiscoveryScans.id, { onDelete: 'cascade' }),
    driveFileId: text('drive_file_id').notNull(),
    parentDriveId: text('parent_drive_id'),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull(),
    itemKind: text('item_kind', { enum: ['folder', 'file'] }).notNull(),
    depth: integer('depth').notNull().default(0),
    pathText: text('path_text').notNull(),
    promoLabel: text('promo_label'),
    moduleLabel: text('module_label'),
    resourceCategory: text('resource_category', {
      enum: ['cours', 'td', 'tp', 'exam', 'correction', 'syllabus', 'other'],
    })
      .notNull()
      .default('other'),
    detectedSemester: integer('detected_semester'),
    fileSizeBytes: integer('file_size_bytes'),
    modifiedTime: text('modified_time'),
    webViewLink: text('web_view_link'),
    inspectionStatus: text('inspection_status', {
      enum: [
        'pending',
        'inspected',
        'scanned_pdf_review',
        'unsupported_format',
        'access_denied',
        'error',
        'skipped_folder',
      ],
    })
      .notNull()
      .default('pending'),
    inspectionNote: text('inspection_note').notNull().default(''),
    retryCount: integer('retry_count').notNull().default(0),
    lastErrorAt: text('last_error_at'),
    manualReviewStatus: text('manual_review_status').notNull().default('unreviewed'),
    manualReviewNote: text('manual_review_note').notNull().default(''),
    extractedSummary: text('extracted_summary').notNull().default(''),
    extractedChaptersJson: text('extracted_chapters_json').notNull().default('[]'),
    extractedTopicsJson: text('extracted_topics_json').notNull().default('[]'),
    extractedQuestionsCount: integer('extracted_questions_count').notNull().default(0),
    hasCorrectionCue: integer('has_correction_cue', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_drive_discovery_items_scan_file').on(table.scanId, table.driveFileId),
    index('idx_drive_discovery_items_scan_status').on(table.scanId, table.inspectionStatus),
    index('idx_drive_discovery_items_scan_module').on(table.scanId, table.moduleLabel),
  ]
);

export const workflowJobs = sqliteTable(
  'workflow_jobs',
  {
    id: text('id').primaryKey(),
    jobType: text('job_type', {
      enum: [
        'drive_discovery',
        'document_extraction',
        'curriculum_analysis',
        'bulk_import',
        'ai_processing',
      ],
    }).notNull(),
    linkedEntityType: text('linked_entity_type'),
    linkedEntityId: text('linked_entity_id'),
    status: text('status', {
      enum: ['queued', 'running', 'paused', 'completed', 'cancelled', 'failed'],
    })
      .notNull()
      .default('queued'),
    currentPhase: text('current_phase').notNull().default('queued'),
    pauseReason: text('pause_reason'),
    requiresGoogleOauth: integer('requires_google_oauth', { mode: 'boolean' })
      .notNull()
      .default(false),
    currentFolderPath: text('current_folder_path').notNull().default(''),
    currentFilePath: text('current_file_path').notNull().default(''),
    completedFolderIdsJson: text('completed_folder_ids_json').notNull().default('[]'),
    completedFileIdsJson: text('completed_file_ids_json').notNull().default('[]'),
    pendingFileQueueJson: text('pending_file_queue_json').notNull().default('[]'),
    paginationCursorsJson: text('pagination_cursors_json').notNull().default('{}'),
    processedDocumentIdsJson: text('processed_document_ids_json').notNull().default('[]'),
    extractionResultsJson: text('extraction_results_json').notNull().default('{}'),
    classificationResultsJson: text('classification_results_json').notNull().default('{}'),
    errorRetryRecordsJson: text('error_retry_records_json').notNull().default('[]'),
    progressCountersJson: text('progress_counters_json').notNull().default('{}'),
    manualReviewDecisionsJson: text('manual_review_decisions_json').notNull().default('{}'),
    payloadJson: text('payload_json').notNull().default('{}'),
    lastCheckpointSeq: integer('last_checkpoint_seq').notNull().default(0),
    lastSuccessfulCheckpointAt: text('last_successful_checkpoint_at'),
    maxDurationMs: integer('max_duration_ms'),
    perRequestTimeoutMs: integer('per_request_timeout_ms').notNull().default(15000),
    errorMessage: text('error_message'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_workflow_jobs_status_updated').on(table.status, table.updatedAt),
    index('idx_workflow_jobs_type_status').on(table.jobType, table.status),
    index('idx_workflow_jobs_linked').on(table.linkedEntityType, table.linkedEntityId),
  ]
);

export const workflowJobCheckpoints = sqliteTable(
  'workflow_job_checkpoints',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => workflowJobs.id, { onDelete: 'cascade' }),
    checkpointSeq: integer('checkpoint_seq').notNull(),
    phase: text('phase').notNull(),
    status: text('status').notNull(),
    currentFolderPath: text('current_folder_path').notNull().default(''),
    currentFilePath: text('current_file_path').notNull().default(''),
    progressCountersJson: text('progress_counters_json').notNull().default('{}'),
    cursorSnapshotJson: text('cursor_snapshot_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_workflow_job_checkpoints_seq').on(table.jobId, table.checkpointSeq),
    index('idx_workflow_job_checkpoints_job').on(table.jobId, table.createdAt),
  ]
);

// ============================================================================
// ISOLATED CURRICULUM STAGING DRAFTS
// ============================================================================

export const curriculumStagingDrafts = sqliteTable(
  'curriculum_staging_drafts',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id').references(() => driveDiscoveryScans.id, { onDelete: 'set null' }),
    studyYear: integer('study_year').notNull(),
    title: text('title').notNull(),
    status: text('status', {
      enum: ['draft', 'in_review', 'approved', 'rejected', 'archived'],
    })
      .notNull()
      .default('in_review'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
    questionExtractionStatus: text('question_extraction_status', {
      enum: ['deferred', 'pending', 'completed'],
    })
      .notNull()
      .default('deferred'),
    sourceReference: text('source_reference').notNull().default(''),
    sourceUrl: text('source_url'),
    summaryJson: text('summary_json').notNull().default('{}'),
    publishedAt: text('published_at'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_staging_drafts_year_status').on(table.studyYear, table.status, table.createdAt),
  ]
);

export const curriculumStagingModules = sqliteTable(
  'curriculum_staging_modules',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => curriculumStagingDrafts.id, { onDelete: 'cascade' }),
    normalizedKey: text('normalized_key').notNull(),
    proposedCode: text('proposed_code').notNull(),
    officialName: text('official_name').notNull().default(''),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull().default(''),
    studyYear: integer('study_year').notNull(),
    semester: integer('semester'),
    semesterStatus: text('semester_status', {
      enum: ['s1', 's2', 'annual', 'unconfirmed'],
    })
      .notNull()
      .default('unconfirmed'),
    semesterEvidenceNote: text('semester_evidence_note').notNull().default(''),
    status: text('status', {
      enum: ['draft', 'in_review', 'approved', 'rejected'],
    })
      .notNull()
      .default('in_review'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    aliasesJson: text('aliases_json').notNull().default('[]'),
    promosJson: text('promos_json').notNull().default('[]'),
    promoBreakdownJson: text('promo_breakdown_json').notNull().default('[]'),
    demoMappingJson: text('demo_mapping_json'),
    sourceFilesJson: text('source_files_json').notNull().default('[]'),
    evidenceSummary: text('evidence_summary').notNull().default(''),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_staging_mod_draft_key').on(table.draftId, table.normalizedKey),
    uniqueIndex('uq_staging_mod_draft_code').on(table.draftId, table.proposedCode),
    index('idx_staging_mod_draft_sort').on(table.draftId, table.sortOrder),
  ]
);

export const curriculumStagingChapters = sqliteTable(
  'curriculum_staging_chapters',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => curriculumStagingDrafts.id, { onDelete: 'cascade' }),
    stagingModuleId: text('staging_module_id')
      .notNull()
      .references(() => curriculumStagingModules.id, { onDelete: 'cascade' }),
    parentStagingChapterId: text('parent_staging_chapter_id'),
    chapterKind: text('chapter_kind', {
      enum: ['parent', 'lecture', 'subsection'],
    })
      .notNull()
      .default('lecture'),
    curationStatus: text('curation_status', {
      enum: ['active', 'merged', 'converted_to_reference', 'superseded'],
    })
      .notNull()
      .default('active'),
    supersededByChapterId: text('superseded_by_chapter_id'),
    resolutionNote: text('resolution_note').notNull().default(''),
    qualityFlagsJson: text('quality_flags_json').notNull().default('[]'),
    slug: text('slug').notNull(),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull().default(''),
    status: text('status', {
      enum: ['draft', 'in_review', 'approved', 'rejected'],
    })
      .notNull()
      .default('in_review'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    curationAction: text('curation_action', {
      enum: [
        'kept',
        'reassigned',
        'deduplicated',
        'normalized',
        'merged_with_supporting_fragments',
      ],
    })
      .notNull()
      .default('kept'),
    curationNote: text('curation_note').notNull().default(''),
    originalExtractedTitlesJson: text('original_extracted_titles_json').notNull().default('[]'),
    promoOriginsJson: text('promo_origins_json').notNull().default('[]'),
    sourceFileIdsJson: text('source_file_ids_json').notNull().default('[]'),
    sourceFilenamesJson: text('source_filenames_json').notNull().default('[]'),
    sourceEvidenceJson: text('source_evidence_json').notNull().default('[]'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_staging_chap_mod_slug').on(table.stagingModuleId, table.slug),
    index('idx_staging_chap_draft_mod').on(table.draftId, table.stagingModuleId, table.sortOrder),
    index('idx_staging_chap_parent').on(table.parentStagingChapterId, table.sortOrder),
    index('idx_staging_chap_status').on(table.draftId, table.curationStatus),
  ]
);

export const curriculumStagingResources = sqliteTable(
  'curriculum_staging_resources',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => curriculumStagingDrafts.id, { onDelete: 'cascade' }),
    stagingModuleId: text('staging_module_id')
      .notNull()
      .references(() => curriculumStagingModules.id, { onDelete: 'cascade' }),
    linkedStagingChapterId: text('linked_staging_chapter_id').references(
      () => curriculumStagingChapters.id,
      { onDelete: 'set null' }
    ),
    resourceKind: text('resource_kind', { enum: ['reference', 'exercise'] }).notNull(),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull().default(''),
    driveFileId: text('drive_file_id').notNull(),
    filename: text('filename').notNull(),
    pathText: text('path_text').notNull().default(''),
    promoLabel: text('promo_label'),
    webViewLink: text('web_view_link'),
    inspectionStatus: text('inspection_status').notNull().default('inspected'),
    curationNote: text('curation_note').notNull().default(''),
    sourceEvidenceJson: text('source_evidence_json').notNull().default('{}'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_staging_res_mod_file_kind').on(
      table.stagingModuleId,
      table.driveFileId,
      table.resourceKind
    ),
    index('idx_staging_res_draft_mod').on(
      table.draftId,
      table.stagingModuleId,
      table.resourceKind,
      table.sortOrder
    ),
  ]
);

export const curriculumStagingManifests = sqliteTable(
  'curriculum_staging_manifests',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => curriculumStagingDrafts.id, { onDelete: 'cascade' }),
    manifestKey: text('manifest_key').notNull(),
    phase: text('phase').notNull(),
    status: text('status', { enum: ['applied', 'reverted'] })
      .notNull()
      .default('applied'),
    actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    summaryJson: text('summary_json').notNull().default('{}'),
    operationsJson: text('operations_json').notNull().default('[]'),
    beforeSnapshotJson: text('before_snapshot_json').notNull().default('{}'),
    afterSummaryJson: text('after_summary_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    revertedAt: text('reverted_at'),
    revertedBy: text('reverted_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('idx_staging_manifests_draft').on(table.draftId, table.createdAt),
    index('idx_staging_manifests_draft_key').on(table.draftId, table.manifestKey, table.status),
  ]
);

export const curriculumStagingReviewItems = sqliteTable(
  'curriculum_staging_review_items',
  {
    id: text('id').primaryKey(),
    draftId: text('draft_id')
      .notNull()
      .references(() => curriculumStagingDrafts.id, { onDelete: 'cascade' }),
    itemKind: text('item_kind', { enum: ['excluded', 'uncertain'] }).notNull(),
    decisionStatus: text('decision_status', {
      enum: [
        'excluded_from_year',
        'pending_manual_review',
        'resolved_included',
        'resolved_excluded',
      ],
    }).notNull(),
    driveFileId: text('drive_file_id').notNull(),
    filename: text('filename').notNull(),
    pathText: text('path_text').notNull(),
    promoLabel: text('promo_label'),
    tentativeModuleName: text('tentative_module_name'),
    inspectionStatus: text('inspection_status').notNull(),
    webViewLink: text('web_view_link'),
    reason: text('reason').notNull(),
    evidenceJson: text('evidence_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_staging_review_draft_file').on(table.draftId, table.driveFileId),
    index('idx_staging_review_draft_kind').on(table.draftId, table.itemKind, table.decisionStatus),
  ]
);

// ============================================================================
// PHASE 8.1: QUESTION SOURCE TRIAGE (ADDITIVE PRE-EXTRACTION AUDIT STATE)
// ============================================================================

export const questionSourceTriage = sqliteTable(
  'question_source_triage',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id')
      .notNull()
      .references(() => driveDiscoveryScans.id, { onDelete: 'cascade' }),
    driveFileId: text('drive_file_id').notNull(),
    triageStatus: text('triage_status', {
      enum: [
        'pending_triage',
        'approved_for_extraction',
        'approved_for_qroc',
        'excluded_external_paces',
        'excluded_lecture_false_positive',
        'excluded_no_answer_key',
        'needs_ocr',
      ],
    })
      .notNull()
      .default('pending_triage'),
    targetModuleCode: text('target_module_code'),
    notes: text('notes').notNull().default(''),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    lastExtractedAt: text('last_extracted_at'),
    lastExtractionJobId: text('last_extraction_job_id'),
    extractedQuestionsInserted: integer('extracted_questions_inserted').notNull().default(0),
    extractedDuplicatesSkipped: integer('extracted_duplicates_skipped').notNull().default(0),
    extractedNeedsKeyCount: integer('extracted_needs_key_count').notNull().default(0),
    lastExtractionError: text('last_extraction_error').notNull().default(''),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_qsource_triage_scan_file').on(table.scanId, table.driveFileId),
    index('idx_qsource_triage_scan_status').on(table.scanId, table.triageStatus),
  ]
);

// ============================================================================
// STUDY STUDIO V1 (ADDITIVE: USER SOURCES & CACHED GENERATED ARTIFACTS)
// ============================================================================

export const studySources = sqliteTable(
  'study_sources',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    moduleName: text('module_name'),
    sourceHash: text('source_hash').notNull(),
    extractedText: text('extracted_text').notNull(),
    sourceType: text('source_type', { enum: ['pdf', 'text'] })
      .notNull()
      .default('text'),
    resourceId: text('resource_id'),
    pageCount: integer('page_count'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_study_sources_user_hash').on(table.userId, table.sourceHash),
    index('idx_study_sources_user_created').on(table.userId, table.createdAt),
  ]
);

export const revisionPdfCache = sqliteTable(
  'revision_pdf_cache',
  {
    resourceId: text('resource_id')
      .primaryKey()
      .references(() => revisionResources.id, { onDelete: 'cascade' }),
    driveFileId: text('drive_file_id').notNull(),
    extractedText: text('extracted_text').notNull(),
    charCount: integer('char_count').notNull(),
    pageCount: integer('page_count').notNull().default(0),
    extractedAt: text('extracted_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_revision_pdf_cache_drive_file').on(table.driveFileId),
  ]
);

export const studyArtifacts = sqliteTable(
  'study_artifacts',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => studySources.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['mindmap', 'flashcards', 'quiz', 'summary'] }).notNull(),
    language: text('language', { enum: ['fr', 'ar', 'en', 'mix'] }).notNull().default('fr'),
    payloadJson: text('payload_json').notNull(),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_study_artifacts_source_type_lang').on(table.sourceId, table.type, table.language),
    index('idx_study_artifacts_source').on(table.sourceId),
  ]
);

// ============================================================================
// CONTACT & SUPPORT MESSAGES
// ============================================================================

export const contactMessages = sqliteTable(
  'contact_messages',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    email: text('email').notNull(),
    subject: text('subject').notNull(),
    message: text('message').notNull(),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_contact_messages_created_at').on(table.createdAt),
    index('idx_contact_messages_email').on(table.email),
  ]
);

// ============================================================================
// RÉVISION HUB (PHASE 1: ADDITIVE DRIVE-BACKED RESOURCES, PROGRESS & ERROR BANK)
// ============================================================================

export const revisionResources = sqliteTable(
  'revision_resources',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['cours', 'td', 'tp', 'exam', 'qcm_bank'] }).notNull(),
    title: text('title').notNull(),
    chapterOrder: integer('chapter_order').notNull().default(0),
    examYear: integer('exam_year'),
    sessionType: text('session_type', { enum: ['normale', 'rattrapage'] }),
    fileUrl: text('file_url').notNull(),
    previewUrl: text('preview_url'),
    downloadUrl: text('download_url'),
    correctionUrl: text('correction_url'),
    fileFormat: text('file_format', { enum: ['pdf', 'pptx', 'docx', 'html', 'other'] })
      .notNull()
      .default('pdf'),
    fileSizeMb: real('file_size_mb'),
    isScanned: integer('is_scanned', { mode: 'boolean' }).notNull().default(false),
    isExternalShared: integer('is_external_shared', { mode: 'boolean' }).notNull().default(false),
    summaryMd: text('summary_md'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_revision_resources_module_type_order').on(
      table.moduleId,
      table.type,
      table.chapterOrder
    ),
    index('idx_revision_resources_module_published').on(table.moduleId, table.isPublished),
  ]
);

export const userResourceProgress = sqliteTable(
  'user_resource_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    resourceId: text('resource_id')
      .notNull()
      .references(() => revisionResources.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['todo', 'done'] })
      .notNull()
      .default('todo'),
    lastOpenedAt: text('last_opened_at'),
    completedAt: text('completed_at'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.resourceId] }),
    index('idx_user_resource_progress_resource').on(table.resourceId),
  ]
);

export const userQuestionState = sqliteTable(
  'user_question_state',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    wrongCount: integer('wrong_count').notNull().default(0),
    correctCount: integer('correct_count').notNull().default(0),
    isBookmarked: integer('is_bookmarked', { mode: 'boolean' }).notNull().default(false),
    lastAttemptAt: text('last_attempt_at'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.questionId] }),
    index('idx_user_question_state_user_wrong').on(table.userId, table.wrongCount),
    index('idx_user_question_state_user_bookmarked').on(table.userId, table.isBookmarked),
  ]
);

// ============================================================================
// SUBSCRIPTIONS & PRO REQUESTS (ADDITIVE)
// ============================================================================

export const subscriptionRequests = sqliteTable(
  'subscription_requests',
  {
    id: text('id').primaryKey(),
    referenceCode: text('reference_code').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    contactChannel: text('contact_channel', {
      enum: ['telegram', 'email', 'phone', 'other'],
    }).notNull(),
    contactHandle: text('contact_handle').notNull(),
    requestedDuration: text('requested_duration'),
    message: text('message'),
    status: text('status', {
      enum: ['pending', 'approved', 'rejected', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    adminNote: text('admin_note'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_subscription_requests_user_status').on(table.userId, table.status),
    index('idx_subscription_requests_status_created').on(table.status, table.createdAt),
  ]
);

// ============================================================================
// STUDIO CHAPTER PUBLICATIONS (ADDITIVE: QUIZ QCM & RÉSUMÉ -> RÉVISION HUB)
// ============================================================================

export const studioChapterPublications = sqliteTable(
  'studio_chapter_publications',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id'),
    resourceId: text('resource_id')
      .notNull()
      .references(() => revisionResources.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['quiz', 'summary'] }).notNull(),
    language: text('language', { enum: ['mix', 'fr', 'ar', 'en'] }).notNull(),
    publishedCount: integer('published_count').notNull().default(0),
    summaryMarkdown: text('summary_markdown'),
    publishedBy: text('published_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_studio_chapter_pub_resource').on(table.resourceId),
    index('idx_studio_chapter_pub_artifact').on(table.artifactId),
  ]
);

export const chapterPublishedSummaries = sqliteTable('chapter_published_summaries', {
  resourceId: text('resource_id')
    .primaryKey()
    .references(() => revisionResources.id, { onDelete: 'cascade' }),
  publicationId: text('publication_id').references(() => studioChapterPublications.id, {
    onDelete: 'set null',
  }),
  artifactId: text('artifact_id'),
  language: text('language', { enum: ['mix', 'fr', 'ar', 'en'] }).notNull(),
  title: text('title').notNull(),
  summaryMarkdown: text('summary_markdown').notNull(),
  payloadJson: text('payload_json'),
  publishedBy: text('published_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});

export const studioPublishedQuestions = sqliteTable(
  'studio_published_questions',
  {
    id: text('id').primaryKey(),
    publicationId: text('publication_id')
      .notNull()
      .references(() => studioChapterPublications.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    resourceId: text('resource_id')
      .notNull()
      .references(() => revisionResources.id, { onDelete: 'cascade' }),
    itemIndex: integer('item_index').notNull(),
    itemHash: text('item_hash').notNull(),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_studio_pub_q_resource_hash').on(table.resourceId, table.itemHash),
    uniqueIndex('uq_studio_pub_q_question').on(table.questionId),
    index('idx_studio_pub_q_publication').on(table.publicationId),
  ]
);



