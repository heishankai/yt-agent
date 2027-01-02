export const API_PREFIX: string;
export const MEMORY_LIMIT: { count: number; chars: number };
export const PLAN_LIMIT: { steps: number; chars: number };
export const ATTACHMENT_LIMIT: { count: number; bytes: number; textBytes: number };
export function attachmentSizeError(total: number, text: number): string | undefined;
export const ATTACHMENT_TYPES: Readonly<Record<string, string>>;
