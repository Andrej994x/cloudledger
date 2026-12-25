import { ChooseConnection } from "@/features/connections/choose-connection";
import { ConnectAzureWizard } from "@/features/connections/connect-azure-wizard";
import { ConnectGraphWizard } from "@/features/connections/connect-graph-wizard";
import { ConnectSharedWizard } from "@/features/connections/connect-shared-wizard";
import { tenantIdOf } from "@/lib/domain/customer-directories";
import { serverEnv } from "@/lib/env/server";

export const metadata = { title: "Add connection" };

export default async function Page(props: PageProps<"/app/connections/new">) {
  const { client, consent, source, tenant, type } = await props.searchParams;
  // Suggestions only: the form checks both against what the reader can see, and asks for the rest.
  if (type === "graph")
    return (
      <ConnectGraphWizard
        initialClientId={typeof client === "string" ? client : undefined}
        initialTenantId={tenantIdOf(tenant) ?? undefined}
      />
    );
  if (type === "shared")
    return <ConnectSharedWizard sourceId={typeof source === "string" ? source : undefined} />;
  // The Microsoft consent callback returns here with `consent` and continues with Azure.
  if (type !== "azure" && consent === undefined) return <ChooseConnection />;
  const env = serverEnv();
  return (
    <ConnectAzureWizard
      consentAvailable={!!env.AZURE_MULTITENANT_CLIENT_ID && !!env.AZURE_MULTITENANT_CLIENT_SECRET}
      consentError={typeof consent === "string" ? consent : undefined}
    />
  );
}
