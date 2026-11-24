/**
 * Optional AIProvider interface.
 * Disabled by default in Phase 0. Grading, mastery, and spaced repetition
 * must never depend on AI calls.
 */
export interface AIExplanationRequest {
  stem: string;
  locale: 'fr' | 'ar';
}

export interface AIProvider {
  readonly enabled: boolean;
  readonly name: string;
  generateStudyNote?(input: AIExplanationRequest): Promise<string>;
}

export class DisabledAIProvider implements AIProvider {
  readonly enabled = false;
  readonly name = 'disabled';

  async generateStudyNote(): Promise<string> {
    throw new Error('AIProvider is disabled in Phase 0');
  }
}

export function getAIProvider(): AIProvider {
  return new DisabledAIProvider();
}
