import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { GoogleIcon } from "@/features/auth/auth-inputs";
import type { AccountInfo } from "./use-account";

/**
 * Sign-in methods on the account, read-only (OD-06). Supabase Auth manual linking is off
 * (`enable_manual_linking = false`), so neither the app nor a direct Auth API call can connect
 * or disconnect a sign-in method: both answer 404 `manual_linking_disabled`. Google is
 * connected automatically when the user signs in with Google using the same verified email
 * address. A sign-in method cannot be removed, by the user or by support (Supabase Auth has
 * no server-side unlink).
 */
export function ConnectedAccounts({ account }: { account: AccountInfo }) {
  const google = account.identities.find((i) => i.provider === "google");
  const passwordUsable = account.hasPassword && account.emailConfirmed;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Sign-in methods</CardTitle>
          <CardDescription>
            Ways you can sign in to this account. Signing in with Google using this account&apos;s
            email address connects Google automatically. Sign-in methods cannot be connected or
            removed here.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          <MethodRow
            icon={<KeyRound aria-hidden className="size-4 text-muted-foreground" />}
            title="Email and password"
            detail={account.email}
            status={
              passwordUsable ? (
                <Badge variant="success">Active</Badge>
              ) : (
                <Badge variant="muted">No password</Badge>
              )
            }
          />
          <MethodRow
            icon={<GoogleIcon />}
            title="Google"
            detail={google ? (google.email ?? "Connected") : "Not connected"}
            status={google ? <Badge variant="success">Connected</Badge> : null}
          />
        </ul>
      </CardContent>
    </Card>
  );
}

function MethodRow({
  icon,
  title,
  detail,
  status,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  status?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-surface">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {title} {status}
        </p>
        <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{detail}</p>
      </div>
    </li>
  );
}
