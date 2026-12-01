export const CHAT_RETENTION_OPTIONS = [
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "3m", label: "3 months", days: 92 },
  { id: "6m", label: "6 months", days: 183 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "manual", label: "Manual", days: null },
] as const;

export type ChatRetentionId = (typeof CHAT_RETENTION_OPTIONS)[number]["id"];

export function parseChatRetention(value: string): ChatRetentionId | null {
  return CHAT_RETENTION_OPTIONS.some((option) => option.id === value)
    ? (value as ChatRetentionId)
    : null;
}
