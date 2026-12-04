import { ConnectAzureWizard } from "@/features/connections/connect-azure-wizard";
import { serverEnv } from "@/lib/env/server";

export const metadata = { title: "Connect Azure" };

export default async function Page(props: PageProps<"/app/connections/new">) {
  const { consent } = await props.searchParams;
  const env = serverEnv();
  return (
    <ConnectAzureWizard
      consentAvailable={!!env.AZURE_MULTITENANT_CLIENT_ID && !!env.AZURE_MULTITENANT_CLIENT_SECRET}
      consentError={typeof consent === "string" ? consent : undefined}
    />
  );
}
