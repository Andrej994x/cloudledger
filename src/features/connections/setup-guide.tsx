"use client";

import { BookOpen, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { AZURE_ROLES } from "@/lib/domain/azure-roles";
import { CONSENT_ROLES } from "@/lib/domain/directory";
import { MICROSOFT_DOCS } from "@/lib/domain/microsoft-docs";
import { GraphPermissionNames, PermissionTable } from "./wizard-parts";

/** One application for both services, or one for each (GR-11). */
export type ApplicationModel = "one" | "two";
/** What is being connected now. */
export type GuideService = "azure" | "graph" | "both";
interface GuideProps {
  model: ApplicationModel;
  service: GuideService;
  /** The application is connected already: only the approval for `service` is new. */
  existing?: boolean;
}

/**
 * Short guidance inside the wizards, with the detailed steps behind "View guide" (GR-11 UX).
 * Both follow the chosen model, so nobody reads steps for an application they do not use.
 */
export function ConnectionBasics({ model, service, existing = false }: GuideProps) {
  const facts: [string, ReactNode][] = [
    [
      "You need",
      existing ? (
        "Nothing to enter: the IDs and the secret of the connected application are used. Only the approval below is new."
      ) : (
        <>
          Directory (tenant) ID, Application (client) ID and a client secret{" "}
          {model === "one"
            ? "of one application that serves both"
            : `of an application only for ${service === "graph" ? "Microsoft Graph" : "Azure"}`}
          .
        </>
      ),
    ],
  ];
  if (service !== "graph")
    facts.push([
      "Azure",
      <>
        An Azure RBAC role: <strong>{AZURE_ROLES.reader.role}</strong> on each subscription you
        choose. It opens nothing outside that scope.
      </>,
    ]);
  if (service !== "azure")
    facts.push(
      [
        "Microsoft Graph",
        <>
          Microsoft Graph <strong>Application permissions</strong> with{" "}
          <strong>admin consent</strong>. They cover the whole tenant.
        </>,
      ],
      [
        "Why not Delegated",
        "CloudLedger synchronizes in the background, without a signed-in Microsoft user. Delegated permissions need one.",
      ],
    );
  facts.push([
    "Optional",
    service === "azure" && !existing
      ? "Microsoft Graph is not needed. Azure works without it."
      : "Azure works without Microsoft Graph, also when its approval is missing.",
  ]);
  return (
    <section aria-label="In short" className="grid gap-3 rounded-md border bg-muted/40 p-3 text-sm">
      <dl className="grid gap-2 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-x-3">
        {facts.map(([label, text]) => (
          <div key={label} className="contents">
            <dt className="font-medium">{label}</dt>
            <dd className="-mt-2 text-muted-foreground sm:mt-0">{text}</dd>
          </div>
        ))}
      </dl>
      <div>
        <SetupGuide model={model} service={service} existing={existing} />
      </div>
    </section>
  );
}

/** The detailed steps in Microsoft Entra and Azure, with Microsoft's own pages. */
export function SetupGuide({ model, service, existing = false }: GuideProps) {
  const azure = service !== "graph";
  const graph = service !== "azure";
  /** The first step after the application and its secret. */
  const next = existing ? 2 : 3;
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <BookOpen aria-hidden /> View guide
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>
            {existing
              ? `Guide: add ${azure ? "Azure" : "Microsoft Graph"} to the connected application`
              : model === "one"
                ? "Guide: one App Registration for Azure and Microsoft Graph"
                : `Guide: an App Registration for ${azure ? "Azure" : "Microsoft Graph"}`}
          </SheetTitle>
          <SheetDescription>
            Steps in the client&apos;s Microsoft tenant. Compared with Microsoft&apos;s
            documentation on 25 December 2026; its pages are linked at each step.
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-6 px-5 pt-4 pb-6 text-sm">
          <Part title="What you need">
            <ul className="grid list-disc gap-1.5 pl-5">
              {existing ? (
                <li>
                  The application that is already connected. Its IDs and its secret are not entered
                  again.
                </li>
              ) : (
                <>
                  <li>
                    <strong>Directory (tenant) ID</strong> and{" "}
                    <strong>Application (client) ID</strong>: on the Overview page of the App
                    Registration.
                  </li>
                  <li>
                    <strong>Client secret value</strong>: shown once, when it is created. The Secret
                    ID next to it is something else.
                  </li>
                </>
              )}
              <li>
                Somebody who may approve it:{" "}
                {azure &&
                  "for Azure, an Owner, User Access Administrator or Role Based Access Control Administrator of the subscription"}
                {azure && graph && "; "}
                {graph && `for Microsoft Graph, a ${CONSENT_ROLES}`}.
              </li>
            </ul>
          </Part>

          {existing ? (
            <Part title="1. Find the application">
              <p>
                In the Microsoft Entra admin center, open{" "}
                <Path>Entra ID → App registrations → All applications</Path> and search for the
                Application (client) ID that CloudLedger shows. Do not register another application
                and do not create another secret.
              </p>
            </Part>
          ) : (
            <>
              <Part
                title="1. Register the application"
                docs={[["Register an application", "register"]]}
              >
                <ol className="grid list-decimal gap-1.5 pl-5">
                  <li>
                    In the Microsoft Entra admin center, open{" "}
                    <Path>Entra ID → App registrations → New registration</Path>.
                  </li>
                  <li>
                    Enter a name, for example{" "}
                    <code>{azure ? "CloudLedger-Reader" : "CloudLedger-Graph-Reader"}</code>. Under
                    Supported account types, choose <strong>Single tenant only</strong>. No redirect
                    URI.
                  </li>
                  <li>
                    Select <strong>Register</strong> and copy the two IDs from the Overview page.
                  </li>
                </ol>
              </Part>

              <Part title="2. Create a client secret" docs={[["Add a client secret", "secret"]]}>
                <ol className="grid list-decimal gap-1.5 pl-5">
                  <li>
                    Open{" "}
                    <Path>Certificates &amp; secrets → Client secrets → New client secret</Path>.
                  </li>
                  <li>Choose when it expires. Microsoft recommends less than 12 months.</li>
                  <li>
                    Copy the <strong>Value</strong>. Microsoft never shows it again.
                  </li>
                </ol>
              </Part>
            </>
          )}

          {azure && (
            <Part
              title={`${next}. Azure: assign the role`}
              docs={[["Assign Azure roles", "assignRole"]]}
              note="For every subscription to monitor. CloudLedger reads only those."
            >
              <ol className="grid list-decimal gap-1.5 pl-5">
                <li>
                  In the Azure portal, open the subscription, then{" "}
                  <Path>Access control (IAM) → Add → Add role assignment</Path>.
                </li>
                <li>
                  On the Role tab, select <strong>{AZURE_ROLES.reader.role}</strong>.
                </li>
                <li>
                  On the Members tab, choose <strong>User, group, or service principal</strong>,
                  then <strong>Select members</strong>, and search for the name of the application.
                </li>
                <li>
                  Select <strong>Review + assign</strong>.
                </li>
              </ol>
            </Part>
          )}

          {graph && (
            <Part
              title={`${azure ? next + 1 : next}. Microsoft Graph: add the permissions and grant consent`}
              docs={[
                ["Add permissions", "addPermissions"],
                ["Grant admin consent", "adminConsent"],
              ]}
            >
              <ol className="grid list-decimal gap-1.5 pl-5">
                <li>
                  In the App Registration, open{" "}
                  <Path>API permissions → Add a permission → Microsoft Graph</Path>.
                </li>
                <li>
                  Choose <strong>Application permissions</strong>, not Delegated permissions.
                </li>
                <li>
                  Select <GraphPermissionNames />, then <strong>Add permissions</strong>.
                </li>
                <li>
                  A {CONSENT_ROLES} selects <strong>Grant admin consent for</strong> the tenant on
                  the same page and confirms. An Application Administrator cannot do this for
                  Microsoft Graph Application permissions.
                </li>
                <li>
                  Check that every permission has the type <strong>Application</strong> and shows
                  that consent was granted. A permission added later needs consent again.
                </li>
              </ol>
            </Part>
          )}

          {graph && (
            <Part
              title="Why Application permissions"
              docs={[["Delegated and application permissions", "permissionTypes"]]}
            >
              <p>
                A Delegated permission works on behalf of a person who is signed in and sees what
                that person may see. CloudLedger synchronizes in the background, when nobody is
                signed in to Microsoft, so it needs permissions of the application itself. They are
                not limited to one user: each one opens its data for the whole tenant.
              </p>
            </Part>
          )}

          {graph && (
            <Part
              title="What each permission opens"
              docs={[["Permissions reference", "permissionReference"]]}
              note="If Microsoft refuses one, that list is not read and the others are. Data read earlier stays, with its date. CloudLedger never asks for more on its own."
            >
              <PermissionTable />
            </Part>
          )}

          <Part title="One or two App Registrations">
            {model === "one" ? (
              <ul className="grid list-disc gap-1.5 pl-5">
                <li>
                  <strong>Shared:</strong> the application, its secret and the secret&apos;s expiry
                  date. Whoever obtains the secret can use everything approved for Azure and for
                  Microsoft Graph.
                </li>
                <li>
                  <strong>Separate in CloudLedger:</strong> status, data, synchronizations and
                  disconnecting. Replacing the secret changes it for both.
                </li>
                <li>
                  <strong>Separate in Microsoft:</strong> the two approvals. An Azure role gives no
                  Microsoft Graph permission, and the other way round.
                </li>
              </ul>
            ) : (
              <ul className="grid list-disc gap-1.5 pl-5">
                <li>
                  <strong>Nothing is shared.</strong> Azure and Microsoft Graph have their own
                  application, secret and approval. An exposed secret opens only its own service.
                </li>
                <li>
                  Do not use the same application for both here. If one shared identity is
                  acceptable, choose One App Registration under Add connection.
                </li>
              </ul>
            )}
          </Part>

          <Part
            title="Taking the access back"
            docs={[
              ...(azure ? ([["Remove an Azure role assignment", "removeRole"]] as const) : []),
              ...(graph ? ([["Revoke consent", "revokeConsent"]] as const) : []),
            ]}
          >
            <p>
              Disconnecting in CloudLedger deletes the stored secret and stops the reading. The
              application, its {azure && "role assignments"}
              {azure && graph && " and "}
              {graph && "consent"} stay in Microsoft until they are removed there.
            </p>
          </Part>
        </div>
      </SheetContent>
    </Sheet>
  );
}

const Path = ({ children }: { children: ReactNode }) => (
  <strong className="font-medium">{children}</strong>
);

function Part({
  title,
  note,
  docs = [],
  children,
}: {
  title: string;
  note?: string;
  docs?: readonly (readonly [string, keyof typeof MICROSOFT_DOCS])[];
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <h3 className="font-medium">{title}</h3>
      <div className="text-muted-foreground [&_strong]:text-foreground">{children}</div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {docs.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {docs.map(([label, key]) => (
            <li key={key}>
              <a
                href={MICROSOFT_DOCS[key]}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-primary hover:underline pointer-coarse:min-h-8"
              >
                Microsoft: {label}
                <ExternalLink aria-hidden className="size-3" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
