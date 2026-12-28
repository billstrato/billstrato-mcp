/**
 * What a tool answers goes to the company behind the agent. So no answer and no
 * error says who a customer is: values of personal fields become [hidden],
 * e-mail addresses, IBANs and phone numbers are hidden in every text, and an
 * app_user_id that could be a name or an address becomes an alias, which the
 * tools take back. The hosted server works the same way (server/mcp/privacy.go).
 */
import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from "node:crypto";

export const HIDDEN = "[hidden]";
const ALIAS = "alias_";
const MAC_BYTES = 16;

const set = (words: string) => new Set(words.split(" "));
/** Personal wherever they stand in the name of a field. */
const WORDS = set(
  "email mail phone mobile telephone fax iban bic swift address addresses street postal postcode zip zipcode city cities line1 line2 birth birthday birthdate dob ssn passport gender salutation firstname lastname fullname surname forename nickname username recipient cardholder holder ip note comment remark feedback",
);
/** Personal as a whole: people, and fields a project fills with anything. */
const FIELDS = set(
  "attributes metadata custom_data custom_fields traits shipping payer buyer contact contacts tax_id vat_id vat_number account_number routing_number sort_code last4 user_agent login receipt_url invoice_url invoice_pdf hosted_invoice_url management_url portal_url",
);
/** Before "name" they make it the name of a thing. */
const THINGS = set("product plan price project event file tool entitlement offering package discount role permission environment country currency provider category brand app feature");
const ID_WORDS = set("user usr uid id u c cus cust customer client member account acct acc app test demo guest anon anonymous erased device install player tenant org team workspace company auth0 oauth2");
const IDS = set("app_user_id");
/** A reason a program wrote. Everything else was typed by somebody. */
const CODE = /^[a-z0-9]+(?:[_:.-][a-z0-9]+)*$/;

const EMAIL = /[\p{L}\p{N}._%+'-]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/giu;
const PHONE = /\+[1-9](?:[ ()./-]{0,3}[0-9]){7,14}/g;
const IBAN = /\b[A-Z]{2}[0-9]{2}(?:[ .-]{0,2}[A-Z0-9])+/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Length of an IBAN per country (ISO 13616). */
const IBAN_LENGTHS = new Map(
  "AD24AE23AL28AT20AZ28BA20BE16BG22BH22BI27BR29BY28CH21CR22CY28CZ24DE22DJ27DK18DO28EE20EG29ES24FI18FK18FO18FR27GB22GE22GI23GL18GR27GT28HR21HU28IE22IL23IQ23IS26IT27JO30KW30KZ20LB28LC32LI21LT20LU20LV21LY25MC27MD24ME22MK19MN20MR27MT31MU30NI28NL18NO15OM23PK24PL28PS29PT25QA29RO24RS22RU33SA24SC31SD18SE24SI19SK24SM27SO23ST25SV28TL23TN24TR26UA29VA22VG24XK20YE30"
    .match(/.{4}/g)!
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);

const wordsOf = (field: string) =>
  field
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1_$2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1_$2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export function isPersonal(field: string): boolean {
  const words = wordsOf(field);
  if (!words.length) return false;
  if (FIELDS.has(words.join("_"))) return true;
  if (/^names?$/.test(words.at(-1)!) && (words.length === 1 || !THINGS.has(words.at(-2)!))) return true;
  return words.some((word) => WORDS.has(word) || WORDS.has(word.replace(/s$/, "")));
}

function isIban(compact: string): boolean {
  let rest = 0;
  for (const c of (compact.slice(4) + compact.slice(0, 4)).toUpperCase()) for (const digit of c >= "A" ? String(c.charCodeAt(0) - 55) : c) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1;
}

/** Hides e-mail addresses, phone numbers and IBANs in any text. */
export function hidePatterns(text: string): string {
  const clean = text.replace(EMAIL, HIDDEN).replace(PHONE, HIDDEN);
  // The match runs on into the words after an IBAN: its country says where it ends.
  const accounts = (part: string): string =>
    part.replace(IBAN, (found) => {
      const length = IBAN_LENGTHS.get(found.slice(0, 2).toUpperCase()) ?? 0;
      let end = 0;
      let compact = "";
      while (end < found.length && compact.length < length) {
        if (/[A-Z0-9]/i.test(found[end]!)) compact += found[end];
        end++;
      }
      if (length && compact.length === length && isIban(compact)) return HIDDEN + accounts(found.slice(end));
      const next = found.slice(4).search(/(?<![A-Z0-9])[A-Z]{2}[0-9]{2}/i);
      return next < 0 ? found : found.slice(0, 4 + next) + accounts(found.slice(4 + next));
    });
  return accounts(clean);
}

/** Up to nine digits number the rows of a table, sixteen and more are generated. Between them lie the phone numbers. */
const isCounter = (text: string) => /^(?:0?[0-9]{1,5}|[1-9][0-9]{5,8}|[0-9]{16,20})$/.test(text);

/** Whether an id plainly names nobody: a number, a UUID, a long hexadecimal id, with words such as user_ around it. */
export function isOpaque(id: string): boolean {
  return id
    .replace(UUID, " ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((part) => {
      const number = part.replace(/^[a-z]+/, "");
      return ID_WORDS.has(part) || (/^[0-9a-f]{16,}$/.test(part) && (part.match(/[0-9]/g) ?? []).length >= 4) || ((number === part || ID_WORDS.has(part.slice(0, part.length - number.length))) && isCounter(number));
    });
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface Rules {
  /** Fields that are about a thing in this answer, such as the name of a product. */
  notPersonal?: string[];
}

/** Aliases and hiding for one secret key. The same id always gets the same alias. */
export class Privacy {
  private readonly keys: [Buffer, Buffer];

  constructor(secret: string) {
    const derive = (purpose: string) => createHmac("sha256", secret).update(`billstrato-mcp ${purpose}`).digest();
    this.keys = [derive("alias mac"), derive("alias encryption")];
  }

  alias(id: string): string {
    const mac = this.mac(id);
    return ALIAS + Buffer.concat([mac, createCipheriv("aes-256-ctr", this.keys[1], mac).update(id, "utf8")]).toString("base64url");
  }

  /** The id behind an alias. Every other text stays as it is. */
  open(text: string): string {
    if (!text.startsWith(ALIAS)) return text;
    const sealed = Buffer.from(text.slice(ALIAS.length), "base64url");
    const mac = sealed.subarray(0, MAC_BYTES);
    if (sealed.length > MAC_BYTES) {
      const id = createDecipheriv("aes-256-ctr", this.keys[1], mac).update(sealed.subarray(MAC_BYTES)).toString("utf8");
      if (timingSafeEqual(mac, this.mac(id))) return id;
    }
    throw new Error("This alias is not known. Read the id again and send it as it is there.");
  }

  private mac(id: string): Buffer {
    return createHmac("sha256", this.keys[0]).update(id, "utf8").digest().subarray(0, MAC_BYTES);
  }

  /** Cleans what one call answers. `sent` is the app_user_id as the agent wrote it. */
  cleaner(sent?: string, rules: Rules = {}) {
    const found = new Map<string, string>();
    const aliases = new Set<string>();
    const shown = new Set(rules.notPersonal);
    const nameless = (id: string) => {
      if (isOpaque(id) || (id === sent && hidePatterns(id) === id)) return id;
      const alias = this.alias(id);
      found.set(id, alias);
      aliases.add(alias);
      return alias;
    };
    // The agent sent an alias: the id behind it must not come back in an error.
    if (sent?.startsWith(ALIAS)) {
      const id = this.open(sent);
      if (id !== sent) found.set(id, sent);
    }
    const remember = (value: unknown): void => {
      // A single word is not noted: a customer called Basic must not hide a product.
      if (typeof value === "string" && value.trim().length >= 5 && /[ @]/.test(value.trim())) found.set(value.trim(), HIDDEN);
      else if (value && typeof value === "object") Object.values(value).forEach(remember);
    };
    const isEmpty = (value: unknown) => value === null || value === undefined || value === "" || typeof value === "boolean" || (typeof value === "object" && Object.keys(value).length === 0);
    const fields = (value: unknown, field = ""): unknown => {
      const name = wordsOf(field).join("_");
      if (IDS.has(name) && typeof value === "string" && value) return nameless(value);
      const typed = name.split("_").at(-1) === "reason" && typeof value === "string" && !CODE.test(value);
      if (!isEmpty(value) && !shown.has(field) && (typed || isPersonal(field))) {
        remember(value);
        return HIDDEN;
      }
      if (Array.isArray(value)) return value.map((item) => fields(item, typeof item === "object" ? "" : field));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fields(item, key)]));
      return value;
    };
    const text = (value: string): string => {
      const values = [...found.keys()].filter((known) => value.includes(known)).sort((a, b) => b.length - a.length);
      const whole = values.length && new RegExp(`(?<![\\p{L}\\p{N}])(?:${values.map(escaped).join("|")})(?![\\p{L}\\p{N}])`, "gu");
      return hidePatterns(whole ? value.replace(whole, (known) => found.get(known)!) : value);
    };
    const texts = (value: unknown): unknown => {
      // An alias is a text of our own: nothing in it is replaced again.
      if (typeof value === "string") return aliases.has(value) ? value : text(value);
      if (Array.isArray(value)) return value.map(texts);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), texts(item)]));
      return value;
    };
    return { text, answer: (value: unknown): unknown => (typeof value === "string" ? text(value) : texts(fields(JSON.parse(JSON.stringify(value ?? null))))) };
  }
}
