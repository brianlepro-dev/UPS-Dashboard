import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    linked: { microsoft: boolean };
    user?: DefaultSession["user"];
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    ms?: boolean;
  }
}
