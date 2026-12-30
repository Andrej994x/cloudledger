import { LINKED_DIRECTORIES, ONBOARDING_CONNECTIONS } from "../azure-fixtures";

/**
 * The directories of the onboarding rehearsal: plain data, also read by the browser test. Client
 * A signs in to its own tenant with the application of its Azure connection; its customer
 * directory and client B's tenant have applications of their own. The sizes stand around the
 * 1,000 rows a single database answer can hold.
 */
export interface Directory {
  key: string;
  tenantId: string;
  appId: string;
  secret: string;
  users: number;
  groups: number;
  applications: number;
  servicePrincipals: number;
}
const { a, b } = ONBOARDING_CONNECTIONS;
export const DIRECTORIES = {
  staff: {
    key: "DIR-E1",
    tenantId: a.tenantId,
    appId: a.appId,
    secret: a.secret,
    users: 1204,
    groups: 37,
    applications: 41,
    servicePrincipals: 1350,
  },
  shoppers: {
    key: "DIR-E2",
    tenantId: LINKED_DIRECTORIES.connected.tenantId,
    appId: "e2e2e2e2-0000-4000-8000-e2ffffffffff",
    secret: "TEST_ONLY_mock_graph_e2",
    users: 2310,
    groups: 12,
    applications: 8,
    servicePrincipals: 1012,
  },
  other: {
    key: "DIR-F1",
    tenantId: b.tenantId,
    appId: "f1f1f1f1-0000-4000-8000-f1ffffffffff",
    secret: "TEST_ONLY_mock_graph_f1",
    users: 1001,
    groups: 1005,
    applications: 1003,
    servicePrincipals: 1000,
  },
} satisfies Record<string, Directory>;
export type DirectoryKey = keyof typeof DIRECTORIES;
