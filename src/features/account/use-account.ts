"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { AVATAR_BUCKET, AVATAR_URL_TTL_SECONDS } from "@/lib/account/avatar";
import { lastAuthenticatedAt } from "@/lib/account/reauth";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/database";

type Db = SupabaseClient<Database>;

export interface LinkedIdentity {
  /** `auth.identities.identity_id`. */
  identityId: string;
  provider: string;
  email: string | null;
}

export interface AccountInfo {
  id: string;
  email: string;
  /** Pending address of an email change awaiting confirmation. */
  newEmail: string | null;
  emailConfirmed: boolean;
  hasPassword: boolean;
  identities: LinkedIdentity[];
  /**
   * Newest confirming sign-in of this session (password or emailed code; seconds since the
   * epoch), from the token's `amr`. A Google sign-in does not count (OD-09).
   */
  lastSignInAt: number | null;
  /**
   * Two-step verification applies (an authenticator is set up, or the user belongs to an
   * organization with real data): sensitive changes are confirmed with an authenticator code.
   */
  mfaRequired: boolean;
}

export const ACCOUNT_QUERY_KEY = ["account"] as const;

/**
 * The signed-in user's account as Supabase Auth reports it (`getUser` asks the Auth server,
 * so a pending email change and linked identities are current), plus whether a password is
 * set (`account_auth_methods`, which only ever describes the caller).
 */
export async function loadAccount(db: Db): Promise<AccountInfo> {
  const [{ data, error }, methods, claims, mfa] = await Promise.all([
    db.auth.getUser(),
    db.rpc("account_auth_methods").maybeSingle(),
    db.auth.getClaims(),
    db.rpc("mfa_status").maybeSingle(),
  ]);
  if (error || !data.user) throw error ?? new Error("Not signed in");
  if (methods.error) throw methods.error;
  if (mfa.error) throw mfa.error;
  const user = data.user;
  return {
    id: user.id,
    email: user.email ?? "",
    newEmail: user.new_email ?? null,
    emailConfirmed: methods.data?.email_confirmed ?? Boolean(user.email_confirmed_at),
    hasPassword: methods.data?.has_password ?? false,
    identities: (user.identities ?? []).map((i) => ({
      identityId: i.identity_id,
      provider: i.provider,
      email: typeof i.identity_data?.email === "string" ? i.identity_data.email : null,
    })),
    lastSignInAt: lastAuthenticatedAt(claims.data?.claims?.amr),
    mfaRequired: mfa.data?.mfa_required ?? false,
  };
}

export function useAccount() {
  return useQuery({
    queryKey: ACCOUNT_QUERY_KEY,
    queryFn: () => loadAccount(createClient()),
    staleTime: 30_000,
  });
}

export function useRefreshAccount() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: ACCOUNT_QUERY_KEY }), [qc]);
}

/**
 * Short-lived signed URL for a profile picture (the bucket is private). Null while loading,
 * without a picture, or when the file cannot be read; callers then show initials.
 */
export function useAvatarUrl(path: string | null | undefined): string | null {
  const { data } = useQuery({
    queryKey: ["avatar-url", path],
    enabled: Boolean(path),
    staleTime: (AVATAR_URL_TTL_SECONDS - 300) * 1000,
    gcTime: (AVATAR_URL_TTL_SECONDS - 300) * 1000,
    retry: false,
    queryFn: async () => {
      const { data: signed, error } = await createClient()
        .storage.from(AVATAR_BUCKET)
        .createSignedUrl(path!, AVATAR_URL_TTL_SECONDS);
      if (error) return null;
      return signed.signedUrl;
    },
  });
  return data ?? null;
}
