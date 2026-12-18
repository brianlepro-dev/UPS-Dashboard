import NextAuth from "next-auth";
import type { NextAuthConfig } from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";

/**
 * Sign-in: Microsoft Entra ID only (Blueair accounts). JWT session, no database.
 * Scopes are identity only (no mail access): openid profile email User.Read.
 * Set AUTH_MICROSOFT_ENTRA_ID_TENANT_ID to the Blueair tenant GUID so only
 * Blueair accounts can sign in.
 */
const MS_TENANT = process.env.AUTH_MICROSOFT_ENTRA_ID_TENANT_ID || "organizations";

const providers: NextAuthConfig["providers"] = [];
if (process.env.AUTH_MICROSOFT_ENTRA_ID_ID && process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET) {
  providers.push(
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
      issuer: `https://login.microsoftonline.com/${MS_TENANT}/v2.0`,
      authorization: { params: { scope: "openid profile email User.Read" } },
    }),
  );
}

export const authConfig: NextAuthConfig = {
  trustHost: true,
  session: { strategy: "jwt" },
  providers,
  callbacks: {
    async jwt({ token, account }) {
      if (account?.provider === "microsoft-entra-id") token.ms = true;
      return token;
    },
    async session({ session, token }) {
      session.linked = { microsoft: Boolean(token.ms) };
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);

/** Whether Microsoft sign-in is configured (server-side only). */
export function getProviderAvailability() {
  return {
    microsoft: Boolean(process.env.AUTH_MICROSOFT_ENTRA_ID_ID && process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET),
  };
}

export type ProviderAvailability = ReturnType<typeof getProviderAvailability>;
