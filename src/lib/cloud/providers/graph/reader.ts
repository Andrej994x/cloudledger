import type { DirectoryObjectType, PermissionCheck } from "@/lib/domain/directory";
import { parseDirectoryRow, type DirectoryRow } from "./parse";
import { checkAssignments, parseAssignments } from "./permissions";
import { ownPermissionsRequest, SOURCE_REQUESTS } from "./requests";
import { GraphIncompleteError, type GraphTransport } from "./transport";

/** Everything the application can ask Microsoft Graph for. */
export interface GraphReader {
  /** HTTP requests sent so far. */
  readonly requestCount: number;
  /** The connected application's own permissions; needs Application.Read.All. */
  checkPermissions(applicationId: string, now: Date): Promise<PermissionCheck>;
  /** Whether a list may be read: one row, discarded. */
  probe(type: DirectoryObjectType): Promise<void>;
  /** A complete list, or an error. Never a part of it. */
  read(type: DirectoryObjectType): Promise<DirectoryRow[]>;
}

export class GraphReadClient implements GraphReader {
  constructor(private readonly transport: GraphTransport) {}

  get requestCount() {
    return this.transport.requests;
  }

  async checkPermissions(applicationId: string, now: Date): Promise<PermissionCheck> {
    const request = ownPermissionsRequest(applicationId);
    const assignments = parseAssignments(await this.transport.readAll(request));
    if (!assignments) throw new GraphIncompleteError("malformed", request.operation);
    return checkAssignments(assignments, now.toISOString());
  }

  probe(type: DirectoryObjectType): Promise<void> {
    return this.transport.probe(SOURCE_REQUESTS[type]);
  }

  async read(type: DirectoryObjectType): Promise<DirectoryRow[]> {
    const request = SOURCE_REQUESTS[type];
    const rows = new Map<string, DirectoryRow>();
    for (const value of await this.transport.readAll(request)) {
      const row = parseDirectoryRow(type, value);
      if (!row)
        throw new GraphIncompleteError(
          "malformed",
          request.operation,
          "a row had no object ID or an unreadable credential",
        );
      rows.set(row.object_id, row);
    }
    // The application that signed in lives in this tenant, so a tenant without a single user is
    // not plausible. It is reported, never stored as "0 users".
    if (type === "user" && rows.size === 0)
      throw new GraphIncompleteError(
        "malformed",
        request.operation,
        "Microsoft returned no user at all",
      );
    return [...rows.values()];
  }
}
