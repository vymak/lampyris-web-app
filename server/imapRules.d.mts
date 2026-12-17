// Types of imapRules.mjs for the TypeScript tests.
export interface MatchableRule {
  from: string;
  subject?: string | null;
}
export declare function fold(text: string | null | undefined): string;
export declare function globMatches(pattern: string, text: string): boolean;
export declare function senderMatches(pattern: string | null | undefined, address: string | null | undefined): boolean;
export declare function subjectMatches(contains: string | null | undefined, subject: string | null | undefined): boolean;
export declare function matchRule<R extends MatchableRule>(rules: readonly R[], message: { from: string | null | undefined; subject: string | null | undefined }): R | null;
export declare function extensionOf(name: string | null | undefined): string;
export declare function normalizeExtensions(list: unknown): string[];
export declare function wantedAttachment(name: string, extensions: readonly string[]): boolean;
