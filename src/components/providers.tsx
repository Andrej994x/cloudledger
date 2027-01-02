"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { useState, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PasswordPolicyNotice } from "@/features/auth/password-policy-notice";
import { ForgetOnLeave } from "@/features/live/forget-on-leave";
import { StepUpDialog } from "@/features/mfa/step-up-dialog";
import { isMfaRequired, isStepUpRequired, mfaUrl } from "@/lib/mfa/step-up";
import { isSessionEnded, SESSION_ENDED_PATH } from "@/lib/supabase/session-ended";

/**
 * A request rejected because the session ended elsewhere: sign in again. One rejected
 * because this session has not verified an authenticator: verify it first.
 */
function onError(error: unknown) {
  if (isSessionEnded(error)) window.location.assign(SESSION_ENDED_PATH);
  else if (isMfaRequired(error))
    window.location.assign(mfaUrl(window.location.pathname + window.location.search));
}

/** `nonce`: this request's CSP nonce, for next-themes' inline theme script. */
export function Providers({ children, nonce }: { children: ReactNode; nonce?: string }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({ onError }),
        mutationCache: new MutationCache({ onError }),
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            retry: (count, error) =>
              count < 2 &&
              !isSessionEnded(error) &&
              !isMfaRequired(error) &&
              !isStepUpRequired(error) &&
              !(error instanceof Error && /permission|not available/i.test(error.message)),
          },
        },
      }),
  );
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      nonce={nonce}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={300}>
          {children}
          <StepUpDialog />
          <PasswordPolicyNotice />
          <ForgetOnLeave />
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
