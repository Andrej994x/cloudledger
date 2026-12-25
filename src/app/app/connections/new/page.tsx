import { ChooseConnection } from "@/features/connections/choose-connection";
import { ConnectAzureWizard } from "@/features/connections/connect-azure-wizard";
import { ConnectGraphWizard } from "@/features/connections/connect-graph-wizard";
import { ConnectSharedWizard } from "@/features/connections/connect-shared-wizard";
import { serverEnv } from "@/lib/env/server";

export const metadata = { title: "Add connection" };

export default async function Page(props: PageProps<"/app/connections/new">) {
  const { consent, source, type } = await props.searchParams;
  if (type === "graph") return <ConnectGraphWizard />;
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
