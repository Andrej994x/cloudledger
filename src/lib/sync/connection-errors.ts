/** The connection itself is not usable (no credential, wrong model); repeating does not help. */
export class ConnectionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionConfigError";
  }
}
