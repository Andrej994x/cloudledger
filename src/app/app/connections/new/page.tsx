import { ConnectAzureWizard } from "@/features/connections/connect-azure-wizard";
import { ConnectGraphWizard } from "@/features/connections/connect-graph-wizard";
import { asSee } from "@/features/connections/connect-path";
import { ConnectSharedWizard } from "@/features/connections/connect-shared-wizard";
import { ConnectStart } from "@/features/connections/connect-start";
import { tenantIdOf } from "@/lib/domain/customer-directories";
import { serverEnv } from "@/lib/env/server";

export const metadata = { title: "Add connection" };

export default async function Page(props: PageProps<"/app/connections/new">) {
  const { client, consent, see, source, tenant, then, type } = await props.searchParams;
  // Suggestions only: the forms check them against what the reader can see, and ask for the rest.
  const initialClientId = typeof client === "string" ? client : undefined;
  if (type === "graph")
    return (
      <ConnectGraphWizard
        initialClientId={initialClientId}
        initialTenantId={tenantIdOf(tenant) ?? undefined}
      />
    );
  if (type === "shared")
    return (
      <ConnectSharedWizard
        sourceId={typeof source === "string" ? source : undefined}
        initialClientId={initialClientId}
      />
    );
  // The Microsoft consent callback returns here with `consent` and continues with Azure.
  if (type !== "azure" && consent === undefined)
    return <ConnectStart initialClientId={initialClientId} initialSee={asSee(see)} />;
  const env = serverEnv();
  return (
    <ConnectAzureWizard
      initialClientId={initialClientId}
      thenDirectory={then === "directory"}
      consentAvailable={!!env.AZURE_MULTITENANT_CLIENT_ID && !!env.AZURE_MULTITENANT_CLIENT_SECRET}
      consentError={typeof consent === "string" ? consent : undefined}
    />
  );
}
