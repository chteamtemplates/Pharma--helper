import { sql } from 'drizzle-orm';
import {
  integer,
  real,
  sqliteTable,
  text,
  index,
  uniqueIndex,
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
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_users_username').on(table.username),
    index('idx_users_role').on(table.role),
    index('idx_users_study_year').on(table.studyYear),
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

export const modules = sqliteTable(
  'modules',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    studyYear: integer('study_year').notNull(),
    semester: integer('semester').notNull().default(1),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    descriptionFr: text('description_fr').notNull().default(''),
    descriptionAr: text('description_ar').notNull().default(''),
    coefficient: real('coefficient').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    isDemoSeed: integer('is_demo_seed', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('idx_modules_year_sort').on(table.studyYear, table.sortOrder),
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
    slug: text('slug').notNull(),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    summaryFr: text('summary_fr').notNull().default(''),
    summaryAr: text('summary_ar').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    isDemoSeed: integer('is_demo_seed', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_chapters_module_slug').on(table.moduleId, table.slug),
    index('idx_chapters_module_sort').on(table.moduleId, table.sortOrder),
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

export const questions = sqliteTable(
  'questions',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    questionType: text('question_type', { enum: ['QCS', 'QCM'] }).notNull(),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }).notNull().default('strict'),
    language: text('language', { enum: ['fr', 'ar'] }).notNull().default('fr'),
    stem: text('stem').notNull(),
    explanation: text('explanation').notNull().default(''),
    difficulty: integer('difficulty').notNull().default(3),
    sourceDocumentId: text('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    sourcePage: integer('source_page'),
    sourceQuestionRef: text('source_question_ref'),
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
    universityId: text('university_id').references(() => universities.id, { onDelete: 'set null' }),
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    academicYear: text('academic_year'),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    scoringMode: text('scoring_mode', { enum: ['strict', 'partial'] }).notNull().default('strict'),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_exam_sets_module').on(table.moduleId)]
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
    titleFr: text('title_fr').notNull(),
    titleAr: text('title_ar').notNull(),
    questionCount: integer('question_count').notNull().default(20),
    durationMinutes: integer('duration_minutes').notNull().default(30),
    configJson: text('config_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_exam_templates_module').on(table.moduleId)]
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
    isFlagged: integer('is_flagged', { mode: 'boolean' }).notNull().default(false),
    isCorrect: integer('is_correct', { mode: 'boolean' }),
    earnedScore: real('earned_score'),
    answeredAt: text('answered_at'),
  },
  (table) => [
    uniqueIndex('uq_attempt_items_attempt_question').on(table.attemptId, table.questionId),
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
    isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_decks_module').on(table.moduleId)]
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
    sourceDocumentId: text('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_flashcards_deck').on(table.deckId)]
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
  },
  (table) => [index('idx_review_logs_user_date').on(table.userId, table.reviewedAt)]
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
    consecutiveCorrect: integer('consecutive_correct').notNull().default(0),
    nextReviewAt: text('next_review_at'),
    lastMissedAt: text('last_missed_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('uq_mistake_entries_user_q').on(table.userId, table.questionId),
    index('idx_mistake_entries_user_status').on(table.userId, table.status),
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
    stage: text('stage', {
      enum: ['collect', 'deduplicate', 'classify', 'extract', 'ocr', 'parse', 'stage'],
    }).notNull(),
    status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] })
      .notNull()
      .default('queued'),
    summaryJson: text('summary_json').notNull().default('{}'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    completedAt: text('completed_at'),
  },
  (table) => [index('idx_ingestion_jobs_status').on(table.status)]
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
    createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('idx_reports_status').on(table.status)]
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
  ]
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: text('updated_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});
