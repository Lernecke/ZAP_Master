import {
  sendVerificationEmailMailpit,
  sendMagicLinkEmailMailpit,
  sendResetPasswordEmailMailpit,
} from '@/lib/mail/mailpit-client'

/** Password reset token validity: 1 hour (3600 seconds) — FA01 */
export const RESET_PASSWORD_TOKEN_EXPIRES_IN_SECONDS = 3600

/** Child Magic Link validity: 24 hours — FA05 */
export const CHILD_MAGIC_LINK_EXPIRES_IN_MS = 24 * 60 * 60 * 1000

/** Trusted OAuth account-linking settings — FA02 */
export const AUTH_ACCOUNT_LINKING_CONFIG = {
  enabled: true,
  trustedProviders: ['google'] as string[],
}

/** Magic Link plugin security settings — FA02 & NF01 */
export const MAGIC_LINK_SECURITY_CONFIG = {
  disableSignUp: true,
} as const

/**
 * Persistent database-backed rate-limiting configuration for Better Auth (NF01).
 *
 * Uses PostgreSQL (`public."rateLimit"`) instead of process-local memory so limits
 * survive cold starts and are shared across all serverless/multi-instance deployments.
 *
 * In addition to the global limit (100 req / 60s), Better Auth enforces stricter
 * built-in rules on sensitive auth endpoints:
 * - `/sign-in/*`, `/sign-up/*`, `/change-password*`, `/change-email*`: 3 req / 10s
 * - `/request-password-reset`, `/forget-password*`, `/send-verification-email`: 3 req / 60s
 * - `/sign-in/magic-link` (magicLink plugin): 5 req / 60s
 */
export const AUTH_RATE_LIMIT_CONFIG = {
  enabled: true,
  window: 60,
  max: 100,
  storage: 'database' as const,
  modelName: 'rateLimit' as const,
}

export interface MagicLinkLookupContext {
  context?: {
    internalAdapter?: {
      findUserByEmail: (email: string) => Promise<{ user?: unknown } | null>
    }
  }
}

/**
 * Sends a Magic Link email ONLY if an account with the given email already exists.
 * Silently returns (without throwing) when no user is found, preventing account enumeration (NF01).
 */
export async function dispatchMagicLinkIfAccountExists(
  params: { email: string; url: string },
  ctx?: MagicLinkLookupContext
): Promise<{ sent: boolean }> {
  if (ctx?.context?.internalAdapter) {
    const existingUser = await ctx.context.internalAdapter.findUserByEmail(params.email)
    if (!existingUser?.user) {
      console.log(`[MagicLink] Skipped sending magic link to ${params.email} - no account found`)
      return { sent: false }
    }
  }
  await sendMagicLinkEmailMailpit({ email: params.email, url: params.url })
  return { sent: true }
}

export async function dispatchResetPasswordEmail(params: {
  user: { email: string }
  url: string
}): Promise<void> {
  await sendResetPasswordEmailMailpit({ email: params.user.email, url: params.url })
}

export async function dispatchVerificationEmail(params: {
  user: { email: string }
  url: string
}): Promise<void> {
  await sendVerificationEmailMailpit({ email: params.user.email, url: params.url })
}
