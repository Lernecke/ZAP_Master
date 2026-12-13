import { betterAuth } from "better-auth"
import { magicLink } from "better-auth/plugins"
import { Pool, types, type CustomTypesConfig } from "pg"
import {
  RESET_PASSWORD_TOKEN_EXPIRES_IN_SECONDS,
  AUTH_ACCOUNT_LINKING_CONFIG,
  AUTH_RATE_LIMIT_CONFIG,
  MAGIC_LINK_SECURITY_CONFIG,
  dispatchMagicLinkIfAccountExists,
  dispatchResetPasswordEmail,
  dispatchVerificationEmail,
} from "@/lib/auth/options"

import { passkey } from "@better-auth/passkey"

const databaseUrl =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres"

// Pool-scoped BIGINT (int8) parser so PostgreSQL returns Better Auth's
// `rateLimit."lastRequest"` epoch-ms timestamp as a JS number rather than a string
// (otherwise `lastRequest + windowInMs` in Better Auth concatenates strings in X-Retry-After).
const authPoolTypes: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => {
    if (oid === types.builtins.INT8) {
      return (val: string) => Number(val)
    }
    return types.getTypeParser(oid, format)
  }) as CustomTypesConfig["getTypeParser"],
}

const pool = new Pool({
  connectionString: databaseUrl,
  types: authPoolTypes,
})

export const auth = betterAuth({
  database: pool,
  secret:
    process.env.BETTER_AUTH_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "zap-v2-better-auth-secret-key-32chars-minimum",
  baseURL: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || process.env.AUTH_GOOGLE_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || process.env.AUTH_GOOGLE_SECRET || "",
    },
  },
  account: {
    accountLinking: AUTH_ACCOUNT_LINKING_CONFIG,
  },
  rateLimit: AUTH_RATE_LIMIT_CONFIG,
  advanced: {
    generateId: () => crypto.randomUUID(),
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
    },
  } as unknown as Record<string, unknown>,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_EXPIRES_IN_SECONDS,
    sendResetPassword: async ({ user, url }: { user: { email: string }; url: string }) => {
      await dispatchResetPasswordEmail({ user, url })
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }: { user: { email: string }; url: string }) => {
      await dispatchVerificationEmail({ user, url })
    },
  },
  plugins: [
    magicLink({
      disableSignUp: MAGIC_LINK_SECURITY_CONFIG.disableSignUp,
      sendMagicLink: async ({ email, url }, ctx) => {
        await dispatchMagicLinkIfAccountExists({ email, url }, ctx)
      },
    }),
    passkey(),
  ],
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "user",
      },
      firstName: {
        type: "string",
        required: false,
        fieldName: "first_name",
      },
      lastName: {
        type: "string",
        required: false,
        fieldName: "last_name",
      },
      phone: {
        type: "string",
        required: false,
      },
      avatarUrl: {
        type: "string",
        required: false,
        fieldName: "avatar_url",
      },
      gender: {
        type: "string",
        required: false,
      },
      birthDate: {
        type: "string",
        required: false,
        fieldName: "birth_date",
      },
      schoolName: {
        type: "string",
        required: false,
        fieldName: "school_name",
      },
      classLevel: {
        type: "string",
        required: false,
        fieldName: "class_level",
      },
      bio: {
        type: "string",
        required: false,
      },
      themePreference: {
        type: "string",
        required: false,
        defaultValue: "light",
        fieldName: "theme_preference",
      },
      accountType: {
        type: "string",
        required: false,
        defaultValue: "parent_solo",
        fieldName: "account_type",
      },
      parentId: {
        type: "string",
        required: false,
        fieldName: "parent_id",
      },
    },
  },
})

