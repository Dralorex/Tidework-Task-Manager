export const PASSWORD_RESET_NEUTRAL_MESSAGE =
  "If that account has an email, we sent a 6-digit code. Check your inbox and spam.";

export const PASSWORD_RESET_USERNAME_ONLY_HELP =
  "Username-only accounts have no email, so a reset code cannot be sent. Sign in and add an email in Settings, or ask a workspace owner or admin to help you recover the account.";

export const PASSWORD_RESET_RETRY_MESSAGE =
  "Couldn’t start a password reset. Try again in a moment.";

/** Unknown accounts and username-only accounts share the same public result. */
export function passwordResetPublicResult(
  user: { email: string | null } | null,
): "neutral" | "send" {
  if (!user?.email) return "neutral";
  return "send";
}
