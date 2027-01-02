import type {
  DirectoryObjectType,
  DirectoryRelation,
  PermissionCheck,
} from "@/lib/domain/directory";
import { parseDirectoryRow, type DirectoryRow } from "./parse";
import { checkAssignments, parseAssignments } from "./permissions";
import {
  readApiPermissions,
  readRelation,
  type ApiPermissionRow,
  type RelationLimits,
  type RelationResult,
  type RelationRow,
  type StoredObject,
} from "./relations";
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
  /**
   * Owners, permissions, federated credentials or members of every object of a list, handed over
   * in parts. Nothing counts before the call returns.
   */
  readRelation(relation: DirectoryRelation, io: RelationIo): Promise<RelationResult>;
  /** Names of permissions, as one API publishes them; null when the tenant does not have it. */
  readApiPermissions(
    api: { id: string } | { appId: string },
    wanted: ReadonlySet<string>,
  ): Promise<ApiPermissionRow | null>;
}

export interface RelationIo {
  /** The stored objects of the list. */
  stored: () => Promise<StoredObject[]>;
  /**
   * False: each object is asked for alone from the start, because the combined request is known
   * to be refused with the application's permissions.
   */
  together?: boolean;
  save: (rows: RelationRow[]) => Promise<void>;
  order?: (ids: string[]) => Promise<string[]>;
}

export class GraphReadClient implements GraphReader {
  constructor(
    private readonly transport: GraphTransport,
    private readonly limits?: RelationLimits,
  ) {}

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

  readRelation(relation: DirectoryRelation, io: RelationIo): Promise<RelationResult> {
    return readRelation(this.transport, relation, io.stored, io.save, {
      ...(io.together === false ? { together: false } : {}),
      ...(this.limits ? { limits: this.limits } : {}),
      ...(io.order ? { order: io.order } : {}),
    });
  }

  readApiPermissions(api: { id: string } | { appId: string }, wanted: ReadonlySet<string>) {
    return readApiPermissions(this.transport, api, wanted);
  }
}
