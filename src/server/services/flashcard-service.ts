import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  cardStates,
  chapters,
  dailyActivity,
  decks,
  flashcards,
  modules,
  questionOptions,
  questions,
  reviewLogs,
} from '../db/schema';
import {
  FsrsError,
  fsrsStateToLabel,
  previewFsrsRatings,
  ratingNumberToLabel,
  scheduleFsrsReview,
  type FsrsRatingPreview,
} from './fsrs-service';

export class FlashcardError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string
  ) {
    super(message);
  }
}

export const createDeckSchema = z.object({
  titleFr: z.string().trim().min(2).max(160),
  titleAr: z.string().trim().min(1).max(160).optional(),
  descriptionFr: z.string().trim().max(500).default(''),
  descriptionAr: z.string().trim().max(500).default(''),
  moduleId: z.string().trim().min(1).nullable().optional(),
  chapterId: z.string().trim().min(1).nullable().optional(),
});

export const updateDeckSchema = createDeckSchema.partial();

export const createFlashcardSchema = z.object({
  frontText: z.string().trim().min(2).max(2000),
  backText: z.string().trim().min(1).max(4000),
  hints: z.string().trim().max(1000).default(''),
  moduleId: z.string().trim().min(1).nullable().optional(),
  chapterId: z.string().trim().min(1).nullable().optional(),
  sourceQuestionId: z.string().trim().min(1).nullable().optional(),
  sourceDocumentId: z.string().trim().min(1).nullable().optional(),
  language: z.enum(['fr', 'ar']).default('fr'),
});

export const updateFlashcardSchema = createFlashcardSchema.partial();

export const fromQuestionSchema = z.object({
  questionId: z.string().trim().min(1),
  deckId: z.string().trim().min(1).optional(),
  includeHints: z.boolean().default(true),
  customNotes: z.string().trim().max(1000).optional(),
});

export const reviewFlashcardSchema = z.object({
  rating: z.union([z.number().int().min(1).max(4), z.enum(['again', 'hard', 'good', 'easy'])]),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

export interface DeckDto {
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

export interface CardStateDto {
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

export interface FlashcardDto {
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
  cardState: CardStateDto;
  ratingPreviews: FsrsRatingPreview[];
}

export interface ReviewHistoryEntryDto {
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

export function getUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class FlashcardService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly nowFn: () => Date = () => new Date()
  ) {
    this.db = resolveDb(dbOrConn);
  }

  private async validateModuleAndChapter(
    moduleId: string | null | undefined,
    chapterId: string | null | undefined
  ): Promise<{ moduleId: string | null; chapterId: string | null }> {
    let resolvedModuleId = moduleId ?? null;
    const resolvedChapterId = chapterId ?? null;

    if (resolvedChapterId) {
      const chap = await this.db
        .select()
        .from(chapters)
        .where(eq(chapters.id, resolvedChapterId))
        .get();
      if (!chap) {
        throw new FlashcardError('Chapter not found', 404, 'CHAPTER_NOT_FOUND');
      }
      if (resolvedModuleId && chap.moduleId !== resolvedModuleId) {
        throw new FlashcardError(
          'Chapter does not belong to the specified module',
          400,
          'CHAPTER_MODULE_MISMATCH'
        );
      }
      resolvedModuleId = chap.moduleId;
    }

    if (resolvedModuleId) {
      const mod = await this.db
        .select({ id: modules.id })
        .from(modules)
        .where(eq(modules.id, resolvedModuleId))
        .get();
      if (!mod) {
        throw new FlashcardError('Module not found', 404, 'MODULE_NOT_FOUND');
      }
    }

    return { moduleId: resolvedModuleId, chapterId: resolvedChapterId };
  }

  private isDeckVisible(deckRow: typeof decks.$inferSelect, userId: string): boolean {
    return deckRow.ownerUserId === userId || Boolean(deckRow.isOfficial) || Boolean(deckRow.isPublic);
  }

  private async assertDeckVisible(deckId: string, userId: string): Promise<typeof decks.$inferSelect> {
    const deck = await this.db.select().from(decks).where(eq(decks.id, deckId)).get();
    if (!deck || !this.isDeckVisible(deck, userId)) {
      throw new FlashcardError('Deck not found', 404, 'DECK_NOT_FOUND');
    }
    return deck;
  }

  private async assertDeckWritable(
    deckId: string,
    actorUserId: string,
    options: { allowOfficial: boolean }
  ): Promise<typeof decks.$inferSelect> {
    const deck = await this.db.select().from(decks).where(eq(decks.id, deckId)).get();
    if (!deck) {
      throw new FlashcardError('Deck not found', 404, 'DECK_NOT_FOUND');
    }

    if (deck.isOfficial) {
      if (!options.allowOfficial) {
        throw new FlashcardError(
          'Only moderators or administrators can modify official decks',
          403,
          'OFFICIAL_DECK_FORBIDDEN'
        );
      }
      return deck;
    }

    if (deck.ownerUserId !== actorUserId) {
      throw new FlashcardError(
        'You do not have permission to modify this deck',
        403,
        'DECK_FORBIDDEN'
      );
    }

    return deck;
  }

  private async hydrateDecks(
    deckRows: Array<typeof decks.$inferSelect>,
    viewerUserId: string,
    canManageOfficial: boolean
  ): Promise<DeckDto[]> {
    if (deckRows.length === 0) return [];
    const nowIso = this.nowFn().toISOString();

    const modIds = Array.from(new Set(deckRows.map((d) => d.moduleId).filter(Boolean) as string[]));
    const chapIds = Array.from(new Set(deckRows.map((d) => d.chapterId).filter(Boolean) as string[]));
    const deckIds = deckRows.map((d) => d.id);

    const modMap = new Map<string, typeof modules.$inferSelect>();
    if (modIds.length > 0) {
      for (const m of await this.db.select().from(modules).where(inArray(modules.id, modIds)).all()) {
        modMap.set(m.id, m);
      }
    }

    const chapMap = new Map<string, typeof chapters.$inferSelect>();
    if (chapIds.length > 0) {
      for (const c of await this.db.select().from(chapters).where(inArray(chapters.id, chapIds)).all()) {
        chapMap.set(c.id, c);
      }
    }

    // Count flashcards and due flashcards per deck for viewerUserId
    const cardRows = await this.db
      .select({ id: flashcards.id, deckId: flashcards.deckId })
      .from(flashcards)
      .where(inArray(flashcards.deckId, deckIds))
      .all();

    const cardIds = cardRows.map((c) => c.id);
    const stateMap = new Map<string, typeof cardStates.$inferSelect>();
    if (cardIds.length > 0) {
      const states = await this.db
        .select()
        .from(cardStates)
        .where(and(eq(cardStates.userId, viewerUserId), inArray(cardStates.flashcardId, cardIds)))
        .all();
      for (const s of states) {
        stateMap.set(s.flashcardId, s);
      }
    }

    const totalByDeck = new Map<string, number>();
    const dueByDeck = new Map<string, number>();
    for (const c of cardRows) {
      totalByDeck.set(c.deckId, (totalByDeck.get(c.deckId) ?? 0) + 1);
      const st = stateMap.get(c.id);
      if (!st || st.dueAt <= nowIso) {
        dueByDeck.set(c.deckId, (dueByDeck.get(c.deckId) ?? 0) + 1);
      }
    }

    return deckRows.map((d) => {
      const mod = d.moduleId ? modMap.get(d.moduleId) : undefined;
      const chap = d.chapterId ? chapMap.get(d.chapterId) : undefined;
      const isOfficial = Boolean(d.isOfficial);
      return {
        id: d.id,
        moduleId: d.moduleId ?? null,
        moduleCode: mod?.code ?? null,
        moduleTitleFr: mod?.titleFr ?? null,
        moduleTitleAr: mod?.titleAr ?? null,
        chapterId: d.chapterId ?? null,
        chapterTitleFr: chap?.titleFr ?? null,
        chapterTitleAr: chap?.titleAr ?? null,
        ownerUserId: d.ownerUserId ?? null,
        titleFr: d.titleFr,
        titleAr: d.titleAr,
        descriptionFr: d.descriptionFr,
        descriptionAr: d.descriptionAr,
        isPublic: Boolean(d.isPublic),
        isOfficial,
        canEdit: isOfficial ? canManageOfficial : d.ownerUserId === viewerUserId,
        cardCount: totalByDeck.get(d.id) ?? 0,
        dueCount: dueByDeck.get(d.id) ?? 0,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt || d.createdAt,
      };
    });
  }

  private async hydrateFlashcards(
    cardRows: Array<typeof flashcards.$inferSelect>,
    viewerUserId: string,
    canManageOfficial: boolean
  ): Promise<FlashcardDto[]> {
    if (cardRows.length === 0) return [];
    const now = this.nowFn();
    const nowIso = now.toISOString();

    const deckIds = Array.from(new Set(cardRows.map((c) => c.deckId)));
    const modIds = Array.from(new Set(cardRows.map((c) => c.moduleId).filter(Boolean) as string[]));
    const chapIds = Array.from(new Set(cardRows.map((c) => c.chapterId).filter(Boolean) as string[]));
    const cardIds = cardRows.map((c) => c.id);

    const deckMap = new Map<string, typeof decks.$inferSelect>();
    for (const d of await this.db.select().from(decks).where(inArray(decks.id, deckIds)).all()) {
      deckMap.set(d.id, d);
    }

    const modMap = new Map<string, typeof modules.$inferSelect>();
    if (modIds.length > 0) {
      for (const m of await this.db.select().from(modules).where(inArray(modules.id, modIds)).all()) {
        modMap.set(m.id, m);
      }
    }

    const chapMap = new Map<string, typeof chapters.$inferSelect>();
    if (chapIds.length > 0) {
      for (const ch of await this.db.select().from(chapters).where(inArray(chapters.id, chapIds)).all()) {
        chapMap.set(ch.id, ch);
      }
    }

    const stateMap = new Map<string, typeof cardStates.$inferSelect>();
    for (const s of await this.db
      .select()
      .from(cardStates)
      .where(and(eq(cardStates.userId, viewerUserId), inArray(cardStates.flashcardId, cardIds)))
      .all()) {
      stateMap.set(s.flashcardId, s);
    }

    return cardRows.map((c) => {
      const deck = deckMap.get(c.deckId);
      const mod = c.moduleId ? modMap.get(c.moduleId) : undefined;
      const chap = c.chapterId ? chapMap.get(c.chapterId) : undefined;
      const st = stateMap.get(c.id);
      const isOfficialDeck = Boolean(deck?.isOfficial);
      const canEdit = deck
        ? isOfficialDeck
          ? canManageOfficial
          : deck.ownerUserId === viewerUserId
        : false;

      const stateObj: CardStateDto = st
        ? {
            dueAt: st.dueAt,
            stability: st.stability,
            difficulty: st.difficulty,
            elapsedDays: st.elapsedDays,
            scheduledDays: st.scheduledDays,
            learningSteps: st.learningSteps,
            reps: st.reps,
            lapses: st.lapses,
            state: st.state,
            stateLabel: fsrsStateToLabel(st.state),
            lastReviewAt: st.lastReviewAt ?? null,
            isDue: st.dueAt <= nowIso,
          }
        : {
            dueAt: nowIso,
            stability: 0,
            difficulty: 0,
            elapsedDays: 0,
            scheduledDays: 0,
            learningSteps: 0,
            reps: 0,
            lapses: 0,
            state: 0,
            stateLabel: 'new',
            lastReviewAt: null,
            isDue: true,
          };

      const previews = previewFsrsRatings(
        st
          ? {
              dueAt: st.dueAt,
              stability: st.stability,
              difficulty: st.difficulty,
              elapsedDays: st.elapsedDays,
              scheduledDays: st.scheduledDays,
              learningSteps: st.learningSteps,
              reps: st.reps,
              lapses: st.lapses,
              state: st.state,
              lastReviewAt: st.lastReviewAt ?? null,
            }
          : null,
        now
      );

      return {
        id: c.id,
        deckId: c.deckId,
        deckTitleFr: deck?.titleFr ?? '',
        deckTitleAr: deck?.titleAr ?? '',
        isOfficialDeck,
        canEdit,
        frontText: c.frontText,
        backText: c.backText,
        hints: c.hints,
        moduleId: c.moduleId ?? null,
        moduleCode: mod?.code ?? null,
        moduleTitleFr: mod?.titleFr ?? null,
        moduleTitleAr: mod?.titleAr ?? null,
        chapterId: c.chapterId ?? null,
        chapterTitleFr: chap?.titleFr ?? null,
        chapterTitleAr: chap?.titleAr ?? null,
        sourceQuestionId: c.sourceQuestionId ?? null,
        sourceDocumentId: c.sourceDocumentId ?? null,
        language: (c.language as 'fr' | 'ar') ?? 'fr',
        createdAt: c.createdAt,
        updatedAt: c.updatedAt || c.createdAt,
        cardState: stateObj,
        ratingPreviews: previews,
      };
    });
  }

  async listVisibleDecks(
    userId: string,
    options: { scope?: 'all' | 'personal' | 'official'; moduleId?: string; canManageOfficial?: boolean } = {}
  ): Promise<DeckDto[]> {
    const conditions = [];
    if (options.scope === 'personal') {
      conditions.push(and(eq(decks.ownerUserId, userId), eq(decks.isOfficial, false)));
    } else if (options.scope === 'official') {
      conditions.push(eq(decks.isOfficial, true));
    } else {
      conditions.push(
        or(eq(decks.ownerUserId, userId), eq(decks.isOfficial, true), eq(decks.isPublic, true))
      );
    }

    if (options.moduleId) {
      conditions.push(eq(decks.moduleId, options.moduleId));
    }

    const rows = await this.db
      .select()
      .from(decks)
      .where(and(...conditions))
      .orderBy(desc(decks.isOfficial), desc(decks.createdAt))
      .all();

    return this.hydrateDecks(rows, userId, Boolean(options.canManageOfficial));
  }

  async createDeck(
    actorUserId: string,
    input: unknown,
    options: { isOfficial?: boolean } = {}
  ): Promise<DeckDto> {
    const parsed = createDeckSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid deck payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const isOfficial = Boolean(options.isOfficial);
    const { moduleId, chapterId } = await this.validateModuleAndChapter(
      parsed.data.moduleId,
      parsed.data.chapterId
    );
    const nowIso = this.nowFn().toISOString();
    const id = `dek-${crypto.randomUUID()}`;
    const titleAr = parsed.data.titleAr?.trim() || parsed.data.titleFr;

    await this.db
      .insert(decks)
      .values({
        id,
        moduleId,
        chapterId,
        ownerUserId: isOfficial ? null : actorUserId,
        titleFr: parsed.data.titleFr,
        titleAr,
        descriptionFr: parsed.data.descriptionFr,
        descriptionAr: parsed.data.descriptionAr,
        isPublic: isOfficial,
        isOfficial,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    if (isOfficial) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'deck.official_created',
          targetType: 'deck',
          targetId: id,
          metadataJson: JSON.stringify({ titleFr: parsed.data.titleFr, moduleId }),
        })
        .run();
    }

    const created = (await this.db.select().from(decks).where(eq(decks.id, id)).get())!;
    return (await this.hydrateDecks([created], actorUserId, isOfficial))[0]!;
  }

  async updateDeck(
    actorUserId: string,
    deckId: string,
    input: unknown,
    options: { allowOfficial?: boolean } = {}
  ): Promise<DeckDto> {
    const deck = await this.assertDeckWritable(deckId, actorUserId, {
      allowOfficial: Boolean(options.allowOfficial),
    });

    const parsed = updateDeckSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid deck update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const nextMod =
      parsed.data.moduleId !== undefined ? parsed.data.moduleId : deck.moduleId;
    const nextChap =
      parsed.data.chapterId !== undefined ? parsed.data.chapterId : deck.chapterId;
    const { moduleId, chapterId } = await this.validateModuleAndChapter(nextMod, nextChap);

    const nowIso = this.nowFn().toISOString();
    await this.db
      .update(decks)
      .set({
        titleFr: parsed.data.titleFr ?? deck.titleFr,
        titleAr: parsed.data.titleAr ?? deck.titleAr,
        descriptionFr: parsed.data.descriptionFr ?? deck.descriptionFr,
        descriptionAr: parsed.data.descriptionAr ?? deck.descriptionAr,
        moduleId,
        chapterId,
        updatedAt: nowIso,
      })
      .where(eq(decks.id, deckId))
      .run();

    if (deck.isOfficial) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'deck.official_updated',
          targetType: 'deck',
          targetId: deckId,
          metadataJson: JSON.stringify({ titleFr: parsed.data.titleFr ?? deck.titleFr }),
        })
        .run();
    }

    const updated = (await this.db.select().from(decks).where(eq(decks.id, deckId)).get())!;
    return (await this.hydrateDecks([updated], actorUserId, Boolean(options.allowOfficial)))[0]!;
  }

  async deleteDeck(
    actorUserId: string,
    deckId: string,
    options: { allowOfficial?: boolean } = {}
  ): Promise<void> {
    const deck = await this.assertDeckWritable(deckId, actorUserId, {
      allowOfficial: Boolean(options.allowOfficial),
    });

    await this.db.delete(decks).where(eq(decks.id, deckId)).run();

    if (deck.isOfficial) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'deck.official_deleted',
          targetType: 'deck',
          targetId: deckId,
          metadataJson: JSON.stringify({ titleFr: deck.titleFr }),
        })
        .run();
    }
  }

  async listDeckCards(
    userId: string,
    deckId: string,
    options: { dueOnly?: boolean; canManageOfficial?: boolean } = {}
  ): Promise<{ deck: DeckDto; cards: FlashcardDto[] }> {
    const deck = await this.assertDeckVisible(deckId, userId);
    const hydratedDeck = (
      await this.hydrateDecks([deck], userId, Boolean(options.canManageOfficial))
    )[0]!;

    const rawCards = await this.db
      .select()
      .from(flashcards)
      .where(eq(flashcards.deckId, deckId))
      .orderBy(asc(flashcards.createdAt))
      .all();

    let cards = await this.hydrateFlashcards(rawCards, userId, Boolean(options.canManageOfficial));
    if (options.dueOnly) {
      cards = cards.filter((c) => c.cardState.isDue);
    }

    return { deck: hydratedDeck, cards };
  }

  async listDueFlashcardsForUser(
    userId: string,
    options: { moduleId?: string; limit?: number; canManageOfficial?: boolean } = {}
  ): Promise<FlashcardDto[]> {
    const visibleDecks = await this.listVisibleDecks(userId, {
      moduleId: options.moduleId,
      canManageOfficial: options.canManageOfficial,
    });
    if (visibleDecks.length === 0) return [];
    const deckIds = visibleDecks.map((d) => d.id);

    const cardRows = await this.db
      .select()
      .from(flashcards)
      .where(inArray(flashcards.deckId, deckIds))
      .orderBy(asc(flashcards.createdAt))
      .all();

    const hydrated = await this.hydrateFlashcards(
      cardRows,
      userId,
      Boolean(options.canManageOfficial)
    );
    const dueCards = hydrated
      .filter((c) => c.cardState.isDue)
      .sort((a, b) => a.cardState.dueAt.localeCompare(b.cardState.dueAt));

    return options.limit ? dueCards.slice(0, options.limit) : dueCards;
  }

  async createFlashcard(
    actorUserId: string,
    deckId: string,
    input: unknown,
    options: { allowOfficial?: boolean } = {}
  ): Promise<FlashcardDto> {
    const deck = await this.assertDeckWritable(deckId, actorUserId, {
      allowOfficial: Boolean(options.allowOfficial),
    });

    const parsed = createFlashcardSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid flashcard payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { moduleId, chapterId } = await this.validateModuleAndChapter(
      parsed.data.moduleId !== undefined ? parsed.data.moduleId : deck.moduleId,
      parsed.data.chapterId !== undefined ? parsed.data.chapterId : deck.chapterId
    );

    if (parsed.data.sourceQuestionId) {
      const q = await this.db
        .select({ id: questions.id, status: questions.status })
        .from(questions)
        .where(eq(questions.id, parsed.data.sourceQuestionId))
        .get();
      if (!q || q.status !== 'published') {
        throw new FlashcardError(
          'Source question must exist and be published',
          404,
          'QUESTION_NOT_FOUND'
        );
      }
    }

    const nowIso = this.nowFn().toISOString();
    const id = `crd-${crypto.randomUUID()}`;

    await this.db
      .insert(flashcards)
      .values({
        id,
        deckId,
        frontText: parsed.data.frontText,
        backText: parsed.data.backText,
        hints: parsed.data.hints,
        moduleId,
        chapterId,
        sourceQuestionId: parsed.data.sourceQuestionId ?? null,
        sourceDocumentId: parsed.data.sourceDocumentId ?? null,
        language: parsed.data.language,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const created = (await this.db.select().from(flashcards).where(eq(flashcards.id, id)).get())!;
    return (await this.hydrateFlashcards([created], actorUserId, Boolean(options.allowOfficial)))[0]!;
  }

  async updateFlashcard(
    actorUserId: string,
    cardId: string,
    input: unknown,
    options: { allowOfficial?: boolean } = {}
  ): Promise<FlashcardDto> {
    const card = await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get();
    if (!card) {
      throw new FlashcardError('Flashcard not found', 404, 'FLASHCARD_NOT_FOUND');
    }

    await this.assertDeckWritable(card.deckId, actorUserId, {
      allowOfficial: Boolean(options.allowOfficial),
    });

    const parsed = updateFlashcardSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid flashcard update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { moduleId, chapterId } = await this.validateModuleAndChapter(
      parsed.data.moduleId !== undefined ? parsed.data.moduleId : card.moduleId,
      parsed.data.chapterId !== undefined ? parsed.data.chapterId : card.chapterId
    );

    const nowIso = this.nowFn().toISOString();
    await this.db
      .update(flashcards)
      .set({
        frontText: parsed.data.frontText ?? card.frontText,
        backText: parsed.data.backText ?? card.backText,
        hints: parsed.data.hints ?? card.hints,
        moduleId,
        chapterId,
        language: parsed.data.language ?? card.language,
        updatedAt: nowIso,
      })
      .where(eq(flashcards.id, cardId))
      .run();

    const updated = (await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get())!;
    return (await this.hydrateFlashcards([updated], actorUserId, Boolean(options.allowOfficial)))[0]!;
  }

  async deleteFlashcard(
    actorUserId: string,
    cardId: string,
    options: { allowOfficial?: boolean } = {}
  ): Promise<void> {
    const card = await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get();
    if (!card) {
      throw new FlashcardError('Flashcard not found', 404, 'FLASHCARD_NOT_FOUND');
    }

    await this.assertDeckWritable(card.deckId, actorUserId, {
      allowOfficial: Boolean(options.allowOfficial),
    });

    await this.db.delete(flashcards).where(eq(flashcards.id, cardId)).run();
  }

  async createFlashcardFromQuestion(userId: string, input: unknown): Promise<FlashcardDto> {
    const parsed = fromQuestionSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid request payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const question = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, parsed.data.questionId))
      .get();

    if (!question || question.status !== 'published') {
      throw new FlashcardError(
        'Published question not found',
        404,
        'QUESTION_NOT_FOUND'
      );
    }

    const mod = await this.db
      .select()
      .from(modules)
      .where(eq(modules.id, question.moduleId))
      .get();
    const chap = question.chapterId
      ? await this.db.select().from(chapters).where(eq(chapters.id, question.chapterId)).get()
      : undefined;

    const opts = await this.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, question.id))
      .orderBy(asc(questionOptions.sortOrder))
      .all();

    const correctOpts = opts.filter((o) => Boolean(o.isCorrect));

    // Determine target personal deck
    let targetDeckId = parsed.data.deckId;
    if (targetDeckId) {
      await this.assertDeckWritable(targetDeckId, userId, { allowOfficial: false });
    } else {
      const existingPersonal = await this.db
        .select()
        .from(decks)
        .where(
          and(
            eq(decks.ownerUserId, userId),
            eq(decks.isOfficial, false),
            eq(decks.moduleId, question.moduleId)
          )
        )
        .orderBy(asc(decks.createdAt))
        .get();

      if (existingPersonal) {
        targetDeckId = existingPersonal.id;
      } else {
        const createdDeck = await this.createDeck(userId, {
          titleFr: `Fiches d'erreurs — ${mod?.code ?? 'Révision'}`,
          titleAr: `بطاقات الأخطاء — ${mod?.code ?? 'مراجعة'}`,
          descriptionFr: mod?.titleFr ?? '',
          descriptionAr: mod?.titleAr ?? '',
          moduleId: question.moduleId,
          chapterId: question.chapterId ?? null,
        });
        targetDeckId = createdDeck.id;
      }
    }

    const answerLines = correctOpts.map((o) => `${o.label}. ${o.optionText}`);
    const backSegments: string[] = [];
    if (answerLines.length > 0) {
      backSegments.push(answerLines.join('\n'));
    }
    if (question.explanation.trim().length > 0) {
      backSegments.push(question.explanation.trim());
    }
    if (parsed.data.customNotes && parsed.data.customNotes.trim().length > 0) {
      backSegments.push(parsed.data.customNotes.trim());
    }

    const hintParts: string[] = [];
    if (parsed.data.includeHints) {
      if (mod) hintParts.push(mod.code);
      if (chap) {
        hintParts.push(question.language === 'ar' ? chap.titleAr : chap.titleFr);
      }
      if (question.sourceQuestionRef) {
        hintParts.push(question.sourceQuestionRef);
      }
    }

    return this.createFlashcard(userId, targetDeckId, {
      frontText: question.stem,
      backText: backSegments.join('\n\n') || question.stem,
      hints: hintParts.join(' · '),
      moduleId: question.moduleId,
      chapterId: question.chapterId ?? null,
      sourceQuestionId: question.id,
      language: question.language,
    });
  }

  async reviewFlashcard(
    userId: string,
    cardId: string,
    input: unknown,
    nowOverride?: Date
  ): Promise<{
    card: FlashcardDto;
    reviewLog: ReviewHistoryEntryDto;
  }> {
    const parsed = reviewFlashcardSchema.safeParse(input);
    if (!parsed.success) {
      throw new FlashcardError(
        parsed.error.issues[0]?.message ?? 'Invalid review payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const card = await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get();
    if (!card) {
      throw new FlashcardError('Flashcard not found', 404, 'FLASHCARD_NOT_FOUND');
    }
    await this.assertDeckVisible(card.deckId, userId);

    const now = nowOverride ?? this.nowFn();
    const nowIso = now.toISOString();
    const idempotencyKey = parsed.data.idempotencyKey ?? null;

    let createdLogId = '';

    try {
      await runWriteTransactionOn(this.dbOrConn, async (tx) => {
        if (idempotencyKey) {
          const dup = await tx
            .select({ id: reviewLogs.id })
            .from(reviewLogs)
            .where(
              and(
                eq(reviewLogs.userId, userId),
                eq(reviewLogs.idempotencyKey, idempotencyKey)
              )
            )
            .get();
          if (dup) {
            throw new FlashcardError(
              'Duplicate review submission blocked',
              409,
              'DUPLICATE_REVIEW'
            );
          }
        }

        const existingState = await tx
          .select()
          .from(cardStates)
          .where(and(eq(cardStates.userId, userId), eq(cardStates.flashcardId, cardId)))
          .get();

        const outcome = scheduleFsrsReview(
          existingState
            ? {
                dueAt: existingState.dueAt,
                stability: existingState.stability,
                difficulty: existingState.difficulty,
                elapsedDays: existingState.elapsedDays,
                scheduledDays: existingState.scheduledDays,
                learningSteps: existingState.learningSteps,
                reps: existingState.reps,
                lapses: existingState.lapses,
                state: existingState.state,
                lastReviewAt: existingState.lastReviewAt ?? null,
              }
            : null,
          parsed.data.rating,
          now
        );

        if (existingState) {
          await tx
            .update(cardStates)
            .set({
              dueAt: outcome.dueAt,
              stability: outcome.stability,
              difficulty: outcome.difficulty,
              elapsedDays: outcome.elapsedDays,
              scheduledDays: outcome.scheduledDays,
              learningSteps: outcome.learningSteps,
              reps: outcome.reps,
              lapses: outcome.lapses,
              state: outcome.stateAfter,
              lastReviewAt: outcome.lastReviewAt,
            })
            .where(eq(cardStates.id, existingState.id))
            .run();
        } else {
          await tx
            .insert(cardStates)
            .values({
              id: `cst-${crypto.randomUUID()}`,
              userId,
              flashcardId: cardId,
              dueAt: outcome.dueAt,
              stability: outcome.stability,
              difficulty: outcome.difficulty,
              elapsedDays: outcome.elapsedDays,
              scheduledDays: outcome.scheduledDays,
              learningSteps: outcome.learningSteps,
              reps: outcome.reps,
              lapses: outcome.lapses,
              state: outcome.stateAfter,
              lastReviewAt: outcome.lastReviewAt,
            })
            .run();
        }

        const ratingNum =
          typeof parsed.data.rating === 'number'
            ? parsed.data.rating
            : parsed.data.rating === 'again'
              ? 1
              : parsed.data.rating === 'hard'
                ? 2
                : parsed.data.rating === 'good'
                  ? 3
                  : 4;

        createdLogId = `rlog-${crypto.randomUUID()}`;
        await tx
          .insert(reviewLogs)
          .values({
            id: createdLogId,
            userId,
            flashcardId: cardId,
            rating: ratingNum,
            reviewedAt: nowIso,
            elapsedDays: outcome.elapsedDays,
            scheduledDays: outcome.scheduledDays,
            idempotencyKey,
            stateBefore: outcome.stateBefore,
            stateAfter: outcome.stateAfter,
            stabilityAfter: outcome.stability,
            difficultyAfter: outcome.difficulty,
            dueAfter: outcome.dueAt,
          })
          .run();

        // Update daily_activity flashcards_reviewed
        const dateKey = getUtcDateKey(now);
        await tx
          .insert(dailyActivity)
          .values({
            id: `act-${crypto.randomUUID()}`,
            userId,
            activityDate: dateKey,
            questionsAnswered: 0,
            flashcardsReviewed: 1,
            minutesStudied: 1,
          })
          .onConflictDoUpdate({
            target: [dailyActivity.userId, dailyActivity.activityDate],
            set: {
              flashcardsReviewed: sql`${dailyActivity.flashcardsReviewed} + 1`,
              minutesStudied: sql`${dailyActivity.minutesStudied} + 1`,
            },
          })
          .run();
      });
    } catch (err) {
      if (err instanceof FsrsError) {
        throw new FlashcardError(err.message, err.statusCode, err.code);
      }
      throw err;
    }

    const updatedCard = (await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get())!;
    const hydratedCard = (await this.hydrateFlashcards([updatedCard], userId, false))[0]!;
    const logRow = (await this.db.select().from(reviewLogs).where(eq(reviewLogs.id, createdLogId)).get())!;

    return {
      card: hydratedCard,
      reviewLog: {
        id: logRow.id,
        flashcardId: logRow.flashcardId,
        rating: logRow.rating,
        ratingLabel: ratingNumberToLabel(logRow.rating),
        reviewedAt: logRow.reviewedAt,
        elapsedDays: logRow.elapsedDays,
        scheduledDays: logRow.scheduledDays,
        stateBefore: logRow.stateBefore,
        stateAfter: logRow.stateAfter,
        stabilityAfter: logRow.stabilityAfter,
        difficultyAfter: logRow.difficultyAfter,
        dueAfter: logRow.dueAfter ?? null,
      },
    };
  }

  async getFlashcardHistory(userId: string, cardId: string): Promise<ReviewHistoryEntryDto[]> {
    const card = await this.db.select().from(flashcards).where(eq(flashcards.id, cardId)).get();
    if (!card) {
      throw new FlashcardError('Flashcard not found', 404, 'FLASHCARD_NOT_FOUND');
    }
    await this.assertDeckVisible(card.deckId, userId);

    const rows = await this.db
      .select()
      .from(reviewLogs)
      .where(and(eq(reviewLogs.userId, userId), eq(reviewLogs.flashcardId, cardId)))
      .orderBy(desc(reviewLogs.reviewedAt))
      .all();

    return rows.map((r) => ({
      id: r.id,
      flashcardId: r.flashcardId,
      rating: r.rating,
      ratingLabel: ratingNumberToLabel(r.rating),
      reviewedAt: r.reviewedAt,
      elapsedDays: r.elapsedDays,
      scheduledDays: r.scheduledDays,
      stateBefore: r.stateBefore,
      stateAfter: r.stateAfter,
      stabilityAfter: r.stabilityAfter,
      difficultyAfter: r.difficultyAfter,
      dueAfter: r.dueAfter ?? null,
    }));
  }
}
