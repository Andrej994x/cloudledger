/**
 * Keeps secrets out of provider configuration (docs/SECURITY.md, "Provider configuration").
 *
 * A secret can sit under a telling name (`adminPassword`), in a name/value pair
 * (`{ name: "DB_PASSWORD", value }`), or inside other text: a URL parameter, a connection
 * string, JSON or XML in a string, a command line. The surrounding text stays readable and the
 * secret becomes `[redacted]`. This works on names and known shapes: a secret under a harmless
 * name and without any such shape cannot be recognized.
 *
 * Applying it twice gives the same result, so a stored copy never looks changed.
 */
export const REDACTED = "[redacted]";

const SECRET_NAME = new RegExp(
  [
    "secret|password|passwd|pwd|passphrase|credential|token",
    "connectionstring|connstr|instrumentationkey|privatekey|pfxblob",
    // Left out of every stored copy since the beginning: narrowing these would make an unchanged
    // resource look changed at its next read.
    "(access|primary|secondary|shared|api)key",
    // Further names that hold a key itself; references to one (keyUri, keyName) are not here.
    "(account|admin|auth|authorization|function|host|master|query|service|signing|system)key(?!name|uri|url|vault|version|type|id$)",
    "sharedaccesssignature|sas(uri|url|key|signature)",
    "customdata|userdata|webhookur[il]",
  ].join("|"),
);
/** Names that are secrets only as a whole word. */
const SECRET_EXACT = new Set(["authorization", "cookie", "setcookie", "sas", "sig", "signature"]);

/** `DB_PASSWORD`, `api-key`, `Access Key` and `accessKey` are one spelling. */
const spelling = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export function isSecretKey(name: string): boolean {
  const n = spelling(name);
  return SECRET_EXACT.has(n) || SECRET_NAME.test(n);
}

/** URL parameters that authorize by themselves, besides names that look like a secret. */
const SECRET_PARAMETER = new Set(["key", "code", "auth", "subscriptionkey", "xamzsignature"]);

function isSecretParameter(name: string, value: string): boolean {
  // `code=404` is an error number, a function key is not.
  if (spelling(name) === "code" && /^\d{1,9}$/.test(value)) return false;
  return isSecretKey(name) || SECRET_PARAMETER.has(spelling(name));
}

/** True, false and nothing are settings, not secrets ("disablePasswordAuthentication: true"). */
function isHarmless(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    (typeof value === "string" && /^(|true|false|null|\[redacted\])$/i.test(value.trim()))
  );
}

/** Longer texts are cut before they are searched; they are stored and shown much shorter. */
const MAX_TEXT = 20_000;

/** Nothing in a text without one of these can be a secret this module recognizes. */
const HINT = /[=:@<]|%3d|-{1,2}[a-z]|eyJ|bearer|basic/i;

export function redactText(input: string, depth = 0): string {
  if (!HINT.test(input)) return input;
  let s = input.length > MAX_TEXT ? input.slice(0, MAX_TEXT) : input;

  // JSON in a string: by its own names. Unchanged JSON keeps its formatting.
  if (depth < 4 && /^\s*[[{]/.test(s)) {
    try {
      const parsed: unknown = JSON.parse(s);
      const clean = redactSecrets(parsed, depth + 1);
      return JSON.stringify(clean) === JSON.stringify(parsed) ? s : JSON.stringify(clean);
    } catch {
      // Cut or not JSON: the patterns below apply.
    }
  }

  s = s
    .replace(
      /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g,
      `${REDACTED} private key`,
    )
    // name="value", name: 'value' and the same with escaped quotes; an unfinished value too.
    .replace(
      /([A-Za-z][\w.-]{1,60})((?:\\?["'])?\s*[:=]\s*)(\\?["'])((?:(?!\3)[\s\S])*)(\3|$)/g,
      (all, name: string, between: string, open: string, value: string, close: string) =>
        isSecretKey(name) && !isHarmless(value)
          ? `${name}${between}${open}${REDACTED}${close}`
          : all,
    )
    .replace(
      /<([A-Za-z][\w:.-]{1,60})((?:\s[^<>]*)?)>([^<]+)<\/\1>/g,
      (all, name: string, attributes: string, value: string) =>
        isSecretKey(name) && !isHarmless(value)
          ? `<${name}${attributes}>${REDACTED}</${name}>`
          : all,
    )
    // Connection strings: a value reaches to the next semicolon and may hold spaces.
    .replace(
      /(^|[;"'\s])([A-Za-z][A-Za-z0-9 _.-]{1,40})=([^;"'<>]+)(?=;)/g,
      (all, before: string, name: string, value: string) =>
        isSecretKey(name) && !isHarmless(value) ? `${before}${name}=${REDACTED}` : all,
    )
    // URL parameters, also in a URL that is itself a parameter.
    .replace(
      /([?&#])([\w.~-]{1,60})=([^&#\s"'<>;]+)/g,
      (all, before: string, name: string, value: string) =>
        isSecretParameter(name, value) && !isHarmless(value) ? `${before}${name}=${REDACTED}` : all,
    )
    .replace(
      /(%(?:25)*(?:3F|26|23))([\w.~-]{1,60})(%(?:25)*3D)((?:(?!%(?:25)*(?:26|23))[^&#\s"'<>])+)/gi,
      (all, before: string, name: string, equals: string, value: string) =>
        isSecretParameter(name, value) && !isHarmless(value)
          ? `${before}${name}${equals}${REDACTED}`
          : all,
    )
    // NAME=value and the last part of a connection string.
    .replace(
      /(^|[\s;,"'(])([A-Za-z][\w.-]{1,60}|[A-Za-z]+(?: [A-Za-z]+){1,3})=([^\s;&"'<>]+)/g,
      (all, before: string, name: string, value: string) =>
        isSecretKey(name) && !isHarmless(value) ? `${before}${name}=${REDACTED}` : all,
    )
    // -Password value
    .replace(
      /(^|\s)(--?[A-Za-z][\w-]{1,60})(\s+)(?!-)("[^"]*"|'[^']*'|\S+)/g,
      (all, before: string, name: string, space: string, value: string) =>
        isSecretKey(name) && !isHarmless(value) ? `${before}${name}${space}${REDACTED}` : all,
    )
    .replace(/([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'<>]*):([^\s/@"'<>]+)@/gi, `$1:${REDACTED}@`)
    .replace(/(:\/\/)[^\s:/@"'<>[\]]{20,}@/g, `$1${REDACTED}@`)
    // Incoming webhooks authorize by their path.
    .replace(
      /(https?:\/\/(?:hooks\.slack\.com\/|[\w.-]*webhook\.office\.com\/|outlook\.office(?:365)?\.com\/webhook\/|discord(?:app)?\.com\/api\/webhooks\/))[^\s"'<>]+/gi,
      `$1${REDACTED}`,
    )
    .replace(
      /\b(Bearer|Basic)(\s+)([\w.~+/-]{16,}=*)/gi,
      (all, scheme: string, space: string, v) =>
        /\d/.test(v) ? `${scheme}${space}${REDACTED}` : all,
    )
    .replace(/\beyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]*)?/g, REDACTED);
  return s;
}

const NAME_FIELDS = new Set(["name", "key", "parametername", "headername"]);
const VALUE_FIELDS = new Set(["value", "values", "defaultvalue"]);

/** The object is `{ name: "DB_PASSWORD", value: … }`: its value fields hold a secret. */
export function namesASecret(record: Record<string, unknown>): boolean {
  return Object.entries(record).some(
    ([k, v]) => NAME_FIELDS.has(spelling(k)) && typeof v === "string" && isSecretKey(v),
  );
}

export function isValueField(key: string): boolean {
  return VALUE_FIELDS.has(spelling(key));
}

/** `["--password", "…"]`: the entry after a secret option. */
export function followsSecretOption(list: readonly unknown[], i: number): boolean {
  const before = list[i - 1];
  return typeof before === "string" && /^--?[A-Za-z][\w-]*$/.test(before) && isSecretKey(before);
}

/** A value with its secrets replaced; nothing else is dropped, reordered or shortened. */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value, depth);
  if (!value || typeof value !== "object") return value;
  if (depth > 20) return "[truncated]";
  if (Array.isArray(value))
    return value.map((v, i) =>
      followsSecretOption(value, i) && !isHarmless(v) ? REDACTED : redactSecrets(v, depth + 1),
    );
  const record = value as Record<string, unknown>;
  const pair = namesASecret(record);
  return Object.fromEntries(
    Object.entries(record).map(([k, v]) => [
      k,
      (isSecretKey(k) || (pair && isValueField(k))) && !isHarmless(v)
        ? REDACTED
        : redactSecrets(v, depth + 1),
    ]),
  );
}

/**
 * The value of a property at `path` (`properties.appSettings['DB_PASSWORD'].value`): a secret
 * name anywhere in the path makes the whole value a secret.
 */
export function redactAt(path: string, value: unknown): unknown {
  const secret = path.split(/[.[\]'"/]+/).some((part) => part !== "" && isSecretKey(part));
  return secret && !isHarmless(value) ? REDACTED : redactSecrets(value);
}
