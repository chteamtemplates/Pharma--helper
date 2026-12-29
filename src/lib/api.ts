import type { DriveLinkTestStatus } from './driveYearLinks';
import type { ManifestReversibilityAudit } from './stagingStats';
import type {
  QaAuditRecord,
  QaAuditStatus,
  SourcePageCropRect,
} from './questionCropAndAuditHelpers';

export type { QaAuditRecord, QaAuditStatus, SourcePageCropRect };
export {
  QUESTION_SOURCE_TRIAGE_STATUSES,
  type AutoTriageAndExtractResponseDto,
  type AutoTriageOutcomeDto,
  type ExtractedSourceFileResultDto,
  type QrocRescueAndExtractResponseDto,
  type QuestionSourceCueFilter,
  type QuestionSourceItemDto,
  type QuestionSourcesResponseDto,
  type QuestionSourceTriageStatus,
  type QuestionSourceTriageSummaryDto,
} from './questionSourceTriageHelpers';
export type { DriveLinkTestStatus, ManifestReversibilityAudit };

export type UserRole = 'student' | 'moderator' | 'admin';
export type UserPlan = 'free' | 'pro';

export interface StudentDriveYearLinkItem {
  studyYear: 1 | 2 | 3 | 4 | 5 | 6;
  isAvailable: boolean;
  folderUrl: string | null;
  noteFr: string;
  noteAr: string;
  status: 'enabled' | 'disabled' | 'unconfigured';
}

export interface AdminDriveYearLinkItem {
  studyYear: 1 | 2 | 3 | 4 | 5 | 6;
  folderUrl: string | null;
  isEnabled: boolean;
  noteFr: string;
  noteAr: string;
  lastTestedAt: string | null;
  lastTestStatus: DriveLinkTestStatus;
  lastTestHttpStatus: number | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface DriveLinkDiagnosticResult {
  studyYear: 1 | 2 | 3 | 4 | 5 | 6;
  status: DriveLinkTestStatus;
  httpStatus: number | null;
  redirectHost: string | null;
  testedAt: string;
  isDiagnosticOnly: true;
  savedRecordUpdated: boolean;
}

export interface ApiUser {
  id: string;
  username: string;
  email: string | null;
  fullName: string;
  role: UserRole;
  permissions: string[];
  studyYear: number;
  universityId: string | null;
  preferredLocale: 'fr' | 'ar';
  preferredTheme: 'light' | 'dark' | 'system';
  preferredTimezone?: string | null;
  plan?: UserPlan;
  tier?: UserPlan;
  isPro?: boolean;
  isAdmin?: boolean;
  proExpiresAt?: string | null;
  proActivatedAt?: string | null;
  dailyAiUsed?: number;
  usedToday?: number;
  dailyAiLimit?: number | null;
  dailyLimit?: number | null;
  remainingToday?: number | null;
  resetsAt?: string;
  isActive: boolean;
  createdAt: string;
}

export interface SubscriptionRequestItem {
  id: string;
  referenceCode: string;
  userId: string;
  contactChannel: 'telegram' | 'email' | 'phone' | 'other';
  contactHandle: string;
  requestedDuration: string | null;
  message: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  adminNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionStatusResponse {
  tier: UserPlan;
  isPro: boolean;
  isAdmin: boolean;
  proExpiresAt: string | null;
  proActivatedAt: string | null;
  dailyLimit: number | null;
  usedToday: number;
  remainingToday: number | null;
  resetsAt: string;
  pendingRequest: SubscriptionRequestItem | null;
  latestRequest: SubscriptionRequestItem | null;
}

export interface AdminSubscriptionRequestItem extends SubscriptionRequestItem {
  username: string;
  email: string | null;
  fullName: string;
  planTier: UserPlan;
  proExpiresAt: string | null;
}

export interface AdminUserPlanItem {
  id: string;
  username: string;
  email: string | null;
  fullName: string;
  role: string;
  planTier: UserPlan;
  isPro: boolean;
  proExpiresAt: string | null;
  proActivatedAt: string | null;
  proNotes: string | null;
  createdAt: string;
}

export interface UniversityItem {
  id: string;
  code: string;
  nameFr: string;
  nameAr: string;
  city: string;
}

export type VerificationStatus = 'draft' | 'in_review' | 'verified' | 'rejected';

export interface CurriculumResourceItem {
  id: string;
  moduleId: string;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  resourceKind: 'reference' | 'exercise';
  title: string;
  titleAr: string;
  driveFileId: string;
  originalFilename: string;
  promoLabel: string | null;
  webViewLink: string | null;
  curationNote: string;
  sortOrder: number;
  isActive: boolean;
}

export interface ChapterItem {
  id: string;
  moduleId: string;
  parentChapterId: string | null;
  slug: string;
  officialCode: string | null;
  titleFr: string;
  titleAr: string;
  summaryFr: string;
  summaryAr: string;
  sortOrder: number;
  sourceReference: string;
  sourceDocumentId: string | null;
  verificationStatus: VerificationStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string;
  importBatchId: string | null;
  chapterKind?: 'parent' | 'lecture' | 'subsection';
  qualityFlags?: string[];
  provenance?: Record<string, unknown>;
  sourceStagingChapterId?: string | null;
  isDemoSeed: boolean;
  isActive: boolean;
  subchapters?: ChapterItem[];
}

export type SemesterStatus = 's1' | 's2' | 'annual' | 'unconfirmed';

export interface ModuleItem {
  id: string;
  code: string;
  officialName: string;
  officialCode: string | null;
  studyYear: number;
  semester: number | null;
  semesterStatus?: SemesterStatus;
  semesterEvidenceNote?: string;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number | null;
  sortOrder: number;
  universityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  sourceReference: string;
  sourceUrl: string | null;
  sourceDocumentId: string | null;
  verificationStatus: VerificationStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string;
  importBatchId: string | null;
  sourceDraftId?: string | null;
  sourceManifestNote?: string;
  promoOrigins?: string[];
  isDemoSeed: boolean;
  isActive: boolean;
  chapters: ChapterItem[];
  resources?: CurriculumResourceItem[];
  subchaptersCount?: number;
}

export interface CurriculumImportPreviewItem {
  rowIndex: number;
  status: 'valid' | 'duplicate' | 'invalid';
  duplicateReason?: 'existing_database' | 'duplicate_in_batch';
  errors: string[];
  universityCode: string | null;
  studyYear: number | null;
  semester: number | null;
  moduleCode: string;
  officialCode: string | null;
  officialName: string;
  titleFr: string;
  titleAr: string;
  coefficient: number | null;
  chapterSlug: string | null;
  chapterTitle: string | null;
  subchapterSlug: string | null;
  subchapterTitle: string | null;
  sourceReference: string;
}

export interface CurriculumImportPreviewResult {
  format: 'csv' | 'json';
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  summary: {
    newModulesCount: number;
    newChaptersCount: number;
    newSubchaptersCount: number;
  };
  items: CurriculumImportPreviewItem[];
}

export interface CurriculumImportBatchItem {
  id: string;
  format: 'csv' | 'json';
  sourceReference: string;
  sourceUrl: string | null;
  universityId: string | null;
  status: 'applied' | 'rolled_back';
  totalRows: number;
  createdModulesCount: number;
  createdChaptersCount: number;
  createdSubchaptersCount: number;
  createdBy: string | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  rollbackReason: string;
  createdAt: string;
}

export interface CurriculumImportApplyResult extends CurriculumImportPreviewResult {
  batch: CurriculumImportBatchItem;
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadataJson: string;
  createdAt: string;
}

export type OptionLabel = 'A' | 'B' | 'C' | 'D' | 'E';
export type QuestionType = 'QCS' | 'QCM' | 'QROC';
export type QuestionFormatFilter = 'all' | 'QCM_QCS' | 'QCS' | 'QCM' | 'QROC';
export type PracticeCorrigeFilter = 'all' | 'official_only' | 'sans_corrige_only';
export type QrocSelfGradeScore = 0 | 0.5 | 1;
export type QuestionStatus = 'draft' | 'in_review' | 'published' | 'flagged' | 'retired';
export type ScoringMode = 'strict' | 'partial';

export interface AiSolveResponse {
  questionId: string;
  solution: string;
  cached: boolean;
  updatedAt: string;
  hasOfficialCorrige: boolean;
  groundedResourcesCount: number;
  groundedDocumentsCount: number;
  groundedExamplesCount: number;
  model: string;
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiChatResponse {
  questionId: string;
  reply: string;
  model: string;
  groundedResourcesCount: number;
  groundedDocumentsCount: number;
}

export async function solveQuestionWithAi(
  questionId: string,
  payload?: {
    studentAttempt?: string | null;
    studentAttemptImageDataUrl?: string | null;
  }
): Promise<AiSolveResponse> {
  return apiFetch<AiSolveResponse>(`/api/questions/${questionId}/ai-solve`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  });
}

export async function askQuestionAiChat(
  questionId: string,
  payload: {
    message: string;
    history?: AiChatMessage[];
    canonicalSolution?: string | null;
    studentAttempt?: string | null;
  }
): Promise<AiChatResponse> {
  return apiFetch<AiChatResponse>(`/api/questions/${questionId}/ai-chat`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface QrocRevealResponse {
  questionId: string;
  modelAnswer: string;
  keywords: string[];
  explanation: string;
  hasOfficialCorrige?: boolean;
  aiSolution?: string | null;
  aiSolutionUpdatedAt?: string | null;
}

export interface StudentQuestionOption {
  label: OptionLabel;
  optionText: string;
  sortOrder: number;
}

export interface StudentQuestionItem {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  questionType: QuestionType;
  scoringMode: ScoringMode;
  language: 'fr' | 'ar';
  stem: string;
  imageUrl?: string | null;
  attachedImageUrl?: string | null;
  secondaryImageUrl?: string | null;
  sourcePageImageId?: string | null;
  sourcePageNumber?: number | null;
  sourceDriveFileId?: string | null;
  sourceSecondaryPageImageId?: string | null;
  sourcePageCrop?: SourcePageCropRect | null;
  difficulty: number;
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  version: number;
  hasOfficialCorrige?: boolean;
  aiSolution?: string | null;
  aiSolutionUpdatedAt?: string | null;
  isBookmarked: boolean;
  mistakeStatus: 'open' | 'learning' | 'mastered' | null;
  options: StudentQuestionOption[];
}

export interface PracticeAttemptSummary {
  id: string;
  mode: 'practice';
  status: 'in_progress' | 'submitted' | 'expired';
  startedAt: string;
  submittedAt: string | null;
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  earnedPoints: number;
  scorePercent: number | null;
}

export interface PracticeAttemptItem {
  id: string;
  question: StudentQuestionItem;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  isFlagged: boolean;
  answeredAt: string | null;
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  modelAnswer?: string;
  keywords?: string[];
  explanation?: string;
}

export interface PracticeAttemptDetail {
  attempt: PracticeAttemptSummary;
  items: PracticeAttemptItem[];
}

export interface SubmitAnswerResponse {
  attempt: PracticeAttemptSummary;
  itemId: string;
  questionId: string;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  correctLabels: OptionLabel[];
  modelAnswer?: string;
  keywords?: string[];
  isCorrect: boolean;
  earnedScore: number;
  explanation: string;
}

export interface StaffQuestionOption {
  id: string;
  label: OptionLabel;
  optionText: string;
  isCorrect: boolean;
  sortOrder: number;
}

export interface StaffQuestionItem {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  questionType: QuestionType;
  scoringMode: ScoringMode;
  language: 'fr' | 'ar';
  stem: string;
  explanation: string;
  modelAnswer: string;
  keywords: string[];
  difficulty: number;
  sourceDocumentId: string | null;
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  imageUrl?: string | null;
  attachedImageUrl?: string | null;
  secondaryImageUrl?: string | null;
  sourcePageImageId?: string | null;
  sourcePageNumber?: number | null;
  sourceDriveFileId?: string | null;
  sourceSecondaryPageImageId?: string | null;
  sourcePageCrop?: SourcePageCropRect | null;
  qaAudit?: QaAuditRecord | null;
  hasOfficialCorrige?: boolean;
  aiSolution?: string | null;
  aiSolutionUpdatedAt?: string | null;
  contentHash: string | null;
  status: QuestionStatus;
  version: number;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  options: StaffQuestionOption[];
}

export type AnswerKeyStatusFilter =
  | 'all'
  | 'verified'
  | 'needs_verification'
  | 'missing_diagram'
  | 'sans_corrige'
  | 'official_only';

export interface StaffFilteredCounts {
  total: number;
  verified: number;
  verifiedMissingDiagram?: number;
  needsVerification: number;
  missingDiagram?: number;
  sansCorrige?: number;
  officialOnly?: number;
}

export interface StaffQueueStats {
  reviewQueueCount: number;
  draftCount: number;
  inReviewCount: number;
  inReviewVerifiedCount: number;
  inReviewVerifiedMissingDiagramCount?: number;
  inReviewUnscopedGridCount?: number;
  inReviewNeedsKeyCount: number;
  inReviewMissingDiagramCount?: number;
  flaggedCount: number;
  publishedCount: number;
  publishedOfficialCount?: number;
  publishedSansCorrigeCount?: number;
}

export interface BulkPublishVerifiedResult {
  publishedCount: number;
  blockedNeedsVerificationCount: number;
  blockedMissingDiagramCount?: number;
  blockedUnscopedGridCount?: number;
  stats: StaffQueueStats;
}

export interface PublishSansCorrigeResult {
  misalignedClearedCount: number;
  promotedCount: number;
  skippedMissingDiagramCount: number;
  skippedVerifiedCount: number;
  stats: StaffQueueStats;
}

export interface ImportPreviewItem {
  rowIndex: number;
  status: 'valid' | 'duplicate' | 'invalid';
  duplicateReason?: 'existing_database' | 'duplicate_in_batch';
  errors: string[];
  moduleCode?: string;
  chapterSlug?: string | null;
  questionType?: QuestionType;
  scoringMode?: ScoringMode;
  language?: 'fr' | 'ar';
  stem?: string;
  modelAnswer?: string;
  keywords?: string[];
  difficulty?: number;
  sourceQuestionRef?: string | null;
  sourcePage?: number | null;
  contentHash?: string;
}

export interface ImportPreviewResult {
  format: 'csv' | 'json';
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  items: ImportPreviewItem[];
}

export interface ImportCommitResult extends ImportPreviewResult {
  jobId: string;
  importedCount: number;
  importedQuestionIds: string[];
  publishedCount: 0;
}

export interface DifficultyDistribution {
  easy: number;
  medium: number;
  hard: number;
}

export interface ExamSetSummary {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus?: SemesterStatus;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  universityId: string | null;
  effectiveUniversityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  titleFr: string;
  titleAr: string;
  academicYear: string | null;
  durationMinutes: number;
  scoringMode: ScoringMode;
  instructionsFr: string;
  instructionsAr: string;
  isPublished: boolean;
  questionCount: number;
  questionIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ExamTemplateItem {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus?: SemesterStatus;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  universityId: string | null;
  effectiveUniversityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  titleFr: string;
  titleAr: string;
  questionCount: number;
  availablePublishedCount: number;
  durationMinutes: number;
  scoringMode: ScoringMode;
  questionType: QuestionFormatFilter;
  difficultyDistribution: DifficultyDistribution;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RandomExamPoolPreview {
  totalMatching: number;
  easyCount: number;
  mediumCount: number;
  hardCount: number;
}

export interface ChapterPerformanceItem {
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  earnedPoints: number;
  accuracyPercent: number;
}

export interface ExamAttemptSummary {
  id: string;
  mode: 'exam_set' | 'exam_template';
  examSetId: string | null;
  examTemplateId: string | null;
  titleFr: string;
  titleAr: string;
  moduleId: string | null;
  moduleCode: string | null;
  studyYear: number | null;
  academicYear: string | null;
  scoringMode: ScoringMode;
  durationMinutes: number;
  status: 'in_progress' | 'submitted' | 'expired';
  startedAt: string;
  deadlineAt: string;
  serverNow: string;
  remainingSeconds: number;
  submittedAt: string | null;
  timeSpentSeconds: number;
  totalQuestions: number;
  answeredCount: number;
  flaggedCount: number;
  correctCount: number | null;
  incorrectCount: number | null;
  unansweredCount: number | null;
  earnedPoints: number | null;
  scorePercent: number | null;
}

export interface ExamAttemptItem {
  id: string;
  sortOrder: number;
  question: StudentQuestionItem;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  isFlagged: boolean;
  answeredAt: string | null;
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  modelAnswer?: string;
  keywords?: string[];
  explanation?: string;
}

export interface ExamAttemptDetail {
  attempt: ExamAttemptSummary;
  items: ExamAttemptItem[];
  chapterBreakdown: ChapterPerformanceItem[];
}

export interface ExamAutosaveResult {
  attemptId: string;
  questionId: string;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  isFlagged: boolean;
  savedAt: string;
  serverNow: string;
  remainingSeconds: number;
  answeredCount: number;
  flaggedCount: number;
}

export interface FsrsRatingPreviewItem {
  rating: 1 | 2 | 3 | 4;
  label: 'again' | 'hard' | 'good' | 'easy';
  dueAt: string;
  scheduledDays: number;
  intervalMinutes: number;
  state: number;
}

export interface CardStateItem {
  dueAt: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: number;
  stateLabel: 'new' | 'learning' | 'review' | 'relearning';
  lastReviewAt: string | null;
  isDue: boolean;
}

export interface DeckItem {
  id: string;
  moduleId: string | null;
  moduleCode: string | null;
  moduleTitleFr: string | null;
  moduleTitleAr: string | null;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  ownerUserId: string | null;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  isPublic: boolean;
  isOfficial: boolean;
  canEdit: boolean;
  cardCount: number;
  dueCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FlashcardItem {
  id: string;
  deckId: string;
  deckTitleFr: string;
  deckTitleAr: string;
  isOfficialDeck: boolean;
  canEdit: boolean;
  frontText: string;
  backText: string;
  hints: string;
  moduleId: string | null;
  moduleCode: string | null;
  moduleTitleFr: string | null;
  moduleTitleAr: string | null;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  sourceQuestionId: string | null;
  sourceDocumentId: string | null;
  language: 'fr' | 'ar';
  createdAt: string;
  updatedAt: string;
  cardState: CardStateItem;
  ratingPreviews: FsrsRatingPreviewItem[];
}

export interface ReviewHistoryEntry {
  id: string;
  flashcardId: string;
  rating: number;
  ratingLabel: 'again' | 'hard' | 'good' | 'easy';
  reviewedAt: string;
  elapsedDays: number;
  scheduledDays: number;
  stateBefore: number;
  stateAfter: number;
  stabilityAfter: number;
  difficultyAfter: number;
  dueAfter: string | null;
}

export interface MistakeNotebookEntry {
  id: string;
  questionId: string;
  status: 'open' | 'learning' | 'mastered';
  wrongCount: number;
  consecutiveCorrect: number;
  notes: string;
  nextReviewAt: string | null;
  lastMissedAt: string;
  lastReviewedAt: string | null;
  masteredAt: string | null;
  updatedAt: string;
  question: {
    id: string;
    moduleId: string;
    moduleCode: string;
    moduleTitleFr: string;
    moduleTitleAr: string;
    chapterId: string | null;
    chapterTitleFr: string | null;
    chapterTitleAr: string | null;
    questionType: QuestionType;
    scoringMode: ScoringMode;
    stem: string;
    imageUrl?: string | null;
    attachedImageUrl?: string | null;
    secondaryImageUrl?: string | null;
    sourcePageImageId?: string | null;
    sourcePageNumber?: number | null;
    sourceDriveFileId?: string | null;
    sourceSecondaryPageImageId?: string | null;
    sourcePageCrop?: SourcePageCropRect | null;
    difficulty: number;
    language: 'fr' | 'ar';
    hasOfficialCorrige?: boolean;
    aiSolution?: string | null;
    aiSolutionUpdatedAt?: string | null;
    options: Array<{ label: OptionLabel; optionText: string; sortOrder: number }>;
  };
}

export type RevisionItemKind =
  | 'flashcard'
  | 'mistake_question'
  | 'weak_chapter_question'
  | 'exam_priority_question';

export interface RevisionSessionItem {
  id: string;
  sortOrder: number;
  itemKind: RevisionItemKind;
  completedAt: string | null;
  rating: number | null;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  modelAnswer?: string;
  keywords?: string[];
  explanation?: string;
  flashcard?: FlashcardItem;
  question?: MistakeNotebookEntry['question'];
}

export interface RevisionSessionDetail {
  id: string;
  durationMinutes: 10 | 20 | 40;
  status: 'in_progress' | 'completed';
  targetItemCount: number;
  completedItemCount: number;
  totalItems: number;
  startedAt: string;
  completedAt: string | null;
  countsByKind: Record<RevisionItemKind, number>;
  items: RevisionSessionItem[];
}

export interface LearningDashboardData {
  cardsDueToday: number;
  cardsDueNow: number;
  cardsReviewedToday: number;
  questionsAnsweredToday: number;
  dailyTarget: number;
  dailyProgressPercent: number;
  currentStreakDays: number;
  mistakesSummary: {
    open: number;
    learning: number;
    mastered: number;
    total: number;
  };
  upcomingSchedule: Array<{
    date: string;
    dueFlashcards: number;
    dueMistakes: number;
  }>;
  chapterProgress: Array<{
    chapterId: string;
    moduleCode: string;
    chapterTitleFr: string;
    chapterTitleAr: string;
    masteryPercent: number;
    sampleCount: number;
  }>;
  goals: Array<{
    id: string;
    moduleId: string | null;
    moduleCode: string | null;
    title: string;
    targetDate: string | null;
    dailyQuestionTarget: number;
  }>;
  activeRevisionSession: {
    id: string;
    durationMinutes: number;
    completedItemCount: number;
    totalItems: number;
    startedAt: string;
  } | null;
  revisionAvailability: {
    dueFlashcardsCount: number;
    dueMistakesCount: number;
    publishedQuestionsCount: number;
    totalAvailableCount: number;
    canStartSession: boolean;
  };
}

export type ReadinessBand = 'no_content' | 'needs_work' | 'developing' | 'ready';

export interface ReadinessBucketData {
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  isVirtualUnassigned: boolean;
  isEvaluated: boolean;
  publishedQuestionsCount: number;
  distinctPublishedAnswered: number;
  totalAnswerAttempts: number;
  lowConfidence: boolean;
  confidenceThreshold: number;
  posteriorMasteryPercent: number;
  readinessContributionPercent: number;
}

export interface ModuleReadinessItem {
  moduleId: string;
  moduleCode: string;
  studyYear: number;
  moduleTitleFr: string;
  moduleTitleAr: string;
  readinessPercent: number | null;
  band: ReadinessBand;
  lowConfidence: boolean;
  confidenceThreshold: number;
  hasExamData: boolean;
  usedModuleLevelFallback: boolean;
  weightsApplied: {
    masteryPercent: number;
    coveragePercent: number;
    examPercent: number;
  };
  chapterMasteryPercent: number;
  questionCoveragePercent: number;
  examPerformancePercent: number | null;
  distinctPublishedAnswered: number;
  totalPublishedQuestions: number;
  totalAnswerAttempts: number;
  examAttemptsCount: number;
  buckets: ReadinessBucketData[];
}

export interface StudentAnalyticsData {
  generatedAt: string;
  timezone: {
    iana: string;
    source: 'query' | 'profile' | 'default_utc';
  };
  methodology: {
    accuracyFormula: string;
    fullCreditDefinition: string;
    chapterPrior: string;
    chapterConfidenceThreshold: number;
    moduleConfidenceThreshold: number;
    readinessWeightsWithExam: { mastery: number; coverage: number; exam: number };
    readinessWeightsNoExam: { mastery: number; coverage: number };
    readinessBands: { needsWorkBelow: number; developingBelow: number; readyAtOrAbove: number };
    limitations: string[];
  };
  overview: {
    overallAccuracyPercent: number | null;
    fullCreditRatePercent: number | null;
    totalAnswerAttempts: number;
    distinctQuestionsAnswered: number;
    fullCreditCount: number;
    partialCreditCount: number;
    zeroCreditCount: number;
    practiceSummary: {
      attemptsCount: number;
      completedCount: number;
      answeredItemsCount: number;
      meanAccuracyPercent: number | null;
      fullCreditRatePercent: number | null;
    };
    examSummary: {
      finishedExamsCount: number;
      meanScorePercent: number | null;
      bestScorePercent: number | null;
      latestScorePercent: number | null;
      latestDeltaPercent: number | null;
      totalTimeSpentSeconds: number;
      avgTimeSpentSeconds: number | null;
      answeredItemsAccuracyPercent: number | null;
    };
    retentionSummary: {
      cardsReviewedTotal: number;
      activeCardsCount: number;
      currentStreakDays: number;
      openMistakesCount: number;
      learningMistakesCount: number;
      masteredMistakesCount: number;
    };
    todayProgress: {
      localDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      totalActions: number;
      dailyTarget: number;
      progressPercent: number;
    };
    weeklyProgress: {
      isoWeek: string;
      weekStartDate: string;
      weekEndDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      activeDaysCount: number;
      examsCompleted: number;
    };
  };
  scoreTrends: {
    windowDays: number;
    dailySeries: Array<{
      date: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      accuracyPercent: number | null;
      fullCreditRatePercent: number | null;
    }>;
    weeklySeries: Array<{
      isoWeek: string;
      weekStartDate: string;
      weekEndDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      activeDaysCount: number;
      accuracyPercent: number | null;
      examsCount: number;
      examMeanScorePercent: number | null;
    }>;
    examTimeline: Array<{
      attemptId: string;
      titleFr: string;
      titleAr: string;
      moduleId: string | null;
      moduleCode: string | null;
      submittedAt: string;
      localDate: string;
      scorePercent: number;
      deltaFromPreviousPercent: number | null;
      timeSpentSeconds: number;
      scoringMode: 'strict' | 'partial';
      status: 'submitted' | 'expired';
    }>;
  };
  chapterMastery: Array<{
    chapterId: string;
    moduleId: string;
    moduleCode: string;
    moduleTitleFr: string;
    moduleTitleAr: string;
    chapterTitleFr: string;
    chapterTitleAr: string;
    publishedQuestionsCount: number;
    distinctQuestionsAnswered: number;
    totalAnswerAttempts: number;
    sampleCount: number;
    fullCreditCount: number;
    partialCreditCount: number;
    incorrectCount: number;
    alpha: number;
    beta: number;
    posteriorMasteryPercent: number;
    isEvaluated: boolean;
    lowConfidence: boolean;
    confidenceThreshold: number;
    recentTrendDeltaPercent: number | null;
  }>;
  moduleReadiness: ModuleReadinessItem[];
  examPerformance: {
    attempts: Array<{
      attemptId: string;
      mode: 'exam_set' | 'exam_template';
      titleFr: string;
      titleAr: string;
      moduleId: string | null;
      moduleCode: string | null;
      scoringMode: 'strict' | 'partial';
      status: 'submitted' | 'expired';
      startedAt: string;
      submittedAt: string;
      localDate: string;
      durationMinutes: number;
      timeSpentSeconds: number;
      totalQuestions: number;
      answeredCount: number;
      unansweredCount: number;
      correctCount: number;
      scorePercent: number;
      deltaFromPreviousPercent: number | null;
      deltaFromPreviousSameModulePercent: number | null;
      trendDirection: 'improved' | 'regressed' | 'steady' | 'baseline';
    }>;
    chapterPerformance: Array<{
      chapterId: string | null;
      moduleCode: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      isVirtualUnassigned: boolean;
      totalQuestions: number;
      answeredCount: number;
      correctCount: number;
      accuracyPercent: number;
    }>;
  };
  weaknessAnalysis: {
    weakestChapters: Array<{
      chapterId: string;
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      chapterTitleFr: string;
      chapterTitleAr: string;
      posteriorMasteryPercent: number;
      distinctQuestionsAnswered: number;
      totalAnswerAttempts: number;
      lowConfidence: boolean;
      openMistakesCount: number;
    }>;
    mostFrequentlyMissedQuestions: Array<{
      questionId: string;
      stem: string;
      questionType: QuestionType;
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      wrongCount: number;
      attemptsCount: number;
      missRatePercent: number | null;
      mistakeStatus: 'open' | 'learning' | 'mastered';
      consecutiveCorrect: number;
      lastMissedAt: string;
    }>;
    repeatedMistakes: Array<{
      questionId: string;
      stem: string;
      moduleId: string;
      moduleCode: string;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      wrongCount: number;
      mistakeStatus: 'open' | 'learning' | 'mastered';
      lastMissedAt: string;
    }>;
    topicsNeedingRevision: Array<{
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      moduleTitleFr: string;
      moduleTitleAr: string;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      reasonCode: 'low_mastery' | 'open_mistakes' | 'due_flashcards' | 'low_readiness';
      masteryPercent: number | null;
      openMistakesCount: number;
      dueFlashcardsCount: number;
      lowConfidence: boolean;
      recommendedAction: 'practice_chapter' | 'practice_incorrect' | 'revise_queue';
    }>;
  };
}

export interface AdminAnalyticsData {
  generatedAt: string;
  students: {
    totalRegisteredStudents: number;
    activeRegisteredStudents: number;
    activeStudentsLast7Days: number;
    activeStudentsLast30Days: number;
    byStudyYear: Array<{ studyYear: number; count: number }>;
  };
  questionsByStatus: {
    draft: number;
    in_review: number;
    published: number;
    flagged: number;
    retired: number;
    total: number;
    qcsCount: number;
    qcmCount: number;
    qrocCount?: number;
  };
  mostPracticedModules: Array<{
    moduleId: string;
    moduleCode: string;
    studyYear: number;
    titleFr: string;
    titleAr: string;
    publishedQuestionsCount: number;
    totalAttempts: number;
    distinctLearners: number;
    meanAccuracyPercent: number | null;
    fullCreditRatePercent: number | null;
  }>;
  aggregateQuestionPerformance: {
    totalPublishedQuestions: number;
    totalAnswerEvents: number;
    overallMeanAccuracyPercent: number | null;
    overallFullCreditRatePercent: number | null;
    finishedExamsCount: number;
    meanExamScorePercent: number | null;
    totalFlashcardReviews: number;
    hardestPublishedQuestions: Array<{
      questionId: string;
      moduleCode: string;
      questionType: QuestionType;
      difficulty: number;
      stem: string;
      attemptsCount: number;
      meanAccuracyPercent: number;
      fullCreditRatePercent: number;
    }>;
  };
  contentReviewActivity: {
    openReportsCount: number;
    resolvedReportsCount: number;
    actionsLast30Days: Array<{ action: string; count: number }>;
    dailySeriesLast14Days: Array<{
      date: string;
      publishedCount: number;
      reviewedCount: number;
      flaggedOrRetiredCount: number;
      importedCount: number;
    }>;
  };
}

export type ReportEntityType = 'question' | 'document' | 'chapter';
export type ReportStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type ExportDatasetName =
  | 'curriculum'
  | 'questions'
  | 'exams'
  | 'flashcards_official'
  | 'reports'
  | 'audit_logs'
  | 'users_summary';

export const ALL_EXPORT_DATASETS: ExportDatasetName[] = [
  'curriculum',
  'questions',
  'exams',
  'flashcards_official',
  'reports',
  'audit_logs',
  'users_summary',
];

export interface AdminUserActivityItem extends ApiUser {
  activeSessionsCount: number;
  lastSeenAt: string | null;
  attemptsCount: number;
  flashcardsReviewedCount: number;
  reportsSubmittedCount: number;
}

export interface AdminUserDetail {
  user: ApiUser;
  activity: {
    activeSessionsCount: number;
    lastSeenAt: string | null;
    lastLoginAt: string | null;
    attemptsCount: number;
    flashcardsReviewedCount: number;
    reportsSubmittedCount: number;
  };
  recentAuditLogs: AuditLogEntry[];
}

export interface StaffReportItem {
  id: string;
  entityType: ReportEntityType;
  entityId: string;
  reason: string;
  details: string;
  status: ReportStatus;
  handledBy: string | null;
  resolutionNote: string;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reporter: { id: string; username: string; fullName: string } | null;
  handler: { id: string; username: string; fullName: string; role: UserRole } | null;
  targetPreview: Record<string, unknown> | null;
}

export interface ReportsListResponse {
  reports: StaffReportItem[];
  counts: {
    open: number;
    in_review: number;
    resolved: number;
    dismissed: number;
    total: number;
  };
  staffAssignees: Array<{ id: string; username: string; fullName: string; role: UserRole }>;
}

export interface ContentGovernanceData {
  questionsByStatus: {
    draft: number;
    in_review: number;
    published: number;
    flagged: number;
    retired: number;
    total: number;
    qcsCount: number;
    qcmCount: number;
    qrocCount?: number;
  };
  pendingModeration: {
    inReviewQuestions: number;
    flaggedQuestions: number;
    openReports: number;
    inReviewReports: number;
    pendingIngestionItems: number;
  };
  documentsAndProvenance: {
    totalDocuments: number;
    totalSources: number;
    approvedSources: number;
    byStatus: Record<string, number>;
    byLicense: Record<string, number>;
    recentDocuments: Array<{
      id: string;
      title: string;
      language: string;
      pageCount: number;
      licenseStatus: string;
      status: string;
      createdAt: string;
      sourceName: string | null;
      sourceType: string | null;
      moduleCode: string | null;
    }>;
  };
  contentSeparation: {
    officialDecksCount: number;
    officialFlashcardsCount: number;
    personalDecksCount: number;
    personalFlashcardsCount: number;
  };
  exams: {
    publishedExamSets: number;
    draftExamSets: number;
    publishedTemplates: number;
    draftTemplates: number;
  };
  officialDecks: Array<{
    id: string;
    titleFr: string;
    titleAr: string;
    moduleCode: string | null;
    cardCount: number;
    updatedAt: string;
  }>;
}

export interface AuditLogSearchEntry extends AuditLogEntry {
  actorUsername: string | null;
  actorFullName: string | null;
  actorRole: UserRole | null;
  metadata: Record<string, unknown>;
}

export interface AuditLogSearchResult {
  logs: AuditLogSearchEntry[];
  totalCount: number;
  facets: {
    actions: string[];
    targetTypes: string[];
    actors: Array<{ id: string; username: string; fullName: string; role: UserRole }>;
  };
}

export interface BackupRecordItem {
  id: string;
  backupType?: 'sanitized';
  isSanitized?: boolean;
  suitableForFullRestore?: boolean;
  warningLabel?: string;
  filename: string;
  sizeBytes: number;
  sha256Hash: string;
  integrityOk: boolean;
  foreignKeysOk: boolean;
  walCheckpointMode: string;
  tablesCount: number;
  note: string;
  createdBy: string;
  creatorUsername: string | null;
  creatorFullName: string | null;
  createdAt: string;
  filePresent: boolean;
}

export interface FullBackupRecordItem {
  id: string;
  backupType: 'full-disaster-recovery';
  filename: string;
  sizeBytes: number;
  dbSha256: string;
  archiveSha256: string;
  integrityOk: boolean;
  foreignKeysOk: boolean;
  encryptionAlg: string;
  kdfAlg: string;
  walCheckpointMode: string;
  tablesCount: number;
  migrationsCount: number;
  storageFilesCount: number;
  storageTotalBytes: number;
  note: string;
  createdBy: string | null;
  creatorUsername: string | null;
  creatorFullName: string | null;
  lastVerifiedAt: string | null;
  createdAt: string;
  filePresent: boolean;
}

export interface FullBackupVerificationResult {
  valid: boolean;
  id: string;
  filename: string;
  verifiedAt: string;
  archiveSha256: string;
  dbSha256: string;
  tablesCount: number;
  migrationsCount: number;
  storageFilesCount: number;
  storageTotalBytes: number;
  warnings: string[];
}

export interface SystemHealthData {
  status: 'ok' | 'degraded';
  phase: number;
  timestamp: string;
  database: {
    provider?: 'turso' | 'local';
    driver: string;
    mode: string;
    target?: string;
    inMemory: boolean;
    walMode: string;
    synchronous: number;
    foreignKeysEnabled: boolean;
    busyTimeoutMs: number;
    sizeBytes: number | null;
    connectivity?: {
      ok: boolean;
      latencyMs: number;
      error: string | null;
    };
  };
  migrations: {
    appliedCount: number;
    availableCount: number;
    pendingCount: number;
    upToDate: boolean;
    applied: Array<{ name: string; appliedAt: string }>;
    pending: string[];
  };
  storage: {
    activeProvider?: 'turso' | 'local';
    driverMode: string;
    tursoConfigured: boolean;
    tursoVerified?: boolean;
    backupStorageWritable: boolean;
    backupsCount: number;
    verifiedBackupsCount: number;
    totalBackupBytes: number;
    fullBackupStorageWritable?: boolean;
    fullBackupsCount?: number;
    totalFullBackupBytes?: number;
  };
  application: {
    uptimeSeconds: number;
    nodeVersion: string;
    memoryRssMb: number;
    aiEnabled: boolean;
  };
  durableJobs?: {
    unboundedDurationEnabled: boolean;
    maxDurationMsDefault: number | null;
    counts: {
      total: number;
      queued: number;
      running: number;
      paused: number;
      completed: number;
      cancelled: number;
      failed: number;
    };
    pausedForRestartCount: number;
    pausedForOauthCount: number;
  };
  pendingReview: {
    inReviewQuestions: number;
    flaggedQuestions: number;
    openReports: number;
    inReviewReports: number;
    pendingIngestionItems: number;
    unpublishedExamSets: number;
  };
  failedIngestionJobs: Array<{
    id: string;
    stage: string;
    status: string;
    summary: Record<string, unknown>;
    createdAt: string;
    completedAt: string | null;
  }>;
  warnings: Array<{ code: string; severity: 'warning' | 'info'; detail: string }>;
}

export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export interface DevSessionCookieAttributes {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'None' | 'Lax';
  partitioned: boolean;
  path: string;
  maxAgeSeconds: number;
}

export interface DevAuthLoginDiagnostics {
  at: string;
  loginHttpStatus: number;
  cookieIssued: boolean;
  cookieAttributes: DevSessionCookieAttributes | null;
  sessionInsertedInDb: boolean;
  dbHostname?: string;
  requestOrigin: string | null;
  requestHost: string | null;
  forwardedHost: string | null;
  xForwardedProto: string | null;
  isHttpsRequest: boolean;
  errorCode: string | null;
  dbProvider?: string;
  dbMode?: string;
}

export interface DevAuthMeDiagnostics {
  at: string;
  meHttpStatus: number;
  requestOrigin: string | null;
  requestHost: string | null;
  forwardedHost: string | null;
  xForwardedProto: string | null;
  forwardedHeaderPresent: boolean;
  isHttpsRequest: boolean;
  phSessionCookiePresent: boolean;
  rawCookieHeaderHasPhSession: boolean;
  phSessionCookieCount: number;
  tokenLengthOk: boolean;
  cookieTokenLength: number | null;
  storedHashExists: boolean;
  storedHashLength: number | null;
  cookieDerivedHashExists: boolean;
  cookieDerivedHashLength: number | null;
  encodingType: string;
  hashEqualityResult: boolean | null;
  matchedCandidateIndex: number | null;
  sessionHashExistsInDb: boolean;
  sessionExpired: boolean | null;
  userFoundAndActive: boolean | null;
  authenticationSucceeded: boolean;
  failureReason: string;
  dbProvider: string;
  dbMode: string;
  dbHostname: string;
  databaseHostnameMatch: boolean | null;
  lastLoginSessionStillInDb: boolean | null;
  lastLoginSessionExpired: boolean | null;
  lastLoginTrace: DevAuthLoginDiagnostics | null;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly data?: Record<string, unknown>
  ) {
    super(message);
  }
}

type UnauthenticatedListener = () => void;

const unauthenticatedListeners = new Set<UnauthenticatedListener>();

export function subscribeUnauthenticatedResponse(listener: UnauthenticatedListener): () => void {
  unauthenticatedListeners.add(listener);
  return () => {
    unauthenticatedListeners.delete(listener);
  };
}

export function notifyUnauthenticatedResponse(): void {
  for (const listener of unauthenticatedListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors so original API rejection still propagates
    }
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    cache: init?.cache ?? 'no-store',
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }

  if (!res.ok) {
    const code = typeof data.code === 'string' ? data.code : undefined;
    if (res.status === 401 && code === 'UNAUTHENTICATED') {
      notifyUnauthenticatedResponse();
    }
    throw new ApiClientError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status,
      code,
      data
    );
  }

  return data as T;
}

export async function downloadAuthenticatedFile(url: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    let code: string | undefined;
    try {
      const json = (await res.json()) as { error?: string; code?: string };
      if (json.error) message = json.error;
      if (typeof json.code === 'string') code = json.code;
    } catch {
      // ignore non-json error body
    }
    if (res.status === 401 && code === 'UNAUTHENTICATED') {
      notifyUnauthenticatedResponse();
    }
    throw new ApiClientError(message, res.status, code);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export interface DriveDiscoveryServerDiagnostics {
  correlationId: string;
  expressJsonExecuted: boolean;
  jsonBodyParsed: boolean;
  contentTypeReceived: string | null;
  tokenReceived: boolean;
  tokenSource: 'body' | 'header_neutral' | 'header_legacy' | 'none';
  tokenAcceptedByValidation: boolean;
  driveReadonlyScopeChecked: boolean;
  hasDriveReadonlyScope: boolean | null;
  googleApiAttempted: 'none' | 'tokeninfo' | 'drive_about' | 'drive_folder';
  googleApiHttpStatus: number | null;
  googleErrorReason: string | null;
  googleErrorMessage: string | null;
  failedStage:
    | 'none'
    | 'server_body_not_parsed'
    | 'server_token_missing'
    | 'server_token_invalid_format'
    | 'server_invalid_folder_url'
    | 'google_token_insufficient_scope'
    | 'google_drive_api_about'
    | 'google_drive_api_folder'
    | 'server_network_error';
}

export interface DriveDiscoveryClientDiagnostics {
  correlationId: string;
  timestampIso: string;
  tokenManagerStatus: 'disconnected' | 'connected' | 'expired';
  tokenPresent: boolean;
  tokenExpired: boolean;
  contentTypeSent: string;
  requestBodyIncludesToken: boolean;
  httpStatus: number | null;
  failedStage:
    | 'none'
    | 'client_token_missing'
    | 'client_token_expired'
    | 'client_http_error'
    | 'client_network_error'
    | DriveDiscoveryServerDiagnostics['failedStage'];
  clientErrorMessage: string | null;
}

export interface DriveDiscoveryPreflightResult {
  ok: boolean;
  folderId: string | null;
  folderUrl: string;
  folderName: string | null;
  connectedGoogleEmail: string | null;
  apiEnabled: boolean;
  folderAccessible: boolean;
  blockerCode:
    | 'NONE'
    | 'TOKEN_MISSING_OR_EXPIRED'
    | 'INVALID_FOLDER_URL'
    | 'DRIVE_API_DISABLED'
    | 'INSUFFICIENT_SCOPE'
    | 'FOLDER_NOT_FOUND_OR_NO_ACCESS'
    | 'NOT_A_FOLDER'
    | 'GOOGLE_API_ERROR'
    | 'NETWORK_ERROR';
  message: string;
  googleHttpStatus?: number | null;
  googleErrorReason?: string | null;
  googleErrorMessage?: string | null;
  diagnostics?: DriveDiscoveryServerDiagnostics;
}

export type DriveDiscoveryScanStatus =
  | 'running'
  | 'paused'
  | 'cancelled'
  | 'completed'
  | 'failed';

export type DriveItemReviewStatus = 'unreviewed' | 'confirmed' | 'ignored' | 'needs_ocr';

export interface DriveItemReviewDecision {
  status: DriveItemReviewStatus;
  note?: string;
}

export interface DriveManualReviewDecisions {
  universityId?: string | null;
  sourceReference?: string;
  semesterOverrides?: Record<string, 1 | 2>;
  itemReviews?: Record<string, DriveItemReviewDecision>;
}

export interface WorkflowErrorRetryRecord {
  at: string;
  phase: string;
  targetId: string | null;
  targetPath: string | null;
  httpStatus: number | null;
  code: string;
  attempt: number;
  message: string;
  willRetry: boolean;
}

export interface WorkflowCheckpointDto {
  id: string;
  jobId: string;
  checkpointSeq: number;
  phase: string;
  status: string;
  currentFolderPath: string;
  currentFilePath: string;
  progressCounters: Record<string, number>;
  cursorSnapshot: Record<string, unknown>;
  createdAt: string;
}

export interface WorkflowJobSummary {
  id: string;
  jobType:
    | 'drive_discovery'
    | 'document_extraction'
    | 'curriculum_analysis'
    | 'bulk_import'
    | 'ai_processing';
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
  currentPhase: string;
  pauseReason: string | null;
  requiresGoogleOauth: boolean;
  currentFolderPath: string;
  currentFilePath: string;
  completedFoldersCount: number;
  completedFilesCount: number;
  pendingFilesCount: number;
  processedDocumentsCount: number;
  retryCount: number;
  progressCounters: Record<string, number>;
  manualReviewDecisions: Record<string, unknown>;
  lastCheckpointSeq: number;
  lastSuccessfulCheckpointAt: string | null;
  maxDurationMs: number | null;
  perRequestTimeoutMs: number;
  errorMessage: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DriveDiscoveryScanSummary {
  id: string;
  jobId: string | null;
  rootFolderId: string;
  rootFolderUrl: string;
  rootFolderName: string;
  studyYear: number;
  connectedGoogleEmail: string | null;
  status: DriveDiscoveryScanStatus;
  currentPhase: string;
  pauseReason: string | null;
  currentPath: string;
  foldersScannedCount: number;
  pendingFoldersCount: number;
  completedFoldersCount: number;
  completedFilesCount: number;
  pendingFilesCount: number;
  filesDiscoveredCount: number;
  filesInspectedCount: number;
  filesUnreadableCount: number;
  retryCount: number;
  lastCheckpointSeq: number;
  lastSuccessfulCheckpointAt: string | null;
  maxDurationMs: number | null;
  manualReviewDecisions: DriveManualReviewDecisions;
  apiStatusNote: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DriveDiscoveryScanDetail {
  scan: DriveDiscoveryScanSummary;
  inventory: import('./driveDiscoveryHelpers').CurriculumDiscoveryInventory | null;
  errorRetryRecords?: WorkflowErrorRetryRecord[];
  checkpoints?: WorkflowCheckpointDto[];
}

export interface DriveDiscoveryStagedPreview {
  preview: CurriculumImportPreviewResult;
  sourceReference: string;
  sourceUrl: string;
  includedModulesCount: number;
  skippedNeedsSemesterModules: Array<{
    normalizedKey: string;
    moduleName: string;
    promos: string[];
    chaptersCount: number;
  }>;
  skippedDuplicateOfficialModules: string[];
}

export interface DriveDiscoveryStagedApplyResult extends CurriculumImportApplyResult {
  skippedNeedsSemesterModules: DriveDiscoveryStagedPreview['skippedNeedsSemesterModules'];
}

export interface GoogleTokenFetchOptions extends RequestInit {
  correlationId?: string;
  onPreparedRequest?: (meta: {
    correlationId: string;
    contentTypeSent: string;
    requestBodyIncludesToken: boolean;
  }) => void;
}

export async function apiFetchWithGoogleToken<T>(
  url: string,
  googleToken: string | null | undefined,
  init?: GoogleTokenFetchOptions
): Promise<T> {
  const { correlationId: inputCorrelationId, onPreparedRequest, ...requestInit } = init ?? {};
  const correlationId =
    inputCorrelationId ??
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `drv-${crypto.randomUUID()}`
      : `drv-${Date.now()}`);

  const headers = new Headers(requestInit.headers);
  headers.set('X-Correlation-Id', correlationId);

  const method = (requestInit.method ?? 'GET').toUpperCase();
  let body = requestInit.body;
  let requestBodyIncludesToken = false;

  if (googleToken) {
    // Use a neutral header (never X-Google-* which Google Front End proxies strip on *.run.app)
    // AND include googleAccessToken in the JSON POST body so reverse proxies cannot drop it.
    headers.set('X-Drive-OAuth-Token', googleToken);
  }

  if (method !== 'GET' && method !== 'HEAD') {
    let payload: Record<string, unknown> = {};
    if (typeof body === 'string' && body.trim().length > 0) {
      try {
        const parsed = JSON.parse(body) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = {};
      }
    }
    payload.correlationId = correlationId;
    if (googleToken) {
      payload.googleAccessToken = googleToken;
    }
    body = JSON.stringify(payload);
    headers.set('Content-Type', 'application/json');

    try {
      const verified = JSON.parse(body) as Record<string, unknown>;
      requestBodyIncludesToken =
        typeof verified.googleAccessToken === 'string' && verified.googleAccessToken.length > 0;
    } catch {
      requestBodyIncludesToken = false;
    }
  }

  onPreparedRequest?.({
    correlationId,
    contentTypeSent: headers.get('Content-Type') ?? 'none',
    requestBodyIncludesToken,
  });

  return apiFetch<T>(url, {
    ...requestInit,
    headers,
    body,
  });
}

export interface StagingDraftSummaryItem {
  id: string;
  scanId: string | null;
  studyYear: number;
  title: string;
  status: 'draft' | 'in_review' | 'approved' | 'published' | 'rejected' | 'archived';
  isPublished: boolean;
  isActive: boolean;
  publishedAt: string | null;
  questionExtractionStatus: 'deferred' | 'pending' | 'completed';
  sourceReference: string;
  sourceUrl: string | null;
  summary: Record<string, unknown>;
  modulesCount: number;
  chaptersCount: number;
  activeChaptersCount: number;
  resourcesCount: number;
  reviewItemsCount: number;
  manifestsCount: number;
  phase6Applied: boolean;
  phase6_2Applied: boolean;
  phase6_3Applied: boolean;
  phase7Applied: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StagingChapterItem {
  id: string;
  draftId: string;
  stagingModuleId: string;
  parentStagingChapterId: string | null;
  chapterKind: 'parent' | 'lecture' | 'subsection';
  curationStatus: 'active' | 'merged' | 'converted_to_reference' | 'superseded';
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: string[];
  slug: string;
  titleFr: string;
  titleAr: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected';
  isPublished: boolean;
  isActive: boolean;
  sortOrder: number;
  curationAction:
    | 'kept'
    | 'reassigned'
    | 'deduplicated'
    | 'normalized'
    | 'merged_with_supporting_fragments';
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: Array<{
    driveFileId: string;
    filename: string;
    pathText: string;
    promoLabel: string | null;
    webViewLink: string | null;
    inspectionStatus: string;
    detectedSemester: 1 | 2 | null;
    role: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface StagingResourceItem {
  id: string;
  draftId: string;
  stagingModuleId: string;
  linkedStagingChapterId: string | null;
  resourceKind: 'reference' | 'exercise';
  titleFr: string;
  titleAr: string;
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  webViewLink: string | null;
  inspectionStatus: string;
  curationNote: string;
  sourceEvidence: Record<string, unknown>;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface StagingManifestOperationItem {
  moduleKey: string;
  opType: string;
  targetChapterId: string | null;
  targetSlug: string;
  details: string;
  driveFileIds?: string[];
}

export interface StagingManifestItem {
  id: string;
  draftId: string;
  manifestKey: string;
  phase: string;
  status: 'applied' | 'reverted';
  actorUserId: string | null;
  summary: Record<string, unknown>;
  operationsCount: number;
  operations: StagingManifestOperationItem[];
  afterSummary: Record<string, unknown>;
  reversibilityAudit?: ManifestReversibilityAudit;
  createdAt: string;
  revertedAt: string | null;
  revertedBy: string | null;
}

export interface StagingModuleItem {
  id: string;
  draftId: string;
  normalizedKey: string;
  proposedCode: string;
  officialName: string;
  titleFr: string;
  titleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected';
  isPublished: boolean;
  isActive: boolean;
  sortOrder: number;
  aliases: string[];
  promos: string[];
  demoMapping: {
    demoModuleId: string;
    demoCode: string;
    demoTitleFr: string;
    status: string;
    note: string;
  } | null;
  evidenceSummary: string;
  chapters: StagingChapterItem[];
  resources: StagingResourceItem[];
  activeChaptersCount: number;
  nonActiveChaptersCount: number;
}

export interface StagingReviewItem {
  id: string;
  draftId: string;
  itemKind: 'excluded' | 'uncertain';
  decisionStatus:
    | 'excluded_from_year'
    | 'pending_manual_review'
    | 'resolved_included'
    | 'resolved_excluded';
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

export interface StagingDraftDetailItem extends StagingDraftSummaryItem {
  modules: StagingModuleItem[];
  resources: StagingResourceItem[];
  reviewItems: StagingReviewItem[];
  manifests: StagingManifestItem[];
}

export interface UnattachedQuestionSourceItem {
  id: string;
  questionType: 'QCS' | 'QCM' | 'QROC';
  status: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  stem: string;
  sourceDocumentId: string | null;
  sourceDocumentTitle: string | null;
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  sourcePageNumber: number | null;
  hasMissingDiagramFlag: boolean;
  needsVisualOrContext: boolean;
  missingReason: string | null;
  driveFileId: string | null;
  driveFileName: string | null;
  driveMimeType: string | null;
  resolutionMethod: 'explicit' | 'document_storage_key' | 'filename_match' | 'unresolved';
}

export interface UnattachedSourcesResponse {
  totalUnattached: number;
  totalResolved: number;
  totalUnresolved: number;
  batch: UnattachedQuestionSourceItem[];
}

export interface AttachSourcePageResponse {
  sourcePageId: string;
  driveFileId: string;
  pageNumber: number;
  linkedQuestionCount: number;
  linkedQuestionIds: string[];
  imageDataUrl: string;
  deduplicated: boolean;
}

export interface AuditNakedQuestionsResponse {
  scannedPublishedCount: number;
  quarantinedCount: number;
  officialQuarantinedCount: number;
  sansCorrigeQuarantinedCount: number;
  quarantinedQuestionIds: string[];
  reasonBreakdown: Record<string, number>;
}

export async function fetchUnattachedQuestionSources(params: {
  questionType?: 'all' | 'QCM_QCS' | 'QCS' | 'QCM' | 'QROC';
  status?: 'all' | 'published' | 'in_review' | 'draft' | 'flagged';
  moduleId?: string;
  onlyNeedsSupport?: boolean;
  limit?: number;
  offset?: number;
  excludeIds?: string[];
}): Promise<UnattachedSourcesResponse> {
  const qs = new URLSearchParams();
  if (params.questionType) qs.set('questionType', params.questionType);
  if (params.status) qs.set('status', params.status);
  if (params.moduleId) qs.set('moduleId', params.moduleId);
  if (params.onlyNeedsSupport) qs.set('onlyNeedsSupport', 'true');
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  if (params.excludeIds && params.excludeIds.length > 0) {
    qs.set('excludeIds', params.excludeIds.join(','));
  }
  return apiFetch<UnattachedSourcesResponse>(
    `/api/admin/questions/unattached-sources?${qs.toString()}`
  );
}

export async function attachQuestionSourcePage(payload: {
  driveFileId: string;
  pageNumber: number;
  imageDataUrl: string;
  mimeType?: 'image/webp' | 'image/jpeg' | 'image/png';
  width?: number;
  height?: number;
  questionId?: string;
  questionIds?: string[];
  attachAsSecondary?: boolean;
}): Promise<AttachSourcePageResponse> {
  return apiFetch<AttachSourcePageResponse>('/api/admin/questions/attach-source-page', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateQuestionSourcePageLink(
  questionId: string,
  payload: {
    action: 'detach' | 'detach_secondary' | 'link_existing_page' | 'set_drive_file_id';
    sourceDriveFileId?: string;
    pageNumber?: number;
    asSecondary?: boolean;
  }
): Promise<{
  questionId: string;
  sourcePageImageId: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  sourceSecondaryPageImageId: string | null;
  quarantinedToInReview: boolean;
}> {
  return apiFetch(`/api/admin/questions/${encodeURIComponent(questionId)}/source-page`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function auditNakedQuestions(): Promise<AuditNakedQuestionsResponse> {
  return apiFetch<AuditNakedQuestionsResponse>('/api/admin/questions/audit-naked-questions', {
    method: 'POST',
  });
}

// Phase 9.11: Non-destructive per-question crop & AI QA audit helpers
export async function updateQuestionSourcePageCrop(
  questionId: string,
  crop: SourcePageCropRect | null
): Promise<{ questionId: string; sourcePageCrop: SourcePageCropRect | null }> {
  return apiFetch(`/api/admin/questions/${encodeURIComponent(questionId)}/source-page-crop`, {
    method: 'PATCH',
    body: JSON.stringify({ crop }),
  });
}

export async function detectQuestionCropBox(questionId: string): Promise<{
  questionId: string;
  detected: boolean;
  unavailable?: boolean;
  cropRect: SourcePageCropRect | null;
  reason?: string;
}> {
  return apiFetch(`/api/admin/questions/${encodeURIComponent(questionId)}/detect-crop-box`, {
    method: 'POST',
  });
}

export interface QrocAiAuditBatchResponse {
  auditedCount: number;
  skippedCount: number;
  failedCount: number;
  results: Array<{
    questionId: string;
    qaAudit: QaAuditRecord | null;
    error?: string;
  }>;
}

export async function runQrocAiAuditBatch(payload: {
  questionIds?: string[];
  batchSize?: number;
  onlyUnaudited?: boolean;
  statusFilter?: 'in_review' | 'published' | 'all';
}): Promise<QrocAiAuditBatchResponse> {
  return apiFetch<QrocAiAuditBatchResponse>('/api/admin/questions/qroc/ai-audit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function applyQrocQaCleanup(questionId: string): Promise<{
  questionId: string;
  status: string;
  stem: string;
  modelAnswer: string;
  qaAudit: QaAuditRecord;
}> {
  return apiFetch(`/api/admin/questions/qroc/${encodeURIComponent(questionId)}/apply-qa-cleanup`, {
    method: 'POST',
  });
}

export async function splitQrocQaQuestion(questionId: string): Promise<{
  cardAId: string;
  cardBId: string;
}> {
  return apiFetch(`/api/admin/questions/qroc/${encodeURIComponent(questionId)}/split-qa`, {
    method: 'POST',
  });
}

export async function demoteQrocToSansCorrige(questionId: string): Promise<{
  questionId: string;
  status: string;
  hasOfficialCorrige: boolean;
}> {
  return apiFetch(`/api/admin/questions/qroc/${encodeURIComponent(questionId)}/demote-sans-corrige`, {
    method: 'POST',
  });
}

// Phase 9.12: QCM/QCS AI QA audit, sans-corrigé promotion, and false-PACES reclassification
export async function runQcmAiAuditBatch(payload: {
  questionIds?: string[];
  batchSize?: number;
  onlyUnaudited?: boolean;
  statusFilter?: 'in_review' | 'published' | 'all';
}): Promise<QrocAiAuditBatchResponse> {
  return apiFetch<QrocAiAuditBatchResponse>('/api/admin/questions/qcm/ai-audit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function publishMcqSansCorrige(): Promise<
  PublishSansCorrigeResult & { skippedIncompleteOptionsCount?: number }
> {
  return apiFetch('/api/admin/questions/qcm/publish-sans-corrige', {
    method: 'POST',
  });
}

export interface ReclassifyFalsePacesResult {
  dryRun: boolean;
  candidateCount: number;
  reclassifiedCount: number;
  sampleFiles: Array<{
    driveFileId: string;
    name: string;
    moduleLabel: string | null;
    facultyProvenance: string | null;
  }>;
  response?: {
    summary: import('./questionSourceTriageHelpers').QuestionSourceTriageSummaryDto;
    items: import('./questionSourceTriageHelpers').QuestionSourceItemDto[];
  };
}

export async function reclassifyFalsePacesLocalCourses(
  scanId: string,
  dryRun: boolean
): Promise<ReclassifyFalsePacesResult> {
  return apiFetch(
    `/api/admin/drive-discovery/scans/${encodeURIComponent(scanId)}/reclassify-false-paces`,
    {
      method: 'POST',
      body: JSON.stringify({ dryRun }),
    }
  );
}

// Phase 9.13: Forensic Source-Page Integrity, Answer-Key Archaeology & QCM Hygiene
export interface AuditedSourcePageItemDto {
  questionId: string;
  questionType: 'QCM' | 'QCS' | 'QROC';
  status: string;
  moduleCode: string;
  moduleTitleFr: string;
  stem: string;
  sourceQuestionRef: string | null;
  sourcePageImageId: string;
  sourceDriveFileId: string | null;
  driveFileName: string | null;
  driveModuleLabel: string | null;
  sourcePageNumber: number | null;
  verdict:
    | 'verified_match'
    | 'suspicious_low_overlap'
    | 'confirmed_mismatch'
    | 'no_text_layer_unverified';
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  questionDomains: string[];
  pageDomains: string[];
  crossDomainConflict: boolean;
  reason: string;
  suggestedPageNumber: number | null;
  suggestedPageOverlapRatio: number | null;
  wouldRequireDiagramIfDetached: boolean;
}

export interface SourcePageAuditReportDto {
  scannedAttachedCount: number;
  scannedWithDriveTextCount: number;
  driveConnected: boolean;
  uniqueFilesCount: number;
  countsByVerdict: {
    verified_match: number;
    suspicious_low_overlap: number;
    confirmed_mismatch: number;
    no_text_layer_unverified: number;
  };
  countsByScope: {
    qcmPublished: number;
    qcmInReview: number;
    qrocPublished: number;
    qrocInReview: number;
  };
  pdfFetchErrors: Array<{ driveFileId: string; fileName: string | null; error: string }>;
  items: AuditedSourcePageItemDto[];
  mismatches: AuditedSourcePageItemDto[];
  suspicious: AuditedSourcePageItemDto[];
}

export interface AnswerKeyArchaeologyFileDto {
  sourceLabel: string;
  driveFileId: string | null;
  driveFileName: string | null;
  moduleCode: string | null;
  inReviewQuestionCount: number;
  numPages: number;
  classification:
    | 'has_trailing_key_table'
    | 'has_styled_in_text_keys'
    | 'wrong_file_mapping'
    | 'questions_only_no_key'
    | 'scanned_needs_vision'
    | 'unresolved_drive_file'
    | 'download_error';
  keyTablePages: number[];
  sampleKeyPairs: string[];
  styledSignals: string[];
  wrongFileReason: string | null;
  error?: string;
}

export interface AnswerKeyArchaeologyReportDto {
  driveConnected: boolean;
  totalSourcesScanned: number;
  countsByClassification: Record<string, number>;
  files: AnswerKeyArchaeologyFileDto[];
}

export interface QcmHygieneReportDto {
  totalMcqScanned: number;
  inReviewMcqCount: number;
  verifiedInReviewCount: number;
  verifiedInReviewDetails: Array<{
    id: string;
    questionType: string;
    moduleCode: string;
    stem: string;
    sourceQuestionRef: string | null;
    sourcePageNumber: number | null;
    sourceDriveFileId: string | null;
    hasAttachedImage: boolean;
    hasMissingDiagramFlag: boolean;
    verifiedBy: string | null;
    verifiedAt: string | null;
    correctLabels: string[];
    options: Array<{ label: string; optionText: string; isCorrect: boolean }>;
  }>;
  duplicateGroups: Array<{
    key: string;
    similarity: number;
    items: Array<{
      id: string;
      questionType: string;
      status: string;
      moduleCode: string;
      stem: string;
      sourceQuestionRef: string | null;
      provenanceTag: 'pharmacy' | 'medicine_external' | 'dentistry_external' | 'paces_external';
    }>;
  }>;
  externalFacultyItems: Array<{
    id: string;
    sourceQuestionRef: string | null;
    moduleCode: string;
    stem: string;
    status: string;
    provenanceTag: 'medicine_external' | 'dentistry_external' | 'paces_external';
    matchedCue: string;
  }>;
  qcmToQcsCandidates: Array<{
    id: string;
    moduleCode: string;
    stem: string;
    sourceQuestionRef: string | null;
    status: string;
    correctCount: number;
    matchedCue: string;
  }>;
  ocrTypoSuggestions: Array<{
    id: string;
    moduleCode: string;
    sourceQuestionRef: string | null;
    originalStem: string;
    suggestedStem: string;
    fixesApplied: string[];
  }>;
}

export async function auditAttachedSourcePages(params: {
  scope?: 'all' | 'QCM_QCS' | 'QROC';
  status?: 'all' | 'published' | 'in_review';
  googleAccessToken?: string | null;
}): Promise<SourcePageAuditReportDto> {
  const payload = {
    scope: params.scope ?? 'all',
    status: params.status ?? 'all',
  };
  if (params.googleAccessToken) {
    return apiFetchWithGoogleToken<SourcePageAuditReportDto>(
      '/api/admin/questions/audit-source-pages',
      params.googleAccessToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }
  return apiFetch<SourcePageAuditReportDto>('/api/admin/questions/audit-source-pages', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function remediateSourcePages(params: {
  mode: 'detach_mismatches' | 'reattach_verified_only';
  confirmedMismatchIds: string[];
}): Promise<{
  mode: string;
  detachedCount: number;
  reQuarantinedCount: number;
  keptCleanSelfContainedCount: number;
  reattachedCount: number;
}> {
  return apiFetch('/api/admin/questions/remediate-source-pages', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function scanPdfAnswerKeys(params: {
  googleAccessToken?: string | null;
  sourceFilter?: string;
  maxFiles?: number;
}): Promise<AnswerKeyArchaeologyReportDto> {
  const payload = {
    sourceFilter: params.sourceFilter || undefined,
    maxFiles: params.maxFiles ?? 12,
  };
  if (params.googleAccessToken) {
    return apiFetchWithGoogleToken<AnswerKeyArchaeologyReportDto>(
      '/api/admin/sources/scan-answer-keys',
      params.googleAccessToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }
  return apiFetch<AnswerKeyArchaeologyReportDto>('/api/admin/sources/scan-answer-keys', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchQcmHygieneReport(): Promise<QcmHygieneReportDto> {
  return apiFetch<QcmHygieneReportDto>('/api/admin/questions/qcm/hygiene');
}

export async function applyQcmHygieneFixes(params: {
  retypeToQcsIds?: string[];
  applyTypoFixIds?: string[];
}): Promise<{ retypedCount: number; typoFixedCount: number }> {
  return apiFetch('/api/admin/questions/qcm/hygiene/apply', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

// Phase 9.14: Zero-AI Official Answer-Key Recovery & Safe Source-Page Re-Mapping
export type KeyRecoveryCategoryDto =
  | 'official_consensus'
  | 'rgb_only_high'
  | 'grid_only_high'
  | 'key_conflict'
  | 'ambiguous_blocked'
  | 'no_key_found';

export interface KeyRecoveryMatchItemDto {
  questionId: string;
  questionType: 'QCM' | 'QCS';
  status: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  category: KeyRecoveryCategoryDto;
  recommendedLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
  gridLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'> | null;
  gridPageNumber: number | null;
  gridSectionTitle: string | null;
  gridSectionSlug?: string | null;
  gridSnippet: string | null;
  rgbLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'> | null;
  rgbPageNumber: number | null;
  rgbHex: string | null;
  rgbOptionSamples: Array<{
    label: 'A' | 'B' | 'C' | 'D' | 'E';
    optionText: string;
    colorHex: string;
  }>;
  typeMismatchMultiKey: boolean;
  reason: string;
  currentCorrectLabels: string[];
}

export interface RejectedGridBlockDto {
  pageNumber: number;
  reason: 'uniform_single_letter_false_positive' | 'prose_option_lines';
  dominantLetter: string | null;
  dominantRatio: number;
  entryCount: number;
  samplePairs: string[];
  detail: string;
}

export interface FileChannelDiagnosticsDto {
  rgbHighCount: number;
  rgbAmbiguousCount: number;
  rgbRejectedCount: number;
  rgbSamplePairs: string[];
  gridValidEntryCount: number;
  gridRejectedBlockCount: number;
  gridSamplePairs: string[];
  matchedConsensusCount?: number;
  matchedFromRgbTotalCount?: number;
  matchedFromGridTotalCount?: number;
  scopedGridBlockCount?: number;
  unresolvedGridBlockCount?: number;
  genuineConflictCount: number;
  ambiguousBlockedCount: number;
  subExamTieCount: number;
  incompatibleSectionSkippedCount: number;
  recommendedTrustSource: 'consensus' | 'rgb' | 'grid' | 'manual_review' | 'none';
  rgbEmptyHint?: boolean;
  summaryNote: string;
}

export interface AmbiguousGridBlockDto {
  blockId: string;
  pageNumber: number;
  minQ: number | null;
  maxQ: number | null;
  entryCount: number;
  samplePairs: string[];
  surroundingTextAbove: string;
  surroundingTextBelow: string;
  entries: Array<{ questionNumber: string; letters: Array<'A' | 'B' | 'C' | 'D' | 'E'> }>;
  driveViewUrl: string | null;
  skippedEntriesCount?: number;
  suggestedSectionSlug?: string | null;
  suggestionConfidence?: 'high' | 'medium' | 'none';
  suggestionEvidenceHeading?: string | null;
  suggestionReason?: string | null;
  isContinuationOfPage?: number | null;
}

export interface CandidateSectionSummaryDto {
  slug: string;
  label: string;
  questionCount: number;
  keyedCount: number;
  minPage: number | null;
  maxPage: number | null;
  minQ: number | null;
  maxQ: number | null;
}

export interface PdfRecoveryFileReportDto {
  sourceLabel: string;
  driveFileId: string | null;
  driveFileName: string | null;
  moduleCode: string | null;
  numPages: number;
  questionCount: number;
  validGridPages: number[];
  rejectedFalsePositives: RejectedGridBlockDto[];
  rgbCandidateCount: number;
  rgbRejectedCount: number;
  dominantBodyColorHex: string | null;
  error?: string;
  counts: {
    officialConsensus: number;
    rgbOnlyHigh: number;
    gridOnlyHigh: number;
    keyConflict: number;
    ambiguousBlocked: number;
    rejectedFalsePositives: number;
    typeMismatchMultiKey: number;
    noKeyFound: number;
  };
  channelDiagnostics?: FileChannelDiagnosticsDto;
  ambiguousGridBlocks?: AmbiguousGridBlockDto[];
  candidateSections?: CandidateSectionSummaryDto[];
  items: KeyRecoveryMatchItemDto[];
}

export interface OfficialKeyRecoveryPreviewReportDto {
  driveConnected: boolean;
  totalFilesScanned: number;
  totalQuestionsEvaluated: number;
  totals: {
    officialConsensus: number;
    rgbOnlyHigh: number;
    gridOnlyHigh: number;
    keyConflict: number;
    ambiguousBlocked: number;
    rejectedFalsePositives: number;
    typeMismatchMultiKey: number;
    noKeyFound: number;
  };
  files: PdfRecoveryFileReportDto[];
}

export async function previewOfficialKeyRecovery(params: {
  googleAccessToken?: string | null;
  sourceFilter?: string;
  includePublished?: boolean;
  maxFiles?: number;
}): Promise<OfficialKeyRecoveryPreviewReportDto> {
  const payload = {
    sourceFilter: params.sourceFilter || undefined,
    includePublished: params.includePublished ?? false,
    maxFiles: params.maxFiles ?? 10,
  };
  if (params.googleAccessToken) {
    return apiFetchWithGoogleToken<OfficialKeyRecoveryPreviewReportDto>(
      '/api/admin/questions/recover-official-keys/preview',
      params.googleAccessToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }
  return apiFetch<OfficialKeyRecoveryPreviewReportDto>(
    '/api/admin/questions/recover-official-keys/preview',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function applyOfficialKeyRecovery(params: {
  allowOverwritePublished?: boolean;
  items: Array<{
    questionId: string;
    letters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
    category: KeyRecoveryCategoryDto;
    gridPageNumber?: number | null;
    gridSectionSlug?: string | null;
    rgbHex?: string | null;
    rgbPageNumber?: number | null;
    retypeToQcm?: boolean;
  }>;
}): Promise<{
  appliedCount: number;
  retypedToQcmCount: number;
  skippedPublishedCount: number;
  blockedQcsMultiKeyCount: number;
  skippedMissingOptionsCount: number;
  details?: Array<{
    questionId: string;
    action:
      | 'applied'
      | 'skipped_published'
      | 'blocked_qcs_multi_key'
      | 'skipped_missing_options'
      | 'not_found';
    provenanceTag: string | null;
    retypedToQcm: boolean;
  }>;
}> {
  return apiFetch('/api/admin/questions/recover-official-keys/apply', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export interface PreVerifiedInReviewAuditItemDto {
  questionId: string;
  questionType: 'QCM' | 'QCS';
  sourceLabel: string;
  sourceQuestionRef: string | null;
  sourcePageNumber: number | null;
  correctLabels: string[];
  provenanceKind: 'pdf_consensus' | 'pdf_rgb' | 'pdf_grid' | 'other_preexisting';
  provenanceTag: string | null;
  provenanceReason?: string;
  isSuspiciousUnscopedGrid: boolean;
  unscopedReason?: 'unscoped_legacy_grid' | 'mismatched_section_grid' | null;
  explanationSnippet: string;
}

export interface PreVerifiedInReviewAuditReportDto {
  totalPreVerifiedCount: number;
  suspiciousUnscopedCount?: number;
  byProvenance: {
    pdfConsensus: number;
    pdfRgb: number;
    pdfGrid: number;
    otherPreExisting: number;
  };
  items: PreVerifiedInReviewAuditItemDto[];
}

export async function auditPreVerifiedInReviewKeys(): Promise<PreVerifiedInReviewAuditReportDto> {
  return apiFetch<PreVerifiedInReviewAuditReportDto>(
    '/api/admin/questions/audit-preverified-keys'
  );
}

export async function clearStaleUnscopedInReviewKeys(params: {
  questionIds: string[];
  reason?: string;
}): Promise<{
  clearedCount: number;
  skippedPublishedCount: number;
  notFoundCount: number;
  clearedIds: string[];
}> {
  return apiFetch('/api/admin/questions/clear-stale-unscoped-keys', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function bindGridBlockAndApply(params: {
  driveFileId: string;
  blockId: string;
  pageNumber: number;
  sectionSlug: string;
  entries: Array<{ questionNumber: string; letters: Array<'A' | 'B' | 'C' | 'D' | 'E'> }>;
}): Promise<{
  sectionSlug: string;
  appliedCount: number;
  blockedQcsMultiKeyCount: number;
  skippedPublishedCount: number;
  skippedMissingOptionsCount: number;
  unmatchedEntriesCount: number;
}> {
  return apiFetch('/api/admin/questions/grid-blocks/bind-and-apply', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function ignoreGridBlock(params: {
  driveFileId: string;
  blockId: string;
  pageNumber?: number;
}): Promise<{ ignored: true; driveFileId: string; blockId: string }> {
  return apiFetch('/api/admin/questions/grid-blocks/ignore', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export interface SafePageRemapCandidateDto {
  questionId: string;
  questionType: 'QCM' | 'QCS' | 'QROC';
  status: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  driveFileId: string;
  driveFileName: string | null;
  currentPageNumber: number | null;
  suggestedPageNumber: number;
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  hasCachedImage: boolean;
  sourceVerdict: string;
  reason: string;
}

export interface SafePageRemapPreviewReportDto {
  driveConnected: boolean;
  scannedCount: number;
  candidateMoves: SafePageRemapCandidateDto[];
  noTextLayerItems: Array<{
    questionId: string;
    questionType: 'QCM' | 'QCS' | 'QROC';
    status: string;
    moduleCode: string;
    stem: string;
    sourceQuestionRef: string | null;
    driveFileId: string | null;
    driveFileName: string | null;
    sourcePageNumber: number | null;
    reason: string;
  }>;
  unmatchedCount: number;
}

export async function previewSafePageRemap(params: {
  scope?: 'all' | 'QCM_QCS' | 'QROC';
  status?: 'all' | 'published' | 'in_review';
  minOverlapRatio?: number;
  googleAccessToken?: string | null;
}): Promise<SafePageRemapPreviewReportDto> {
  const payload = {
    scope: params.scope ?? 'all',
    status: params.status ?? 'all',
    minOverlapRatio: params.minOverlapRatio ?? 0.45,
  };
  if (params.googleAccessToken) {
    return apiFetchWithGoogleToken<SafePageRemapPreviewReportDto>(
      '/api/admin/questions/remap-source-pages/preview',
      params.googleAccessToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }
  return apiFetch<SafePageRemapPreviewReportDto>(
    '/api/admin/questions/remap-source-pages/preview',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function applySafePageRemap(params: {
  moves: Array<{
    questionId: string;
    driveFileId: string;
    targetPageNumber: number;
  }>;
}): Promise<{
  remappedCount: number;
  updatedWithCachedImageCount: number;
  needsClientRenderTargets: Array<{
    questionId: string;
    driveFileId: string;
    pageNumber: number;
  }>;
}> {
  return apiFetch('/api/admin/questions/remap-source-pages/apply', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}


