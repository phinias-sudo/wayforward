import { createServer as createHttpServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import nodemailer from "nodemailer";

const ROOT = dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 8 * 1024;
const OTP_LIFETIME_MS = 10 * 60 * 1000;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_REQUESTS = 5;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const MERU_WARDS = {
  Buuri: ["Kiirua/Naari", "Timau", "Kisima", "Kibirichia", "Ruiri/Rwarera"],
  "Central Imenti": ["Abothuguchi Central", "Abothuguchi West", "Kiagu", "Mwanganthia"],
  "Igembe Central": ["Kangeta", "Njia", "Igembe East", "Akirang'ondu", "Athiru Ruujine"],
  "Igembe North": ["Amwathi", "Naathu", "Antubetwe Kiongo", "Antuambui", "Ntunene"],
  "Igembe South": ["Akachiu", "Kanuni", "Kiegoi/Antubochiu", "Maua", "Athiru Gaiti"],
  "North Imenti": ["Municipality", "Ntima East", "Ntima West", "Nyaki East", "Nyaki West"],
  "South Imenti": ["Abogeta East", "Abogeta West", "Igoji East", "Igoji West", "Nkuene", "Mitunguu"],
  "Tigania East": ["Muthara", "Karama", "Kiguchwa", "Mikinduri", "Thangatha"],
  "Tigania West": ["Kianjai", "Nkomo", "Mbeu", "Akiithi", "Athwana"],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requiredSecret(value, name, minimumLength = 1) {
  if (typeof value !== "string" || value.length < minimumLength) {
    throw new Error(`${name} must be configured and at least ${minimumLength} characters long.`);
  }
  return value;
}

function encryptionKeyFrom(value) {
  const key = Buffer.from(requiredSecret(value, "DATA_ENCRYPTION_KEY"), "base64");
  if (key.length !== 32) {
    throw new Error("DATA_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

function openDatabase(databasePath) {
  if (databasePath !== ":memory:") {
    mkdirSync(dirname(resolve(databasePath)), { recursive: true });
  }
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    ${databasePath === ":memory:" ? "" : "PRAGMA journal_mode = WAL;"}
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY,
      member_number TEXT NOT NULL UNIQUE,
      public_token TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      email_ciphertext TEXT NOT NULL,
      email_iv TEXT NOT NULL,
      email_tag TEXT NOT NULL,
      email_hash TEXT NOT NULL UNIQUE,
      phone_ciphertext TEXT NOT NULL,
      phone_iv TEXT NOT NULL,
      phone_tag TEXT NOT NULL,
      phone_hash TEXT NOT NULL UNIQUE,
      national_id_ciphertext TEXT NOT NULL,
      national_id_iv TEXT NOT NULL,
      national_id_tag TEXT NOT NULL,
      national_id_hash TEXT NOT NULL UNIQUE,
      constituency TEXT NOT NULL,
      ward TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_challenges (
      id TEXT PRIMARY KEY,
      member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify_member', 'login')),
      identity_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_challenges_rate_limit
      ON auth_challenges(identity_hash, created_at);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);
  `);
  const startupTime = Date.now();
  db.prepare("DELETE FROM auth_challenges WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)")
    .run(startupTime, startupTime - OTP_WINDOW_MS);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(startupTime);
  return db;
}

function normalizeName(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter your full name.");
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 100) {
    throw new HttpError(400, "Full name must be between 2 and 100 characters.");
  }
  return { name, key: name.toLocaleLowerCase("en-KE") };
}

function normalizeEmail(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter a valid email address.");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function normalizePhone(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter a valid Kenyan phone number.");
  const phone = value.trim().replace(/[\s()-]/g, "");
  if (/^0[17]\d{8}$/.test(phone)) return `+254${phone.slice(1)}`;
  if (/^(?:\+?254)[17]\d{8}$/.test(phone)) return `+${phone.replace(/^\+/, "")}`;
  throw new HttpError(400, "Enter a valid Kenyan phone number, for example +254700000000.");
}

function normalizeNationalId(value) {
  if (typeof value !== "string" || !/^\d{6,12}$/.test(value.trim())) {
    throw new HttpError(400, "National ID must contain 6 to 12 digits.");
  }
  return value.trim();
}

function encryptNationalId(id, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(id, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

function decryptPrivateValue(ciphertext, iv, tag, key) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function hashNationalId(id, key) {
  return createHmac("sha256", key).update(`national-id:${id}`).digest("hex");
}

function hashPrivateValue(field, value, key) {
  return createHmac("sha256", key).update(`${field}:${value}`).digest("hex");
}

function hashCode(code, secret) {
  return createHmac("sha256", secret).update(`otp:${code}`).digest("hex");
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function safeMember(row) {
  return {
    memberNumber: row.member_number,
    name: row.full_name,
    constituency: row.constituency,
    ward: row.ward,
    status: row.status,
    verificationPath: `/verify?token=${encodeURIComponent(row.public_token)}`,
  };
}

function readCookie(request, name) {
  const cookieHeader = request.headers.cookie || "";
  const entry = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  if (!entry) return null;
  try {
    return decodeURIComponent(entry.slice(name.length + 1));
  } catch {
    return null;
  }
}

function createTransporter() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  const from = process.env.SMTP_FROM;
  if (!host || !user || !password || !from || !Number.isInteger(port)) return null;
  return {
    from,
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass: password },
    }),
  };
}

export function createServer(options = {}) {
  const nodeEnv = options.nodeEnv || process.env.NODE_ENV;
  const production = nodeEnv === "production";
  const development = nodeEnv === "development";
  const host = options.host || process.env.HOST || "127.0.0.1";
  const encryptionKey = encryptionKeyFrom(options.encryptionKey || process.env.DATA_ENCRYPTION_KEY);
  const appSecret = requiredSecret(options.appSecret || process.env.APP_SECRET, "APP_SECRET", 32);
  const configuredOrigin = options.appOrigin || process.env.APP_ORIGIN || null;
  const appOrigin = configuredOrigin ? new URL(configuredOrigin).origin : null;
  const devOtp = options.devOtp ?? process.env.DEV_OTP === "true";
  const databasePath = options.databasePath || process.env.DB_PATH || resolve(ROOT, "data", "wayforward.sqlite");
  const database = openDatabase(databasePath);
  const mail = options.mail || createTransporter();

  if (devOtp && (!development || !["127.0.0.1", "::1", "localhost"].includes(host))) {
    database.close();
    throw new Error("DEV_OTP requires NODE_ENV=development and a loopback host.");
  }
  if (production && (!appOrigin || !appOrigin.startsWith("https://"))) {
    database.close();
    throw new Error("APP_ORIGIN must be an HTTPS URL in production.");
  }
  if (production && !mail) {
    database.close();
    throw new Error("SMTP settings are required in production.");
  }

  const getMemberById = database.prepare("SELECT * FROM members WHERE id = ?");
  const getChallenge = database.prepare("SELECT * FROM auth_challenges WHERE id = ?");
  const insertChallenge = database.prepare(`
    INSERT INTO auth_challenges (id, member_id, purpose, identity_hash, code_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  async function sendOtp(member, challengeId, code) {
    if (devOtp && !production) {
      if (options.onDevOtp) options.onDevOtp({ challengeId, code });
      else console.info(`[development OTP] challenge ${challengeId}: ${code}`);
      return;
    }
    if (!mail) throw new HttpError(503, "Email delivery is not configured. Configure SMTP before requesting a code.");
    await mail.transporter.sendMail({
      from: mail.from,
      to: decryptPrivateValue(
        member.email_ciphertext,
        member.email_iv,
        member.email_tag,
        encryptionKey
      ),
      subject: "Your WayForward verification code",
      text: `Your WayForward verification code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
    });
  }

  async function makeChallenge(member, purpose, identity) {
    const now = Date.now();
    const rateLimitIdentity = member ? member.email_hash : identity;
    const identityHash = createHmac("sha256", appSecret).update(`identity:${rateLimitIdentity}`).digest("hex");
    const recentRequests = database.prepare(`
      SELECT COUNT(*) AS count FROM auth_challenges
      WHERE identity_hash = ? AND created_at > ?
    `).get(identityHash, now - OTP_WINDOW_MS).count;
    if (recentRequests >= OTP_MAX_REQUESTS) {
      throw new HttpError(429, "Too many verification requests. Please wait and try again.");
    }

    const challengeId = randomUUID();
    const code = String(randomInt(100000, 1000000));
    insertChallenge.run(
      challengeId,
      member?.id ?? null,
      purpose,
      identityHash,
      hashCode(code, appSecret),
      now + OTP_LIFETIME_MS,
      now
    );

    if (member) {
      try {
        await sendOtp(member, challengeId, code);
      } catch (error) {
        database.prepare("DELETE FROM auth_challenges WHERE id = ?").run(challengeId);
        if (error instanceof HttpError) throw error;
        console.error("[email] Verification code delivery failed:", error?.name || "Error");
        throw new HttpError(503, "The verification email could not be sent. Configure email delivery, then request a new code from sign-in.");
      }
    }
    return challengeId;
  }

  function getExpectedOrigin(request) {
    if (appOrigin) return appOrigin;
    const protocol = request.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    return `${protocol}://${request.headers.host}`;
  }

  function checkRequestOrigin(request) {
    const origin = request.headers.origin;
    if (origin && origin !== getExpectedOrigin(request)) {
      throw new HttpError(403, "Request origin was not accepted.");
    }
  }

  async function readJson(request) {
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      throw new HttpError(415, "Send request data as JSON.");
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.");
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new HttpError(400, "Request body must be valid JSON.");
    }
  }

  function sendJson(response, status, body, extraHeaders = {}) {
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      ...extraHeaders,
    });
    response.end(JSON.stringify(body));
  }

  function sessionForRequest(request) {
    const token = readCookie(request, "wf_session");
    if (!token || token.length > 128) return null;
    const now = Date.now();
    const row = database.prepare(`
      SELECT members.* FROM sessions
      JOIN members ON members.id = sessions.member_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND members.status = 'active'
    `).get(hashToken(token), now);
    return row || null;
  }

  function sessionCookie(token, maxAge) {
    const secure = production ? "; Secure" : "";
    return `wf_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
  }

  async function serveStatic(pathname, response) {
    const staticFiles = {
      "/": "index.html",
      "/index.html": "index.html",
      "/script.js": "script.js",
      "/styles.css": "styles.css",
      "/verify": "verify.html",
      "/verify.html": "verify.html",
      "/verify.js": "verify.js",
    };
    const filename = staticFiles[pathname];
    if (!filename) {
      sendJson(response, 404, { error: "Not found." });
      return;
    }
    try {
      const body = await readFile(resolve(ROOT, filename));
      const contentTypes = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
      };
      response.writeHead(200, {
        "Content-Type": contentTypes[extname(filename)],
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
      });
      response.end(body);
    } catch {
      sendJson(response, 500, { error: "The website could not be loaded." });
    }
  }

  async function handleRequest(request, response) {
    const requestUrl = new URL(request.url, getExpectedOrigin(request));
    const { pathname } = requestUrl;

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "GET" && pathname.startsWith("/api/members/verify/")) {
      const token = pathname.slice("/api/members/verify/".length);
      if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
        sendJson(response, 404, { valid: false });
        return;
      }
      const member = database.prepare("SELECT * FROM members WHERE public_token = ? AND status = 'active'").get(token);
      if (!member) {
        sendJson(response, 404, { valid: false });
        return;
      }
      sendJson(response, 200, {
        valid: true,
        memberNumber: member.member_number,
        name: member.full_name,
        constituency: member.constituency,
        ward: member.ward,
        status: member.status,
      });
      return;
    }

    if (request.method === "GET" && pathname === "/api/members/me") {
      const member = sessionForRequest(request);
      if (!member) {
        sendJson(response, 401, { error: "Sign in to view your membership." });
        return;
      }
      sendJson(response, 200, { member: safeMember(member) });
      return;
    }

    if (request.method === "POST") checkRequestOrigin(request);

    if (request.method === "POST" && pathname === "/api/members/register") {
      const input = await readJson(request);
      if (input.consent !== "on" && input.consent !== true) {
        throw new HttpError(400, "Confirm the membership data-use consent before applying.");
      }
      const { name, key: nameKey } = normalizeName(input.name);
      const email = normalizeEmail(input.email);
      const phone = normalizePhone(input.phone);
      const nationalId = normalizeNationalId(input.nationalId);
      const constituency = input.constituency;
      const ward = input.ward;
      if (!Object.hasOwn(MERU_WARDS, constituency) || !MERU_WARDS[constituency].includes(ward)) {
        throw new HttpError(400, "Choose a valid Meru constituency and ward.");
      }

      const encryptedId = encryptNationalId(nationalId, encryptionKey);
      const nationalIdHash = hashNationalId(nationalId, encryptionKey);
      const encryptedEmail = encryptNationalId(email, encryptionKey);
      const emailHash = hashPrivateValue("email", email, encryptionKey);
      const encryptedPhone = encryptNationalId(phone, encryptionKey);
      const phoneHash = hashPrivateValue("phone", phone, encryptionKey);
      const now = Date.now();
      const memberNumber = `WF-${new Date().getFullYear()}-${randomBytes(8).toString("hex").toUpperCase()}`;
      const publicToken = randomBytes(32).toString("base64url");
      let inserted;
      try {
        inserted = database.prepare(`
          INSERT INTO members (
            member_number, public_token, full_name, name_key,
            email_ciphertext, email_iv, email_tag, email_hash,
            phone_ciphertext, phone_iv, phone_tag, phone_hash,
            national_id_ciphertext, national_id_iv, national_id_tag, national_id_hash,
            constituency, ward, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(
          memberNumber,
          publicToken,
          name,
          nameKey,
          encryptedEmail.ciphertext,
          encryptedEmail.iv,
          encryptedEmail.tag,
          emailHash,
          encryptedPhone.ciphertext,
          encryptedPhone.iv,
          encryptedPhone.tag,
          phoneHash,
          encryptedId.ciphertext,
          encryptedId.iv,
          encryptedId.tag,
          nationalIdHash,
          constituency,
          ward,
          now
        );
      } catch (error) {
        if (error?.message?.includes("UNIQUE constraint failed")) {
          throw new HttpError(409, "An application already exists with one of those details.");
        }
        throw error;
      }

      const member = getMemberById.get(Number(inserted.lastInsertRowid));
      const challengeId = await makeChallenge(member, "verify_member", email);
      sendJson(response, 201, {
        challengeId,
        message: "We sent a verification code to your email. Verify it to activate your membership.",
      });
      return;
    }

    if (request.method === "POST" && pathname === "/api/auth/request-code") {
      const input = await readJson(request);
      const { key: nameKey } = normalizeName(input.name);
      if (typeof input.identifier !== "string" || input.identifier.length > 254) {
        throw new HttpError(400, "Enter your registered email address or phone number.");
      }
      const identifier = input.identifier.trim().includes("@")
        ? normalizeEmail(input.identifier)
        : normalizePhone(input.identifier);
      const identifierHash = input.identifier.trim().includes("@")
        ? hashPrivateValue("email", identifier, encryptionKey)
        : hashPrivateValue("phone", identifier, encryptionKey);
      const member = database.prepare(`
        SELECT * FROM members
        WHERE name_key = ? AND (email_hash = ? OR phone_hash = ?)
      `).get(nameKey, identifierHash, identifierHash);
      const purpose = member?.status === "pending" ? "verify_member" : "login";
      const challengeId = await makeChallenge(member || null, purpose, identifier);
      sendJson(response, 202, {
        challengeId,
        message: "If those details match an account, a verification code was sent to its registered email.",
      });
      return;
    }

    if (request.method === "POST" && pathname === "/api/auth/verify-code") {
      const input = await readJson(request);
      if (typeof input.challengeId !== "string" || typeof input.code !== "string" || !/^\d{6}$/.test(input.code)) {
        throw new HttpError(400, "Enter the six-digit verification code.");
      }
      const challenge = getChallenge.get(input.challengeId);
      const now = Date.now();
      if (!challenge || challenge.used_at || challenge.expires_at < now || challenge.attempts >= OTP_MAX_ATTEMPTS) {
        throw new HttpError(401, "That verification code is invalid or expired. Request a new code.");
      }

      const expected = Buffer.from(challenge.code_hash, "hex");
      const supplied = Buffer.from(hashCode(input.code, appSecret), "hex");
      if (!timingSafeEqual(expected, supplied)) {
        database.prepare("UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ?").run(challenge.id);
        throw new HttpError(401, "That verification code is invalid or expired. Request a new code.");
      }
      if (!challenge.member_id) {
        database.prepare("UPDATE auth_challenges SET used_at = ? WHERE id = ?").run(now, challenge.id);
        throw new HttpError(401, "That verification code is invalid or expired. Request a new code.");
      }

      const member = getMemberById.get(challenge.member_id);
      if (!member || (challenge.purpose === "login" && member.status !== "active")) {
        throw new HttpError(401, "That verification code is invalid or expired. Request a new code.");
      }
      if (challenge.purpose === "verify_member") {
        database.prepare("UPDATE members SET status = 'active' WHERE id = ?").run(member.id);
      }
      const activeMember = getMemberById.get(member.id);
      database.prepare("UPDATE auth_challenges SET used_at = ? WHERE id = ?").run(now, challenge.id);

      const token = randomBytes(32).toString("base64url");
      const expiresAt = now + SESSION_LIFETIME_MS;
      database.prepare("INSERT INTO sessions (token_hash, member_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
        .run(hashToken(token), activeMember.id, expiresAt, now);
      sendJson(response, 200, { member: safeMember(activeMember) }, {
        "Set-Cookie": sessionCookie(token, Math.floor(SESSION_LIFETIME_MS / 1000)),
      });
      return;
    }

    if (request.method === "POST" && pathname === "/api/auth/sign-out") {
      const token = readCookie(request, "wf_session");
      if (token) database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
      sendJson(response, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "API endpoint not found." });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    await serveStatic(pathname, response);
  }

  const server = createHttpServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("[server] Request failed:", error?.name || "Error");
      sendJson(response, 500, { error: "An unexpected server error occurred." });
    });
  });
  server.once("close", () => database.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createServer();
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3000);
  server.listen(port, host, () => {
    console.info(`WayForward server listening at http://${host}:${port}`);
    if (process.env.DEV_OTP === "true" && process.env.NODE_ENV !== "production") {
      console.warn("Development OTP mode is enabled. Verification codes appear in this console only.");
    }
  });
}
