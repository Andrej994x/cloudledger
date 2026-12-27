import { ConnectFlow } from "@/features/connections/connect-flow";
import { asSee } from "@/features/connections/connect-path";
import { tenantIdOf } from "@/lib/domain/customer-directories";
import { serverEnv } from "@/lib/env/server";

export const metadata = { title: "Add connection" };

const text = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function Page(props: PageProps<"/app/connections/new">) {
  const { client, consent, direct, see, source, tenant, then } = await props.searchParams;
  const env = serverEnv();
  return (
    // Suggestions only: the flow checks them against what the reader can see.
    <ConnectFlow
      client={text(client)}
      // The Microsoft consent callback returns here with `consent` and continues with Azure.
      see={consent === undefined ? asSee(see) : then === "directory" ? "both" : "azure"}
      source={text(source)}
      tenant={tenantIdOf(tenant) ?? undefined}
      direct={direct === "1"}
      consentAvailable={!!env.AZURE_MULTITENANT_CLIENT_ID && !!env.AZURE_MULTITENANT_CLIENT_SECRET}
      consentError={text(consent)}
    />
  );
}
